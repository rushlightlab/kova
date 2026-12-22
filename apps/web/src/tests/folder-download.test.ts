import { describe, expect, it } from "vitest";
import {
  downloadObjectToLocalDirectory,
  sanitizeLocalPathSegments,
  type LocalDirectoryHandle,
  type LocalFileHandle,
} from "@/lib/folder-download";

interface FakeFileNode {
  data: Uint8Array;
  aborted: boolean;
}

interface MemoryDir {
  handle: LocalDirectoryHandle;
  dirs: Map<string, MemoryDir>;
  files: Map<string, FakeFileNode>;
}

function createMemoryDir(name = "root"): MemoryDir {
  const dirs = new Map<string, MemoryDir>();
  const files = new Map<string, FakeFileNode>();

  const handle: LocalDirectoryHandle = {
    name,
    getDirectoryHandle: async (childName, options) => {
      const existing = dirs.get(childName);

      if (existing) return existing.handle;

      if (!options?.create) throw new Error("NotFoundError");

      const created = createMemoryDir(childName);
      dirs.set(childName, created);

      return created.handle;
    },
    getFileHandle: async (fileName, options): Promise<LocalFileHandle> => {
      const existing = files.get(fileName);

      if (!existing && !options?.create) throw new Error("NotFoundError");

      const node: FakeFileNode = existing ?? { data: new Uint8Array(0), aborted: false };
      files.set(fileName, node);

      return {
        getFile: async () => ({ size: node.data.byteLength }),
        createWritable: async () => {
          const chunks: Uint8Array[] = [];
          let total = 0;

          return {
            write: async (chunk) => {
              chunks.push(chunk);
              total += chunk.byteLength;
            },
            close: async () => {
              const out = new Uint8Array(total);
              let pos = 0;

              for (const chunk of chunks) {
                out.set(chunk, pos);
                pos += chunk.byteLength;
              }

              node.data = out;
            },
            abort: async () => {
              node.aborted = true;
            },
          };
        },
      };
    },
  };

  return { handle, dirs, files };
}

describe("direct-to-folder download helpers", () => {
  it("sanitizes relative S3 paths against traversal and Windows-reserved characters", () => {
    expect(sanitizeLocalPathSegments("a/./b/../c:d*e?.txt")).toEqual(["a", "b", "c_d_e_.txt"]);
    expect(sanitizeLocalPathSegments("foo\\bar\\baz.png")).toEqual(["foo", "bar", "baz.png"]);
    expect(sanitizeLocalPathSegments("../..")).toEqual([]);
  });

  it("writes new files, skips matching sizes, overwrites mismatches, and aborts on cancel", async () => {
    const root = createMemoryDir("sync-root");
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let fetchCount = 0;

    const fakeFetch: typeof fetch = async () => {
      fetchCount++;

      return new Response(encoder.encode("hello world"), { status: 200 });
    };

    const reported: number[] = [];

    const first = await downloadObjectToLocalDirectory({
      rootDir: root.handle,
      relativePath: "docs/note.txt",
      url: "https://example.test/docs/note.txt",
      expectedSize: 11,
      skipExisting: true,
      fetchImpl: fakeFetch,
      onBytes: (n) => reported.push(n),
    });

    expect(first).toBe("downloaded");
    expect(fetchCount).toBe(1);
    expect(reported.reduce((a, b) => a + b, 0)).toBe(11);
    expect(decoder.decode(root.dirs.get("docs")!.files.get("note.txt")!.data)).toBe("hello world");

    const skipped = await downloadObjectToLocalDirectory({
      rootDir: root.handle,
      relativePath: "docs/note.txt",
      url: "https://example.test/docs/note.txt",
      expectedSize: 11,
      skipExisting: true,
      fetchImpl: fakeFetch,
    });

    expect(skipped).toBe("skipped");
    expect(fetchCount).toBe(1);

    const overwritten = await downloadObjectToLocalDirectory({
      rootDir: root.handle,
      relativePath: "docs/note.txt",
      url: "https://example.test/docs/note.txt",
      expectedSize: 99,
      skipExisting: true,
      fetchImpl: fakeFetch,
    });

    expect(overwritten).toBe("downloaded");
    expect(fetchCount).toBe(2);

    const controller = new AbortController();
    controller.abort();

    await expect(
      downloadObjectToLocalDirectory({
        rootDir: root.handle,
        relativePath: "docs/cancelled.txt",
        url: "https://example.test/docs/cancelled.txt",
        expectedSize: 5,
        signal: controller.signal,
        fetchImpl: async () => new Response(encoder.encode("12345"), { status: 200 }),
      }),
    ).rejects.toThrow();

    expect(root.dirs.get("docs")!.files.get("cancelled.txt")?.aborted).toBe(true);
  });
});
