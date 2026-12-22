import { describe, expect, it } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { activityLogs } from "../src/db/schema";
import { ZipLinkStore } from "../src/routes/zip-links";
import { ActiveZipLimiter } from "../src/storage/zip-download";
import { createOpsHarness, type JsonBody, type S3Handler } from "./ops-harness";
import { readJson } from "./test-helpers";

interface StoredObject {
  body: Uint8Array;
  contentType?: string;
  /** Simulated object size for listings/HEADs (defaults to the body length). */
  size?: number;
}

const encoder = new TextEncoder();

function text(body: string, extra: Partial<StoredObject> = {}): StoredObject {
  return { body: encoder.encode(body), contentType: "text/plain", ...extra };
}

/** Minimal in-memory S3 for ZIP listing, HEAD and GET. */
function storeHandler(
  store: Map<string, StoredObject>,
  options: { pageSize?: number } = {},
): S3Handler {
  return async (name, input) => {
    if (name === "HeadObjectCommand") {
      const obj = store.get(String(input.Key ?? ""));

      return { ContentLength: obj ? (obj.size ?? obj.body.byteLength) : 0 };
    }

    if (name === "GetObjectCommand") {
      const key = String(input.Key ?? "");
      const obj = store.get(key);

      if (!obj) throw new Error(`NoSuchKey: ${key}`);

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(obj.body);
          controller.close();
        },
      });

      return {
        ContentLength: obj.body.byteLength,
        ContentType: obj.contentType ?? "application/octet-stream",
        Body: { transformToWebStream: () => stream },
      };
    }

    if (name === "ListObjectsV2Command") {
      const prefix = String(input.Prefix ?? "");
      const allKeys = [...store.keys()].filter((key) => key.startsWith(prefix)).sort();
      const pageSize = options.pageSize ?? 1000;
      const start = Number(input.ContinuationToken ?? 0);
      const pageKeys = allKeys.slice(start, start + pageSize);
      const next = start + pageKeys.length;
      const truncated = next < allKeys.length;

      return {
        Contents: pageKeys.map((key) => {
          const obj = store.get(key)!;

          return {
            Key: key,
            Size: obj.size ?? obj.body.byteLength,
            LastModified: new Date("2026-01-01T00:00:00Z"),
          };
        }),
        IsTruncated: truncated,
        NextContinuationToken: truncated ? String(next) : undefined,
      };
    }

    return {};
  };
}

function sampleStore() {
  const store = new Map<string, StoredObject>([
    ["root.txt", text("root")],
    ["docs/a.txt", text("alpha")],
    ["docs/nested/b.txt", text("beta")],
    ["docs/", text("")], // S3 console folder marker
    ["private/secret.txt", text("secret")],
  ]);

  return store;
}

async function setup(
  store: Map<string, StoredObject>,
  options: { env?: Record<string, string>; pageSize?: number } = {},
) {
  const h = await createOpsHarness({
    env: options.env,
    s3Handler: storeHandler(store, { pageSize: options.pageSize }),
  });

  const connectionId = await h.createConnection();

  return { h, connectionId };
}

async function downloadZip(
  h: Awaited<ReturnType<typeof createOpsHarness>>,
  url: string,
  cookie: string = h.adminCookie,
) {
  const res = await h.app.request(url, { headers: { cookie } });

  expect(res.status).toBe(200);

  return {
    res,
    files: unzipSync(new Uint8Array(await res.arrayBuffer())),
  };
}

async function issueLink(
  h: Awaited<ReturnType<typeof createOpsHarness>>,
  cookie: string,
  body: JsonBody,
) {
  return h.jsonRequest("/api/objects/zip-link", "POST", cookie, body);
}

describe("ZIP downloads for folders and whole buckets", () => {
  it("streams a selected folder recursively with bucket-relative paths", async () => {
    const store = sampleStore();
    const { h, connectionId } = await setup(store);

    const issued = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["docs/"],
      filename: "docs.zip",
    });

    expect(issued.status).toBe(200);

    const { url } = await readJson<{ url: string }>(issued);
    const { res, files } = await downloadZip(h, url);

    expect(res.headers.get("content-disposition")).toBe('attachment; filename="docs.zip"');
    expect(Object.keys(files).sort()).toEqual(["docs/a.txt", "docs/nested/b.txt"]);
    expect(strFromU8(files["docs/a.txt"]!)).toBe("alpha");
    expect(strFromU8(files["docs/nested/b.txt"]!)).toBe("beta");
  });

  it("streams the whole bucket when the root prefix is selected", async () => {
    const store = sampleStore();
    const { h, connectionId } = await setup(store);

    const issued = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: [""],
      filename: "assets.zip",
    });

    expect(issued.status).toBe(200);

    const { url } = await readJson<{ url: string }>(issued);
    const { files } = await downloadZip(h, url);

    expect(Object.keys(files).sort()).toEqual([
      "docs/a.txt",
      "docs/nested/b.txt",
      "private/secret.txt",
      "root.txt",
    ]);
  });

  it("follows ListObjectsV2 continuation pages for large folders", async () => {
    const store = new Map<string, StoredObject>();

    for (let i = 0; i < 5; i++) {
      store.set(`docs/file-${i}.txt`, text(`body-${i}`));
    }

    const { h, connectionId } = await setup(store, { pageSize: 2 });

    const issued = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["docs/"],
    });

    expect(issued.status).toBe(200);

    const { url } = await readJson<{ url: string }>(issued);
    const { files } = await downloadZip(h, url);

    expect(Object.keys(files).sort()).toEqual([
      "docs/file-0.txt",
      "docs/file-1.txt",
      "docs/file-2.txt",
      "docs/file-3.txt",
      "docs/file-4.txt",
    ]);
  });

  it("deduplicates overlapping folders and selected files and skips empty folders", async () => {
    const store = sampleStore();
    const { h, connectionId } = await setup(store);

    const issued = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      keys: ["root.txt", "docs/a.txt"],
      prefixes: ["docs/", "docs/nested/", "empty/"],
    });

    expect(issued.status).toBe(200);

    const { url } = await readJson<{ url: string }>(issued);
    const { files } = await downloadZip(h, url);

    expect(Object.keys(files).sort()).toEqual(["docs/a.txt", "docs/nested/b.txt", "root.txt"]);
  });

  it("also expands folders on the direct POST /api/objects/zip endpoint", async () => {
    const store = sampleStore();
    const { h, connectionId } = await setup(store);

    const res = await h.jsonRequest("/api/objects/zip", "POST", h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["docs/"],
      filename: "docs.zip",
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");

    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));

    expect(Object.keys(files).sort()).toEqual(["docs/a.txt", "docs/nested/b.txt"]);
  });

  it("checks folder scope for Members and forbids the whole bucket", async () => {
    const store = sampleStore();
    const { h, connectionId } = await setup(store);

    const member = await h.createMember("mira@example.com", [
      { connectionId, bucket: "assets", prefix: "docs/", permissions: ["objects:read"] },
    ]);

    const allowed = await issueLink(h, member.cookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["docs/"],
    });

    expect(allowed.status).toBe(200);

    const { url } = await readJson<{ url: string }>(allowed);
    const { files } = await downloadZip(h, url, member.cookie);

    expect(Object.keys(files).sort()).toEqual(["docs/a.txt", "docs/nested/b.txt"]);

    const deniedBodies: JsonBody[] = [
      { prefixes: [""] },
      { prefixes: ["private/"] },
      { keys: ["docs/a.txt"], prefixes: ["private/"] },
      { prefixes: ["docs/", "private/"] },
    ];

    for (const body of deniedBodies) {
      const denied = await issueLink(h, member.cookie, {
        connectionId,
        bucket: "assets",
        ...body,
      });

      expect(denied.status).toBe(403);
    }
  });

  it("rejects invalid folder prefixes and empty selections", async () => {
    const store = sampleStore();
    const { h, connectionId } = await setup(store);

    for (const prefix of ["docs", "../escape/", "/root/"]) {
      const bad = await issueLink(h, h.adminCookie, {
        connectionId,
        bucket: "assets",
        prefixes: [prefix],
      });

      expect(bad.status).toBe(400);
    }

    const none = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      keys: [],
      prefixes: [],
    });

    expect(none.status).toBe(400);

    const emptyFolder = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["empty/"],
    });

    expect(emptyFolder.status).toBe(404);
    expect((await readJson<{ code: string }>(emptyFolder)).code).toBe("EMPTY_ZIP");
  });

  it("does not treat a truncated pre-flight probe as empty when its first page holds only folder markers", async () => {
    const store = new Map<string, StoredObject>();

    for (let i = 0; i < 1000; i++) {
      store.set(`docs/${String(i).padStart(4, "0")}/`, text(""));
    }

    store.set("docs/z-file.txt", text("found"));

    const { h, connectionId } = await setup(store, { env: { KOVA_ZIP_MAX_FILES: "10001" } });

    const issued = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["docs/"],
    });

    expect(issued.status).toBe(200);

    const { url } = await readJson<{ url: string }>(issued);
    const { files } = await downloadZip(h, url);

    expect(Object.keys(files)).toEqual(["docs/z-file.txt"]);
    expect(strFromU8(files["docs/z-file.txt"]!)).toBe("found");
  });

  it("reports an empty bucket clearly", async () => {
    const store = new Map<string, StoredObject>();
    const { h, connectionId } = await setup(store);

    const res = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: [""],
    });

    expect(res.status).toBe(404);
    expect((await readJson<{ error: string }>(res)).error).toBe("This bucket is empty");
  });

  it("allows archives larger than the old 512 MiB cap by default", async () => {
    const store = new Map<string, StoredObject>([
      ["docs/big.bin", { body: new Uint8Array([1]), size: 600 * 1024 * 1024 }],
    ]);

    const { h, connectionId } = await setup(store);

    const res = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["docs/"],
    });

    expect(res.status).toBe(200);
  });

  it("enforces configurable file and byte limits before issuing a link", async () => {
    const store = new Map<string, StoredObject>([
      ["docs/a.bin", { body: new Uint8Array([1, 2, 3, 4, 5, 6]), size: 6 }],
      ["docs/b.bin", { body: new Uint8Array([1, 2, 3, 4, 5, 6]), size: 6 }],
      ["docs/c.bin", text("x")],
    ]);

    const fileLimited = await setup(store, { env: { KOVA_ZIP_MAX_FILES: "2" } });

    const tooMany = await issueLink(fileLimited.h, fileLimited.h.adminCookie, {
      connectionId: fileLimited.connectionId,
      bucket: "assets",
      prefixes: ["docs/"],
    });

    expect(tooMany.status).toBe(413);
    expect((await readJson<{ error: string }>(tooMany)).error).toContain("2-file ZIP limit");

    const byteLimited = await setup(store, { env: { KOVA_ZIP_MAX_BYTES: "10" } });

    const tooBig = await issueLink(byteLimited.h, byteLimited.h.adminCookie, {
      connectionId: byteLimited.connectionId,
      bucket: "assets",
      prefixes: ["docs/"],
    });

    expect(tooBig.status).toBe(413);
    expect((await readJson<{ error: string }>(tooBig)).error).toContain("10 B ZIP archive");
  });

  it("streams Unicode object names through the proxy with an RFC 5987 Content-Disposition", async () => {
    const key = "docs/unicode-😀.txt";
    const store = new Map<string, StoredObject>([[key, text("Unicode proxy body\n")]]);
    const { h, connectionId } = await setup(store);

    const qs = new URLSearchParams({
      connectionId,
      bucket: "assets",
      key,
      download: "1",
    });

    const res = await h.app.request(`/api/objects/proxy?${qs.toString()}`, {
      headers: { cookie: h.adminCookie },
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Unicode proxy body\n");

    const disposition = res.headers.get("content-disposition") ?? "";

    expect(disposition).toContain('attachment; filename="unicode-__.txt"');
    expect(disposition).toContain("filename*=UTF-8''");
    expect(disposition).toContain(encodeURIComponent("unicode-😀.txt"));
  });

  it("counts explicit file selections against a byte limit using HEADs", async () => {
    const store = new Map<string, StoredObject>([
      ["a.bin", { body: new Uint8Array([1]), size: 400 * 1024 * 1024 }],
      ["b.bin", { body: new Uint8Array([1]), size: 400 * 1024 * 1024 }],
    ]);

    const { h, connectionId } = await setup(store, {
      env: { KOVA_ZIP_MAX_BYTES: String(512 * 1024 * 1024) },
    });

    const res = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      keys: ["a.bin", "b.bin"],
    });

    expect(res.status).toBe(413);
    expect((await readJson<{ error: string }>(res)).error).toContain("512 MiB");
  });

  it("allows unusual S3-listed keys inside an authorized prefix on both POST and GET zip-link", async () => {
    const store = new Map<string, StoredObject>([
      ["logs//app.log", text("double-slash")],
      ["logs/ok.log", text("normal")],
    ]);

    const { h, connectionId } = await setup(store);

    const issued = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["logs/"],
    });

    expect(issued.status).toBe(200);

    const { url } = await readJson<{ url: string }>(issued);
    const { res, files } = await downloadZip(h, url);

    expect(res.headers.get("x-accel-buffering")).toBe("no");
    expect(Object.keys(files).sort()).toEqual(["logs/app.log", "logs/ok.log"]);
    expect(strFromU8(files["logs/app.log"]!)).toBe("double-slash");
  });

  it("authorizes unusual S3 keys under an allowed folder for batch presigns and proxy downloads", async () => {
    const key = "logs//app.log";
    const store = new Map<string, StoredObject>([[key, text("compact")]]);
    const { h, connectionId } = await setup(store);

    const member = await h.createMember("logs@example.com", [
      { connectionId, bucket: "assets", prefix: "logs/", permissions: ["objects:read"] },
    ]);

    const batchRes = await h.jsonRequest("/api/objects/presign-get-batch", "POST", member.cookie, {
      connectionId,
      bucket: "assets",
      keys: [key],
    });

    expect(batchRes.status).toBe(200);

    const qs = new URLSearchParams({ connectionId, bucket: "assets", key, download: "1" });

    const proxyRes = await h.app.request(`/api/objects/proxy?${qs.toString()}`, {
      headers: { cookie: member.cookie },
    });

    expect(proxyRes.status).toBe(200);
    expect(await proxyRes.text()).toBe("compact");

    const denied = await h.jsonRequest("/api/objects/presign-get-batch", "POST", member.cookie, {
      connectionId,
      bucket: "assets",
      keys: ["private//secret.log"],
    });

    expect(denied.status).toBe(403);
  });

  it("strips basePrefix when requested and keeps full paths when omitted", async () => {
    const store = new Map<string, StoredObject>([
      ["a/b/docs/readme.txt", text("hi")],
      ["a/b/docs/sub/more.txt", text("more")],
    ]);

    const { h, connectionId } = await setup(store);

    const issued = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["a/b/docs/"],
      basePrefix: "a/b/",
      filename: "docs.zip",
    });

    expect(issued.status).toBe(200);

    const { url } = await readJson<{ url: string }>(issued);
    const { files } = await downloadZip(h, url);

    expect(Object.keys(files).sort()).toEqual(["docs/readme.txt", "docs/sub/more.txt"]);
  });

  it("does not silently bypass KOVA_ZIP_MAX_BYTES when HeadObject fails", async () => {
    const h = await createOpsHarness({
      env: { KOVA_ZIP_MAX_BYTES: "100" },
      s3Handler: async (name) => {
        if (name === "HeadObjectCommand") {
          throw Object.assign(new Error("SlowDown"), {
            name: "SlowDown",
            $metadata: { httpStatusCode: 503 },
          });
        }

        return {};
      },
    });

    const connectionId = await h.createConnection();

    const res = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      keys: ["a.bin"],
    });

    expect(res.status).toBe(503);
  });

  it("enforces ActiveZipLimiter without burning the link and bounds ZipLinkStore grants/keys", async () => {
    const store = new Map<string, StoredObject>([["docs/a.txt", text("alpha")]]);
    const h = await createOpsHarness({ s3Handler: storeHandler(store) });
    const connectionId = await h.createConnection();

    const zipStore = new ZipLinkStore({ maxPerUser: 2, maxTotalKeys: 4 });

    const t1 = zipStore.issue({
      userId: "u1",
      sessionId: "s1",
      connectionId,
      bucket: "assets",
      keys: ["k1", "k2"],
      filename: "1.zip",
    });

    const t2 = zipStore.issue({
      userId: "u1",
      sessionId: "s1",
      connectionId,
      bucket: "assets",
      keys: ["k3"],
      filename: "2.zip",
    });

    const t3 = zipStore.issue({
      userId: "u1",
      sessionId: "s1",
      connectionId,
      bucket: "assets",
      keys: ["k4"],
      filename: "3.zip",
    });

    expect(t1).not.toBeNull();
    expect(t2).not.toBeNull();
    expect(t3).not.toBeNull();
    expect(zipStore.size).toBe(2);
    expect(zipStore.storedKeyCount).toBe(2);
    expect(zipStore.redeem(t1!, { userId: "u1", sessionId: "s1" })).toBe("expired");

    const limiter = new ActiveZipLimiter({ maxPerUser: 1, maxGlobal: 1 });
    const release = limiter.acquire("u1");

    expect(release).not.toBeNull();
    expect(limiter.hasCapacity("u1")).toBe(false);
    expect(limiter.acquire("u2")).toBeNull();
    release?.();
    release?.();
    expect(limiter.hasCapacity("u1")).toBe(true);

    // A failed issue must not evict the user's existing valid link first.
    const bounded = new ZipLinkStore({ maxTotalKeys: 2, maxPerUser: 1 });

    const held = bounded.issue({
      userId: "u1",
      sessionId: "s1",
      connectionId,
      bucket: "assets",
      keys: ["mine"],
      filename: "mine.zip",
    });

    expect(
      bounded.issue({
        userId: "u2",
        sessionId: "s2",
        connectionId,
        bucket: "assets",
        keys: ["theirs"],
        filename: "theirs.zip",
      }),
    ).not.toBeNull();
    expect(
      bounded.issue({
        userId: "u1",
        sessionId: "s1",
        connectionId,
        bucket: "assets",
        keys: ["too", "many"],
        filename: "too-many.zip",
      }),
    ).toBeNull();
    expect(bounded.size).toBe(2);
    expect(bounded.redeem(held!, { userId: "u1", sessionId: "s1" })).toMatchObject({
      keys: ["mine"],
    });
  });

  it("supports GET /api/objects/recursive and POST /api/objects/presign-get-batch with RBAC", async () => {
    const store = sampleStore();
    const { h, connectionId } = await setup(store, { pageSize: 2 });

    const member = await h.createMember("reader@example.com", [
      { connectionId, bucket: "assets", prefix: "docs/", permissions: ["objects:read"] },
    ]);

    const page1Res = await h.app.request(
      `/api/objects/recursive?connectionId=${connectionId}&bucket=assets&prefix=docs%2F`,
      { headers: { cookie: member.cookie } },
    );

    expect(page1Res.status).toBe(200);

    const page1 = await readJson<{
      objects: Array<{ key: string }>;
      isTruncated: boolean;
      nextContinuationToken: string | null;
    }>(page1Res);

    expect(page1.objects.some((o) => o.key.endsWith("/"))).toBe(false);
    expect(page1.objects.every((o) => o.key.startsWith("docs/"))).toBe(true);

    const deniedList = await h.app.request(
      `/api/objects/recursive?connectionId=${connectionId}&bucket=assets&prefix=`,
      { headers: { cookie: member.cookie } },
    );

    expect(deniedList.status).toBe(403);

    const batchRes = await h.jsonRequest("/api/objects/presign-get-batch", "POST", member.cookie, {
      connectionId,
      bucket: "assets",
      keys: ["docs/a.txt", "docs/nested/b.txt"],
      expiresIn: 3600,
    });

    expect(batchRes.status).toBe(200);

    const batch = await readJson<{
      urls: Array<{ key: string; url: string }>;
      expiresIn: number;
    }>(batchRes);

    expect(batch.urls).toHaveLength(2);
    expect(batch.urls.map((u) => u.key)).toEqual(["docs/a.txt", "docs/nested/b.txt"]);
    expect(batch.expiresIn).toBe(3600);

    const deniedBatch = await h.jsonRequest(
      "/api/objects/presign-get-batch",
      "POST",
      member.cookie,
      {
        connectionId,
        bucket: "assets",
        keys: ["docs/a.txt", "private/secret.txt"],
      },
    );

    expect(deniedBatch.status).toBe(403);
  });

  it("logs null key for whole-bucket ZIPs, folder prefix for single-folder ZIPs, and size_bytes", async () => {
    const store = sampleStore();
    const { h, connectionId } = await setup(store);

    await h.jsonRequest("/api/settings/activity", "PATCH", h.adminCookie, {
      retentionDays: 30,
      trackDirectDownloads: true,
      webhookUrl: null,
    });

    const bucketLink = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: [""],
    });

    const { url: bucketUrl } = await readJson<{ url: string }>(bucketLink);
    await downloadZip(h, bucketUrl);

    const folderLink = await issueLink(h, h.adminCookie, {
      connectionId,
      bucket: "assets",
      prefixes: ["docs/"],
    });

    const { url: folderUrl } = await readJson<{ url: string }>(folderLink);
    await downloadZip(h, folderUrl);

    const logs = await h.dbHandle.db.select().from(activityLogs);
    const downloads = logs.filter((l) => l.action === "object.download");

    expect(downloads).toHaveLength(2);

    const bucketLog = downloads.find((l) => String(l.metadata).includes('"bucket"'));
    const folderLog = downloads.find((l) => String(l.metadata).includes('"folders"'));

    expect(bucketLog?.key).toBeNull();
    expect(String(bucketLog?.metadata)).toContain('"size_bytes":');
    expect(folderLog?.key).toBe("docs/");
    expect(String(folderLog?.metadata)).toContain('"size_bytes":');
  });
});
