import { describe, expect, it } from "vitest";
import { computeTrayStats } from "@/components/browser/transfer-tray";
import {
  keepBothKey,
  MULTIPART_CHUNK_BYTES,
  normalizeUploadConcurrency,
  UploadCancelledError,
  uploadFileToBucket,
  type PutBlobOptions,
  type UploadTaskState,
  type UploadTransport,
} from "@/lib/uploader";

interface PendingPut {
  url: string;
  options: PutBlobOptions;
  resolve: (etag: string) => void;
}

/** In-memory transport: every PUT waits until the test releases it (or it is aborted). */
function createTransport() {
  const pending: PendingPut[] = [];
  const presignedParts: number[] = [];
  const completed: Array<Array<{ partNumber: number; etag: string }>> = [];
  const aborted: string[] = [];
  const confirmed: string[] = [];

  const transport: UploadTransport = {
    putBlob: (url, _body, options) =>
      new Promise((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(new UploadCancelledError());

          return;
        }

        options.signal?.addEventListener("abort", () => reject(new UploadCancelledError()));
        pending.push({ url, options, resolve: (etag) => resolve(etag) });
      }),
    putProxyPart: ({ partNumber }, _body, options) =>
      new Promise((resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new UploadCancelledError()));
        pending.push({
          url: `/api/multipart/proxy-part-${partNumber}`,
          options,
          resolve: (etag) => resolve(etag),
        });
      }),
    presignPut: async ({ key }) => ({ url: `https://s3.test/${key}`, key, proxyMode: false }),
    confirm: async ({ key }) => {
      confirmed.push(key);

      return { ok: true };
    },
    createMultipart: async ({ key }) => ({ uploadId: "upload-1", key }),
    presignPart: async ({ partNumber }) => {
      presignedParts.push(partNumber);

      return { url: `https://s3.test/part-${partNumber}`, partNumber };
    },
    completeMultipart: async ({ parts, key }) => {
      completed.push(parts);

      return { ok: true, etag: '"final"', key };
    },
    abortMultipart: async ({ uploadId }) => {
      aborted.push(uploadId);

      return { ok: true };
    },
  };

  return { transport, pending, presignedParts, completed, aborted, confirmed };
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;

    await new Promise((resolve) => setTimeout(resolve, 2));
  }

  throw new Error("condition not reached");
}

function fileOfSize(bytes: number, name = "data.bin"): File {
  return new File([new Uint8Array(bytes)], name, { type: "application/octet-stream" });
}

const target = { connectionId: "c1", bucket: "b1", proxyMode: false };

describe("uploadFileToBucket", () => {
  it("completes multipart parts in ascending order even when they finish out of order", async () => {
    const net = createTransport();
    const file = fileOfSize(MULTIPART_CHUNK_BYTES * 2 + 1);

    const done = uploadFileToBucket({
      ...target,
      file,
      key: "big.bin",
      signal: new AbortController().signal,
      isPaused: () => false,
      onProgress: () => {},
      partConcurrency: 3,
      transport: net.transport,
    });

    await until(() => net.pending.length === 3);

    for (const put of [...net.pending].reverse()) {
      put.resolve(`"etag-${put.url.split("-").pop()}"`);
    }

    await done;

    expect(net.completed).toHaveLength(1);
    expect(net.completed[0]!.map((p) => p.partNumber)).toEqual([1, 2, 3]);
    expect(net.completed[0]!.map((p) => p.etag)).toEqual(['"etag-1"', '"etag-2"', '"etag-3"']);
  });

  it("aborts an in-flight single PUT and never confirms it", async () => {
    const net = createTransport();
    const controller = new AbortController();

    const done = uploadFileToBucket({
      ...target,
      file: fileOfSize(1024, "small.txt"),
      key: "small.txt",
      signal: controller.signal,
      isPaused: () => false,
      onProgress: () => {},
      transport: net.transport,
    });

    await until(() => net.pending.length === 1);
    controller.abort();

    await expect(done).rejects.toBeInstanceOf(UploadCancelledError);
    expect(net.pending[0]!.options.signal?.aborted).toBe(true);
    expect(net.confirmed).toEqual([]);
  });

  it("aborts a proxied upload through the same signal", async () => {
    const net = createTransport();
    const controller = new AbortController();

    const done = uploadFileToBucket({
      ...target,
      proxyMode: true,
      file: fileOfSize(2048, "notes.md"),
      key: "notes.md",
      signal: controller.signal,
      isPaused: () => false,
      onProgress: () => {},
      transport: net.transport,
    });

    await until(() => net.pending.length === 1);

    expect(net.pending[0]!.url).toContain("/api/objects/proxy?");
    expect(net.pending[0]!.options.withCredentials).toBe(true);

    controller.abort();

    await expect(done).rejects.toBeInstanceOf(UploadCancelledError);
  });

  it("aborts the multipart upload on the server when cancelled", async () => {
    const net = createTransport();
    const controller = new AbortController();

    const done = uploadFileToBucket({
      ...target,
      file: fileOfSize(MULTIPART_CHUNK_BYTES * 2 + 5),
      key: "big.bin",
      signal: controller.signal,
      isPaused: () => false,
      onProgress: () => {},
      transport: net.transport,
    });

    await until(() => net.pending.length === 3);
    controller.abort();

    await expect(done).rejects.toBeInstanceOf(UploadCancelledError);
    expect(net.aborted).toEqual(["upload-1"]);
    expect(net.completed).toEqual([]);
  });

  it("holds back the next part while paused and continues after resume", async () => {
    const net = createTransport();
    let paused = false;

    const done = uploadFileToBucket({
      ...target,
      file: fileOfSize(MULTIPART_CHUNK_BYTES * 2),
      key: "big.bin",
      signal: new AbortController().signal,
      isPaused: () => paused,
      onProgress: () => {},
      partConcurrency: 1,
      pausePollMs: 1,
      transport: net.transport,
    });

    await until(() => net.pending.length === 1);
    paused = true;
    net.pending[0]!.resolve('"etag-1"');

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(net.presignedParts).toEqual([1]);

    paused = false;
    await until(() => net.pending.length === 2);
    net.pending[1]!.resolve('"etag-2"');
    await done;

    expect(net.presignedParts).toEqual([1, 2]);
    expect(net.completed[0]!.map((p) => p.partNumber)).toEqual([1, 2]);
  });
});

describe("proxy-mode uploads", () => {
  it("sends large files as multipart parts through Kova when the server supports it", async () => {
    const net = createTransport();

    const done = uploadFileToBucket({
      ...target,
      proxyMode: true,
      proxyPartMaxBytes: MULTIPART_CHUNK_BYTES,
      file: fileOfSize(MULTIPART_CHUNK_BYTES * 2),
      key: "video.mov",
      signal: new AbortController().signal,
      isPaused: () => false,
      onProgress: () => {},
      transport: net.transport,
    });

    await until(() => net.pending.length === 2);

    expect(net.pending.map((p) => p.url)).toEqual([
      "/api/multipart/proxy-part-1",
      "/api/multipart/proxy-part-2",
    ]);
    expect(net.presignedParts).toEqual([]);

    for (const put of net.pending) put.resolve(`"${put.url.slice(-1)}"`);
    await done;

    expect(net.completed[0]!.map((p) => p.partNumber)).toEqual([1, 2]);
  });

  it("falls back to one proxied PUT when the server has no proxy-part route", async () => {
    const net = createTransport();

    const done = uploadFileToBucket({
      ...target,
      proxyMode: true,
      file: fileOfSize(MULTIPART_CHUNK_BYTES * 2),
      key: "video.mov",
      signal: new AbortController().signal,
      isPaused: () => false,
      onProgress: () => {},
      transport: net.transport,
    });

    await until(() => net.pending.length === 1);
    expect(net.pending[0]!.url).toContain("/api/objects/proxy?");
    net.pending[0]!.resolve('"x"');
    await done;
  });
});

describe("upload helpers", () => {
  it("suffixes Keep-both copies with the next free number", () => {
    expect(keepBothKey("docs/report.pdf", new Set())).toBe("docs/report (1).pdf");
    expect(keepBothKey("docs/report.pdf", new Set(["docs/report (1).pdf"]))).toBe(
      "docs/report (2).pdf",
    );
    expect(keepBothKey("Makefile", new Set())).toBe("Makefile (1)");
  });

  it("falls back to the default concurrency when the server sends nothing usable", () => {
    expect(normalizeUploadConcurrency(undefined)).toBe(4);
    expect(normalizeUploadConcurrency(2.5)).toBe(4);
    expect(normalizeUploadConcurrency(8)).toBe(8);
    expect(normalizeUploadConcurrency(64)).toBe(16);
  });
});

describe("transfer tray totals", () => {
  const base: UploadTaskState = {
    id: "",
    connectionId: "c1",
    bucket: "b1",
    key: "",
    filename: "",
    size: 0,
    loaded: 0,
    status: "queued",
    mode: "single",
  };

  it("counts bytes from finished and in-flight uploads and ignores cancelled ones", () => {
    const stats = computeTrayStats([
      { ...base, id: "a", size: 100, loaded: 100, status: "completed" },
      { ...base, id: "b", size: 300, loaded: 150, status: "uploading" },
      { ...base, id: "c", size: 600, loaded: 0, status: "error" },
      { ...base, id: "d", size: 9999, loaded: 10, status: "cancelled" },
      { ...base, id: "e", size: 0, status: "queued", conflict: true },
    ]);

    expect(stats).toMatchObject({
      total: 4,
      completed: 1,
      active: 1,
      failed: 1,
      waiting: 1,
      totalBytes: 1000,
      loadedBytes: 250,
      pct: 25,
    });
  });
});
