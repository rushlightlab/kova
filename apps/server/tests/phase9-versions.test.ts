import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { objectIndex } from "../src/db/schema";
import { createOpsHarness, type S3Handler } from "./ops-harness";
import { makeS3Error, readJson, type MockS3Record } from "./test-helpers";

interface VersionRow {
  versionId: string;
  isLatest: boolean;
  isDeleteMarker: boolean;
  size: number;
}

interface ListBody {
  versions: VersionRow[];
  nextVersionIdMarker: string | null;
}

const T0 = Date.parse("2026-11-20T10:00:00.000Z");

function at(minutes: number): Date {
  return new Date(T0 + minutes * 60_000);
}

/** S3 double for one versioned bucket that records the commands it receives. */
function versionedBucket(handler?: S3Handler) {
  const calls: Array<{ name: string; input: MockS3Record }> = [];

  const s3Handler: S3Handler = async (name, input, config) => {
    calls.push({ name, input });

    const custom = handler ? await handler(name, input, config) : null;

    if (custom && Object.keys(custom).length > 0) return custom;

    switch (name) {
      case "GetBucketVersioningCommand":
        return { Status: "Enabled" };
      case "ListObjectVersionsCommand":
        return {
          Versions: [
            { Key: "docs/a.txt", VersionId: "v3", IsLatest: false, Size: 30, LastModified: at(3) },
            { Key: "docs/a.txt", VersionId: "v1", IsLatest: false, Size: 10, LastModified: at(1) },
            {
              Key: "docs/a.txt.bak",
              VersionId: "x1",
              IsLatest: true,
              Size: 5,
              LastModified: at(9),
            },
          ],
          DeleteMarkers: [
            { Key: "docs/a.txt", VersionId: "dm4", IsLatest: true, LastModified: at(4) },
          ],
          IsTruncated: false,
        };
      case "CopyObjectCommand":
        return { VersionId: "v5" };
      case "HeadObjectCommand":
        return { ContentLength: 10, ETag: '"etag-v1"', LastModified: at(5) };
      case "DeleteObjectCommand":
        return {};
      default:
        return {};
    }
  };

  return { calls, s3Handler };
}

const target = (connectionId: string) => ({ connectionId, bucket: "assets", key: "docs/a.txt" });

function listUrl(connectionId: string, extra = "") {
  return `/api/versions?connectionId=${connectionId}&bucket=assets&key=docs%2Fa.txt${extra}`;
}

describe("object version history", () => {
  it("reports versioning status and maps unreadable settings to unavailable with a reason", async () => {
    let mode: "enabled" | "off" | "unsupported" | "not-supported" | "denied" | "bad-key" =
      "enabled";

    const h = await createOpsHarness({
      s3Handler: async (name) => {
        if (name !== "GetBucketVersioningCommand") return {};

        if (mode === "unsupported") throw makeS3Error("Not implemented", "NotImplemented", 501);

        if (mode === "not-supported") throw makeS3Error("Not supported", "NotSupported", 400);

        if (mode === "denied") throw makeS3Error("Access Denied", "AccessDenied", 403);

        if (mode === "bad-key") throw makeS3Error("Bad signature", "SignatureDoesNotMatch", 403);

        return mode === "enabled" ? { Status: "Enabled" } : {};
      },
    });

    const connectionId = await h.createConnection();

    const status = async () => {
      const res = await h.app.request(
        `/api/versions/status?connectionId=${connectionId}&bucket=assets&key=docs%2Fa.txt`,
        { headers: { cookie: h.adminCookie } },
      );

      if (!res.ok) return `error ${res.status}`;

      const body = await readJson<{ status: string; reason?: string }>(res);

      return body.reason ? `${body.status}:${body.reason}` : body.status;
    };

    expect(await status()).toBe("enabled");
    mode = "off";
    expect(await status()).toBe("disabled");
    mode = "unsupported";
    expect(await status()).toBe("unavailable:unsupported");
    mode = "not-supported";
    expect(await status()).toBe("unavailable:unsupported");
    mode = "denied";
    expect(await status()).toBe("unavailable:access_denied");
    mode = "bad-key";
    expect(await status()).toBe("error 403");
  });

  it("lists only the exact key's versions and delete markers, latest first", async () => {
    const bucket = versionedBucket();
    const h = await createOpsHarness({ s3Handler: bucket.s3Handler });
    const connectionId = await h.createConnection();

    const res = await h.app.request(listUrl(connectionId), { headers: { cookie: h.adminCookie } });
    expect(res.status).toBe(200);

    const body = await readJson<ListBody>(res);
    expect(body.versions.map((v) => v.versionId)).toEqual(["dm4", "v3", "v1"]);
    expect(body.versions[0]).toMatchObject({ isLatest: true, isDeleteMarker: true, size: 0 });
    expect(body.nextVersionIdMarker).toBeNull();

    const listCall = bucket.calls.find((call) => call.name === "ListObjectVersionsCommand");
    expect(listCall?.input).toMatchObject({ Bucket: "assets", Prefix: "docs/a.txt" });
  });

  it("pages through a long history with the version id marker", async () => {
    const bucket = versionedBucket(async (name, input) => {
      if (name !== "ListObjectVersionsCommand") return {};

      if (!input.VersionIdMarker) {
        return {
          Versions: [
            { Key: "docs/a.txt", VersionId: "v9", IsLatest: true, Size: 1, LastModified: at(9) },
          ],
          IsTruncated: true,
          NextKeyMarker: "docs/a.txt",
          NextVersionIdMarker: "v9",
        };
      }

      return {
        Versions: [
          { Key: "docs/a.txt", VersionId: "v8", IsLatest: false, Size: 1, LastModified: at(8) },
        ],
        IsTruncated: false,
      };
    });

    const h = await createOpsHarness({ s3Handler: bucket.s3Handler });
    const connectionId = await h.createConnection();

    const first = await readJson<ListBody>(
      await h.app.request(listUrl(connectionId, "&limit=1"), {
        headers: { cookie: h.adminCookie },
      }),
    );

    expect(first.nextVersionIdMarker).toBe("v9");

    const second = await readJson<ListBody>(
      await h.app.request(listUrl(connectionId, "&limit=1&versionIdMarker=v9"), {
        headers: { cookie: h.adminCookie },
      }),
    );

    expect(second.versions.map((v) => v.versionId)).toEqual(["v8"]);
    expect(second.nextVersionIdMarker).toBeNull();

    const pagedCall = bucket.calls.filter((call) => call.name === "ListObjectVersionsCommand")[1];
    expect(pagedCall?.input).toMatchObject({ KeyMarker: "docs/a.txt", VersionIdMarker: "v9" });
  });

  it("presigns a specific version and caps member links at 24 hours", async () => {
    const bucket = versionedBucket();
    const h = await createOpsHarness({ s3Handler: bucket.s3Handler });
    const connectionId = await h.createConnection();

    const member = await h.createMember("vera@example.com", [
      { connectionId, bucket: "assets", prefix: null, permissions: ["objects:read"] },
    ]);

    const res = await h.jsonRequest("/api/versions/presign", "POST", member.cookie, {
      ...target(connectionId),
      versionId: "v1",
      download: true,
      expiresIn: 604800,
    });

    expect(res.status).toBe(200);

    const { url, expiresIn } = await readJson<{ url: string; expiresIn: number }>(res);
    const signed = new URL(url);

    expect(expiresIn).toBe(86400);
    expect(signed.searchParams.get("versionId")).toBe("v1");
    expect(signed.searchParams.get("X-Amz-Expires")).toBe("86400");
    expect(signed.searchParams.get("response-content-disposition")).toContain("attachment");
  });

  it("restores a version as the latest copy, reindexes it and records the restore", async () => {
    const bucket = versionedBucket();
    const h = await createOpsHarness({ s3Handler: bucket.s3Handler });
    const connectionId = await h.createConnection();

    const res = await h.jsonRequest("/api/versions/restore", "POST", h.adminCookie, {
      ...target(connectionId),
      versionId: "v1",
    });

    expect(res.status).toBe(200);
    expect(await readJson<{ versionId: string }>(res)).toMatchObject({ versionId: "v5" });

    const copy = bucket.calls.find((call) => call.name === "CopyObjectCommand");
    expect(copy?.input).toMatchObject({
      Bucket: "assets",
      Key: "docs/a.txt",
      CopySource: "assets/docs/a.txt?versionId=v1",
    });

    const [indexed] = await h.dbHandle.db
      .select()
      .from(objectIndex)
      .where(and(eq(objectIndex.bucket, "assets"), eq(objectIndex.key, "docs/a.txt")));

    expect(indexed).toMatchObject({ size: 10, etag: '"etag-v1"' });

    const [audit] = await h.activity("object.version_restore");
    expect(audit).toMatchObject({ key: "docs/a.txt", bucket: "assets" });
    expect(JSON.parse(audit!.metadata)).toMatchObject({ version_id: "v1", new_version_id: "v5" });
  });

  it("requires edit access to restore and delete access to purge a version", async () => {
    const bucket = versionedBucket();
    const h = await createOpsHarness({ s3Handler: bucket.s3Handler });
    const connectionId = await h.createConnection();

    const reader = await h.createMember("rhea@example.com", [
      {
        connectionId,
        bucket: "assets",
        prefix: null,
        permissions: ["objects:read", "objects:upload"],
      },
    ]);

    const restore = await h.jsonRequest("/api/versions/restore", "POST", reader.cookie, {
      ...target(connectionId),
      versionId: "v1",
    });

    expect(restore.status).toBe(403);

    const purge = await h.jsonRequest("/api/versions/delete", "POST", reader.cookie, {
      ...target(connectionId),
      versionId: "v1",
      confirm: true,
    });

    expect(purge.status).toBe(403);

    const outside = await h.createMember("otto@example.com", [
      { connectionId, bucket: "other", prefix: null, permissions: ["objects:read"] },
    ]);

    const list = await h.app.request(listUrl(connectionId), {
      headers: { cookie: outside.cookie },
    });

    expect(list.status).toBe(403);

    expect(bucket.calls.some((call) => call.name === "CopyObjectCommand")).toBe(false);
    expect(bucket.calls.some((call) => call.name === "DeleteObjectCommand")).toBe(false);
    expect(bucket.calls.some((call) => call.name === "ListObjectVersionsCommand")).toBe(false);
  });

  it("permanently deletes a version only when confirmed and drops a key left without versions", async () => {
    const bucket = versionedBucket(async (name) => {
      if (name === "HeadObjectCommand") throw makeS3Error("Not Found", "NotFound", 404);

      if (name === "DeleteObjectCommand") return { DeleteMarker: true, VersionId: "dm4" };

      return {};
    });

    const h = await createOpsHarness({ s3Handler: bucket.s3Handler });
    const connectionId = await h.createConnection();

    await h.dbHandle.db.insert(objectIndex).values({
      connectionId,
      bucket: "assets",
      key: "docs/a.txt",
      size: 10,
      etag: null,
      lastModified: T0,
      indexedAt: T0,
    });

    const unconfirmed = await h.jsonRequest("/api/versions/delete", "POST", h.adminCookie, {
      ...target(connectionId),
      versionId: "dm4",
    });

    expect(unconfirmed.status).toBe(400);
    expect(bucket.calls.some((call) => call.name === "DeleteObjectCommand")).toBe(false);

    const res = await h.jsonRequest("/api/versions/delete", "POST", h.adminCookie, {
      ...target(connectionId),
      versionId: "dm4",
      confirm: true,
    });

    expect(res.status).toBe(200);
    expect(await readJson<{ objectExists: boolean }>(res)).toMatchObject({ objectExists: false });

    const deleteCall = bucket.calls.find((call) => call.name === "DeleteObjectCommand");
    expect(deleteCall?.input).toMatchObject({ Key: "docs/a.txt", VersionId: "dm4" });

    const remaining = await h.dbHandle.db
      .select()
      .from(objectIndex)
      .where(eq(objectIndex.key, "docs/a.txt"));

    expect(remaining).toHaveLength(0);

    const [audit] = await h.activity("object.version_delete");
    expect(JSON.parse(audit!.metadata)).toMatchObject({ version_id: "dm4", delete_marker: true });
  });
});
