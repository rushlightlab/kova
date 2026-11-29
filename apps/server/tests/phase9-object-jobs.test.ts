import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { objectIndex } from "../src/db/schema";
import type { JobRecord } from "../src/jobs/runner";
import { FakeS3, fakeS3World } from "./fake-s3";
import { createOpsHarness, type JsonBody } from "./ops-harness";
import { readJson, type MockS3Record } from "./test-helpers";

const KEY_A = "AKIA-TEST-1234";
const KEY_B = "AKIA-OTHER-9876";

function deferred() {
  let release: () => void = () => undefined;

  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, release };
}

async function setup(accounts: Record<string, FakeS3> = { [KEY_A]: new FakeS3() }) {
  const h = await createOpsHarness({ s3Handler: fakeS3World(accounts) });
  const connectionId = await h.createConnection("primary", KEY_A);

  const start = async (path: string, body: JsonBody, cookie = h.adminCookie) => {
    const res = await h.jsonRequest(`/api/object-jobs/${path}`, "POST", cookie, body);

    return { status: res.status, body: await readJson<{ job: JobRecord; error?: string }>(res) };
  };

  const startJob = async (path: string, body: JsonBody, cookie = h.adminCookie) => {
    const res = await start(path, body, cookie);

    expect(res.status).toBe(202);

    return res.body.job;
  };

  const finish = async (job: JobRecord) => (await h.jobRunner.waitFor(job.id, 10_000))!;

  const indexedKeys = async (bucket: string) =>
    (
      await h.dbHandle.db
        .select({ key: objectIndex.key })
        .from(objectIndex)
        .where(and(eq(objectIndex.connectionId, connectionId), eq(objectIndex.bucket, bucket)))
    )
      .map((row) => row.key)
      .sort();

  const index = async (bucket: string, keys: string[]) => {
    await h.dbHandle.db
      .insert(objectIndex)
      .values(
        keys.map((key) => ({ connectionId, bucket, key, size: 1, lastModified: 1, indexedAt: 1 })),
      );
  };

  return { h, connectionId, start, startJob, finish, indexedKeys, index };
}

function seed(s3: FakeS3, bucket: string, prefix: string, count: number) {
  for (let i = 0; i < count; i++) {
    s3.put(bucket, `${prefix}${String(i).padStart(5, "0")}.log`, { body: "x" });
  }
}

describe("folder delete preview", () => {
  it("counts objects and bytes under the selected folders", async () => {
    const s3 = new FakeS3();
    s3.put("media", "docs/a.txt", { body: "hello" });
    s3.put("media", "docs/sub/b.txt", { body: "hi" });
    s3.put("media", "other/c.txt", { body: "nope" });
    const t = await setup({ [KEY_A]: s3 });

    const res = await t.h.jsonRequest("/api/object-jobs/preview", "POST", t.h.adminCookie, {
      connectionId: t.connectionId,
      bucket: "media",
      prefixes: ["docs/"],
    });

    expect(await readJson<JsonBody>(res)).toMatchObject({ objects: 2, bytes: 7, truncated: false });
  });

  it("stops counting at the cap and reports the result as truncated", async () => {
    const s3 = new FakeS3();
    seed(s3, "media", "big/", 10_050);
    const t = await setup({ [KEY_A]: s3 });

    const res = await t.h.jsonRequest("/api/object-jobs/preview", "POST", t.h.adminCookie, {
      connectionId: t.connectionId,
      bucket: "media",
      prefixes: ["big/"],
    });

    expect(await readJson<JsonBody>(res)).toMatchObject({
      objects: 10_000,
      truncated: true,
      limit: 10_000,
    });
  });
});

describe("prefix-delete job", () => {
  it("deletes every object under the folder in 1,000-key batches and updates the index", async () => {
    const s3 = new FakeS3();
    seed(s3, "media", "logs/", 2_500);
    s3.put("media", "keep/me.txt");
    s3.put("media", "loose.txt");
    const t = await setup({ [KEY_A]: s3 });
    await t.index("media", ["logs/00001.log", "keep/me.txt", "loose.txt"]);

    const job = await t.startJob("delete", {
      connectionId: t.connectionId,
      bucket: "media",
      prefixes: ["logs/"],
      keys: ["loose.txt"],
      estimatedTotal: 2_501,
    });

    const done = await t.finish(job);

    expect(done).toMatchObject({
      status: "succeeded",
      progressCurrent: 2_501,
      progressTotal: 2_501,
      result: { deleted: 2_501, failed: 0 },
    });
    expect(s3.keys("media")).toEqual(["keep/me.txt"]);

    const batchSizes = s3.calls
      .filter((call) => call.name === "DeleteObjectsCommand")
      .map((call) => deleteCount(call.input));

    expect(batchSizes).toEqual([1, 1000, 1000, 500]);
    expect(await t.indexedKeys("media")).toEqual(["keep/me.txt"]);

    const [audit] = await t.h.activity("object.delete");
    expect(audit?.actorId).toBe(t.h.adminId);
    expect(JSON.parse(audit?.metadata ?? "{}")).toMatchObject({
      deleted_count: 2_501,
      job_id: job.id,
    });
  });

  it("reports partial failures with exact counts and a capped key list", async () => {
    const s3 = new FakeS3();
    seed(s3, "media", "logs/", 300);

    for (let i = 0; i < 150; i++) s3.deleteErrors.add(`logs/${String(i).padStart(5, "0")}.log`);

    const t = await setup({ [KEY_A]: s3 });

    const job = await t.startJob("delete", {
      connectionId: t.connectionId,
      bucket: "media",
      prefixes: ["logs/"],
    });

    const done = await t.finish(job);

    expect(done.status).toBe("succeeded");
    expect(done.result).toMatchObject({ deleted: 150, failed: 150, failuresTruncated: true });
    expect(failuresOf(done)).toHaveLength(100);
    expect(failuresOf(done)[0]).toEqual({ key: "logs/00000.log", message: "Access Denied" });
    expect(s3.keys("media")).toHaveLength(150);
  });

  it("stops between batches when cancelled and keeps the partial result", async () => {
    const s3 = new FakeS3();
    seed(s3, "media", "logs/", 2_500);
    const gate = deferred();
    let lists = 0;

    s3.beforeCommand = async (name) => {
      if (name === "ListObjectsV2Command" && ++lists === 2) await gate.promise;
    };

    const t = await setup({ [KEY_A]: s3 });

    const job = await t.startJob("delete", {
      connectionId: t.connectionId,
      bucket: "media",
      prefixes: ["logs/"],
    });

    while (s3.count("DeleteObjectsCommand") < 1 || lists < 2) await Bun.sleep(2);

    const cancel = await t.h.jsonRequest(`/api/jobs/${job.id}/cancel`, "POST", t.h.adminCookie);
    expect(cancel.status).toBe(200);
    gate.release();

    const done = await t.finish(job);

    expect(done.status).toBe("cancelled");
    expect(done.result).toMatchObject({ deleted: 1000, failed: 0 });
    expect(s3.keys("media")).toHaveLength(1_500);
    expect(s3.count("DeleteObjectsCommand")).toBe(1);
  });

  it("needs delete access to every selected folder", async () => {
    const s3 = new FakeS3();
    seed(s3, "media", "team/", 3);
    seed(s3, "media", "private/", 3);
    const t = await setup({ [KEY_A]: s3 });

    const member = await t.h.createMember("dee@example.com", [
      {
        connectionId: t.connectionId,
        bucket: "media",
        prefix: "team/",
        permissions: ["objects:read", "objects:delete"],
      },
    ]);

    const denied = await t.start(
      "delete",
      { connectionId: t.connectionId, bucket: "media", prefixes: ["team/", "private/"] },
      member.cookie,
    );

    expect(denied.status).toBe(403);
    expect(s3.count("DeleteObjectsCommand")).toBe(0);

    const job = await t.startJob(
      "delete",
      { connectionId: t.connectionId, bucket: "media", prefixes: ["team/"] },
      member.cookie,
    );

    expect((await t.finish(job)).result).toMatchObject({ deleted: 3 });
    expect(s3.keys("media")).toHaveLength(3);
  });
});

describe("prefix-move job", () => {
  it("moves a folder to another bucket, keeping metadata and updating the index", async () => {
    const s3 = new FakeS3();
    seed(s3, "media", "photos/", 1_200);

    s3.put("media", "photos/cover.png", {
      body: "png",
      contentType: "image/png",
      cacheControl: "max-age=60",
      metadata: { owner: "ada" },
    });

    const t = await setup({ [KEY_A]: s3 });
    await t.index("media", ["photos/cover.png"]);

    const job = await t.startJob("move", {
      connectionId: t.connectionId,
      sourceBucket: "media",
      destBucket: "archive",
      moves: [{ from: "photos/", to: "2026/photos/" }],
    });

    const done = await t.finish(job);

    expect(done).toMatchObject({ status: "succeeded", result: { moved: 1_201, failed: 0 } });
    expect(s3.keys("media")).toEqual([]);
    expect(s3.keys("archive")).toHaveLength(1_201);
    expect(s3.get("archive", "2026/photos/cover.png")).toMatchObject({
      contentType: "image/png",
      cacheControl: "max-age=60",
      metadata: { owner: "ada" },
    });
    expect(await t.indexedKeys("media")).toEqual([]);
    expect((await t.indexedKeys("archive")).length).toBe(1_201);
    expect((await t.h.activity("object.move"))[0]?.bucket).toBe("media");
  });

  it("keeps the original when its copy fails or the destination exists", async () => {
    const s3 = new FakeS3();
    s3.put("media", "a/one.txt");
    s3.put("media", "a/two.txt");
    s3.put("media", "a/three.txt");
    s3.put("media", "b/two.txt", { body: "already here" });
    s3.copyErrors.add("b/three.txt");
    const t = await setup({ [KEY_A]: s3 });

    const job = await t.startJob("move", {
      connectionId: t.connectionId,
      sourceBucket: "media",
      destBucket: "media",
      moves: [{ from: "a/", to: "b/" }],
      onConflict: "skip",
    });

    const done = await t.finish(job);

    expect(done.result).toMatchObject({ moved: 1, skipped: 1, failed: 1 });
    expect(failuresOf(done)[0]?.key).toBe("a/three.txt");
    expect(s3.keys("media")).toEqual(["a/three.txt", "a/two.txt", "b/one.txt", "b/two.txt"]);
    expect(new TextDecoder().decode(s3.get("media", "b/two.txt")?.body)).toBe("already here");
  });

  it("refuses to move a folder into itself", async () => {
    const t = await setup();

    const res = await t.start("move", {
      connectionId: t.connectionId,
      sourceBucket: "media",
      destBucket: "media",
      moves: [{ from: "a/", to: "a/b/" }],
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain("into itself");
  });

  it("requires edit access on the destination to overwrite", async () => {
    const t = await setup();

    const member = await t.h.createMember("mo@example.com", [
      {
        connectionId: t.connectionId,
        bucket: "media",
        prefix: null,
        permissions: ["objects:read", "objects:upload", "objects:delete"],
      },
    ]);

    const body = {
      connectionId: t.connectionId,
      sourceBucket: "media",
      destBucket: "media",
      moves: [{ from: "a/", to: "b/" }],
    };

    expect(
      (await t.start("move", { ...body, onConflict: "overwrite" }, member.cookie)).status,
    ).toBe(403);
    expect((await t.start("move", { ...body, onConflict: "skip" }, member.cookie)).status).toBe(
      202,
    );
  });
});

describe("bulk-rename job", () => {
  it("renames each file with copy, verify and delete", async () => {
    const s3 = new FakeS3();
    s3.put("media", "pics/IMG_1.JPG", { contentType: "image/jpeg" });
    s3.put("media", "pics/IMG_2.JPG", { contentType: "image/jpeg" });
    const t = await setup({ [KEY_A]: s3 });

    const job = await t.startJob("rename", {
      connectionId: t.connectionId,
      bucket: "media",
      items: [
        { sourceKey: "pics/IMG_1.JPG", destKey: "pics/img_1.jpg" },
        { sourceKey: "pics/IMG_2.JPG", destKey: "pics/img_2.jpg" },
      ],
    });

    const done = await t.finish(job);

    expect(done).toMatchObject({ status: "succeeded", progressTotal: 2, result: { renamed: 2 } });
    expect(s3.keys("media")).toEqual(["pics/img_1.jpg", "pics/img_2.jpg"]);
    expect(s3.get("media", "pics/img_1.jpg")?.contentType).toBe("image/jpeg");
    expect((await t.h.activity("object.rename"))[0]?.key).toBe("pics/IMG_1.JPG");
  });

  it("fails without renaming anything when a target exists and the choice is fail", async () => {
    const s3 = new FakeS3();
    s3.put("media", "a.txt");
    s3.put("media", "b.txt");
    s3.put("media", "b-new.txt");
    const t = await setup({ [KEY_A]: s3 });

    const job = await t.startJob("rename", {
      connectionId: t.connectionId,
      bucket: "media",
      onConflict: "fail",
      items: [
        { sourceKey: "a.txt", destKey: "a-new.txt" },
        { sourceKey: "b.txt", destKey: "b-new.txt" },
      ],
    });

    const done = await t.finish(job);

    expect(done.status).toBe("failed");
    expect(done.error).toContain("nothing was renamed");
    expect(s3.keys("media")).toEqual(["a.txt", "b-new.txt", "b.txt"]);
  });

  it("skips existing targets when asked to", async () => {
    const s3 = new FakeS3();
    s3.put("media", "a.txt");
    s3.put("media", "b.txt");
    s3.put("media", "b-new.txt");
    const t = await setup({ [KEY_A]: s3 });

    const job = await t.startJob("rename", {
      connectionId: t.connectionId,
      bucket: "media",
      onConflict: "skip",
      items: [
        { sourceKey: "a.txt", destKey: "a-new.txt" },
        { sourceKey: "b.txt", destKey: "b-new.txt" },
      ],
    });

    expect((await t.finish(job)).result).toMatchObject({ renamed: 1, skipped: 1 });
    expect(s3.keys("media")).toEqual(["a-new.txt", "b-new.txt", "b.txt"]);
  });

  it("rejects duplicate targets and overwrites without edit access", async () => {
    const t = await setup();

    const duplicate = await t.start("rename", {
      connectionId: t.connectionId,
      bucket: "media",
      items: [
        { sourceKey: "a.txt", destKey: "same.txt" },
        { sourceKey: "b.txt", destKey: "same.txt" },
      ],
    });

    expect(duplicate.status).toBe(400);
    expect(duplicate.body.error).toContain("same.txt");

    const member = await t.h.createMember("ren@example.com", [
      {
        connectionId: t.connectionId,
        bucket: "media",
        prefix: null,
        permissions: ["objects:read", "objects:upload", "objects:delete"],
      },
    ]);

    const overwrite = await t.start(
      "rename",
      {
        connectionId: t.connectionId,
        bucket: "media",
        onConflict: "overwrite",
        items: [{ sourceKey: "a.txt", destKey: "b.txt" }],
      },
      member.cookie,
    );

    expect(overwrite.status).toBe(403);
  });
});

describe("cross-copy job", () => {
  async function twoProviders() {
    const source = new FakeS3();
    const dest = new FakeS3();
    const t = await setup({ [KEY_A]: source, [KEY_B]: dest });
    const destConnectionId = await t.h.createConnection("backup", KEY_B);

    return { ...t, source, dest, destConnectionId };
  }

  it("streams files and folders to another connection with their metadata", async () => {
    const t = await twoProviders();

    t.source.put("media", "site/index.html", {
      body: "<h1>hi</h1>",
      contentType: "text/html",
      cacheControl: "no-cache",
      contentDisposition: "inline",
      metadata: { build: "42" },
    });

    t.source.put("media", "site/assets/app.js", { body: "console.log(1)" });
    t.source.put("media", "site/readme.md", { body: "# readme" });
    seed(t.source, "media", "site/logs/", 1_100);

    const job = await t.startJob("copy", {
      sourceConnectionId: t.connectionId,
      sourceBucket: "media",
      sourceBase: "site/",
      keys: ["site/readme.md"],
      prefixes: ["site/assets/", "site/logs/"],
      destConnectionId: t.destConnectionId,
      destBucket: "mirror",
      destPrefix: "copy/",
    });

    const done = await t.finish(job);

    expect(done).toMatchObject({ status: "succeeded", result: { copied: 1_102, failed: 0 } });
    expect(t.dest.keys("mirror")).toContain("copy/assets/app.js");
    expect(t.dest.keys("mirror")).toContain("copy/readme.md");
    expect(t.dest.keys("mirror")).not.toContain("copy/index.html");
    expect(t.source.keys("media")).toHaveLength(1_103);

    const html = await t.startJob("copy", {
      sourceConnectionId: t.connectionId,
      sourceBucket: "media",
      sourceBase: "site/",
      keys: ["site/index.html"],
      destConnectionId: t.destConnectionId,
      destBucket: "mirror",
      destPrefix: "copy/",
    });

    await t.finish(html);

    const copied = t.dest.get("mirror", "copy/index.html");

    expect(new TextDecoder().decode(copied?.body)).toBe("<h1>hi</h1>");
    expect(copied).toMatchObject({
      contentType: "text/html",
      cacheControl: "no-cache",
      contentDisposition: "inline",
      metadata: { build: "42" },
    });
    expect((await t.h.activity("object.copy")).length).toBe(2);
  });

  it("skips existing files, or copies only newer or different ones", async () => {
    const t = await twoProviders();
    t.dest.put("mirror", "same.txt", {
      body: "same",
      lastModified: new Date(Date.UTC(2030, 0, 1)),
    });
    t.dest.put("mirror", "changed.txt", { body: "old" });
    t.source.put("media", "same.txt", { body: "same" });
    t.source.put("media", "changed.txt", { body: "changed!" });
    t.source.put("media", "new.txt", { body: "new" });

    const body = {
      sourceConnectionId: t.connectionId,
      sourceBucket: "media",
      keys: ["same.txt", "changed.txt", "new.txt"],
      destConnectionId: t.destConnectionId,
      destBucket: "mirror",
    };

    const planRes = await t.h.jsonRequest("/api/object-jobs/copy/plan", "POST", t.h.adminCookie, {
      ...body,
      mode: "newer-or-different",
    });

    expect((await readJson<{ plan: JsonBody }>(planRes)).plan).toMatchObject({
      copy: { objects: 2, bytes: 11 },
      overwrite: { objects: 1 },
      skip: { objects: 1, bytes: 4 },
      truncated: false,
    });

    const skipJob = await t.startJob("copy", { ...body, mode: "skip-existing" });
    expect((await t.finish(skipJob)).result).toMatchObject({ copied: 1, skipped: 2 });
    expect(new TextDecoder().decode(t.dest.get("mirror", "changed.txt")?.body)).toBe("old");

    const newerJob = await t.startJob("copy", { ...body, mode: "newer-or-different" });
    expect((await t.finish(newerJob)).result).toMatchObject({ copied: 1, skipped: 2 });
    expect(new TextDecoder().decode(t.dest.get("mirror", "changed.txt")?.body)).toBe("changed!");
  });

  it("needs read on the source, upload on the destination and edit to overwrite", async () => {
    const t = await twoProviders();

    const reader = await t.h.createMember("rea@example.com", [
      { connectionId: t.connectionId, bucket: null, prefix: null, permissions: ["objects:read"] },
    ]);

    const uploader = await t.h.createMember("upl@example.com", [
      { connectionId: t.connectionId, bucket: null, prefix: null, permissions: ["objects:read"] },
      {
        connectionId: t.destConnectionId,
        bucket: "mirror",
        prefix: null,
        permissions: ["objects:upload"],
      },
    ]);

    const body = {
      sourceConnectionId: t.connectionId,
      sourceBucket: "media",
      keys: ["a.txt"],
      destConnectionId: t.destConnectionId,
      destBucket: "mirror",
    };

    expect((await t.start("copy", body, reader.cookie)).status).toBe(403);
    expect((await t.start("copy", { ...body, mode: "overwrite" }, uploader.cookie)).status).toBe(
      403,
    );
    expect((await t.start("copy", body, uploader.cookie)).status).toBe(202);
  });

  it("refuses to copy a folder into itself", async () => {
    const t = await setup();

    const res = await t.start("copy", {
      sourceConnectionId: t.connectionId,
      sourceBucket: "media",
      prefixes: ["a/"],
      destConnectionId: t.connectionId,
      destBucket: "media",
      destPrefix: "a/",
    });

    expect(res.status).toBe(400);
  });

  it("stops copying when cancelled", async () => {
    const t = await twoProviders();
    seed(t.source, "media", "big/", 1_500);
    const gate = deferred();
    let lists = 0;

    t.source.beforeCommand = async (name) => {
      if (name === "ListObjectsV2Command" && ++lists === 2) await gate.promise;
    };

    const job = await t.startJob("copy", {
      sourceConnectionId: t.connectionId,
      sourceBucket: "media",
      prefixes: ["big/"],
      destConnectionId: t.destConnectionId,
      destBucket: "mirror",
    });

    while (lists < 2) await Bun.sleep(2);

    await t.h.jsonRequest(`/api/jobs/${job.id}/cancel`, "POST", t.h.adminCookie);
    gate.release();

    const done = await t.finish(job);

    expect(done.status).toBe("cancelled");
    expect(done.result).toMatchObject({ copied: 1_000 });
    expect(t.dest.keys("mirror")).toHaveLength(1_000);
  });
});

const deleteInputSchema = z.object({
  Delete: z.object({ Objects: z.array(z.object({ Key: z.string() })) }),
});

const failuresSchema = z.array(z.object({ key: z.string(), message: z.string() }));

function deleteCount(input: MockS3Record): number {
  return deleteInputSchema.parse(input).Delete.Objects.length;
}

function failuresOf(job: JobRecord): Array<{ key: string; message: string }> {
  return failuresSchema.parse(job.result?.["failures"] ?? []);
}
