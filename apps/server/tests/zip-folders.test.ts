import { describe, expect, it } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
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
});
