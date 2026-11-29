import { inflateSync, strFromU8, strToU8, zipSync, type Zippable } from "fflate";
import { describe, expect, it } from "vitest";
import {
  httpRangeReader,
  readZipDirectory,
  readZipEntryData,
  ZIP_TAIL_BYTES,
  ZipFormatError,
  type ZipByteReader,
} from "@/lib/zip-directory";

/** In-memory archive reader that records every requested range. */
function memoryReader(bytes: Uint8Array) {
  const reads: Array<[number, number]> = [];

  const read: ZipByteReader = async (start, end) => {
    reads.push([start, end]);

    return bytes.slice(start, end);
  };

  return { read, reads };
}

function withComment(zip: Uint8Array, comment: Uint8Array): Uint8Array {
  const out = new Uint8Array(zip.length + comment.length);

  out.set(zip);
  out.set(comment, zip.length);
  new DataView(out.buffer).setUint16(zip.length - 2, comment.length, true);

  return out;
}

class ByteWriter {
  private readonly chunks: number[] = [];

  get length(): number {
    return this.chunks.length;
  }

  u16(value: number): this {
    this.chunks.push(value & 0xff, (value >> 8) & 0xff);

    return this;
  }

  u32(value: number): this {
    return this.u16(value & 0xffff).u16(Math.floor(value / 0x10000) & 0xffff);
  }

  u64(value: number): this {
    return this.u32(value % 0x100000000).u32(Math.floor(value / 0x100000000));
  }

  bytes(values: Uint8Array): this {
    for (const value of values) this.chunks.push(value);

    return this;
  }

  fill(count: number): this {
    for (let i = 0; i < count; i++) this.chunks.push(0);

    return this;
  }

  toBytes(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}

/**
 * Hand-built ZIP64 archive: one 5 GB entry whose sizes live in the ZIP64 extra field,
 * and an EOCD that defers entry count and offsets to the ZIP64 record.
 */
function zip64Archive(): Uint8Array {
  const name = strToU8("data/huge.bin");
  const w = new ByteWriter().fill(64); // stand-in for local headers and file data
  const directoryOffset = w.length;

  w.u32(0x02014b50).u16(45).u16(45).u16(0x800).u16(8);
  w.u16((10 << 11) | (30 << 5)).u16(((2026 - 1980) << 9) | (11 << 5) | 20);
  w.u32(0).u32(0xffffffff).u32(0xffffffff);
  w.u16(name.length)
    .u16(4 + 16)
    .u16(0)
    .u16(0)
    .u16(0)
    .u32(0)
    .u32(0);
  w.bytes(name);
  w.u16(0x0001).u16(16).u64(5_000_000_000).u64(4_900_000_000);

  const directorySize = w.length - directoryOffset;
  const recordOffset = w.length;

  w.u32(0x06064b50).u64(44).u16(45).u16(45).u32(0).u32(0);
  w.u64(1).u64(1).u64(directorySize).u64(directoryOffset);
  w.u32(0x07064b50).u32(0).u64(recordOffset).u32(1);
  w.u32(0x06054b50).u16(0).u16(0).u16(0xffff).u16(0xffff);
  w.u32(0xffffffff).u32(0xffffffff).u16(0);

  return w.toBytes();
}

describe("zip central directory reader", () => {
  it("lists names, sizes, compressed sizes and modified times", async () => {
    const zip = zipSync({
      "readme.md": [strToU8("# Hello\n".repeat(200)), { mtime: new Date(2026, 10, 20, 9, 30, 0) }],
      "img/": new Uint8Array(0),
      "img/pixel.bin": [new Uint8Array([1, 2, 3]), { level: 0 }],
    });

    const { read } = memoryReader(zip);
    const { entries, zip64 } = await readZipDirectory(read, zip.length);

    expect(zip64).toBe(false);
    expect(entries.map((e) => e.name)).toEqual(["readme.md", "img/", "img/pixel.bin"]);

    const readme = entries[0]!;

    expect(readme.size).toBe(1600);
    expect(readme.compressedSize).toBeLessThan(readme.size);
    expect(readme.method).toBe(8);
    expect(readme.modified?.getFullYear()).toBe(2026);
    expect(readme.modified?.getMonth()).toBe(10);
    expect(readme.modified?.getMinutes()).toBe(30);
    expect(entries[1]!.isDir).toBe(true);
    expect(entries[2]).toMatchObject({ size: 3, compressedSize: 3, method: 0 });
  });

  it("finds the end record behind an archive comment that contains a fake signature", async () => {
    const zip = zipSync({ "a.txt": strToU8("alpha") });

    const comment = new Uint8Array([
      ...strToU8("built by kova "),
      0x50,
      0x4b,
      0x05,
      0x06,
      ...strToU8(" trailing text"),
    ]);

    const archive = withComment(zip, comment);
    const { read } = memoryReader(archive);
    const listing = await readZipDirectory(read, archive.length);

    expect(listing.entries.map((e) => e.name)).toEqual(["a.txt"]);
    expect(listing.comment).toContain("built by kova");
  });

  it("reads ZIP64 entry counts, offsets and 64-bit sizes", async () => {
    const archive = zip64Archive();
    const { read } = memoryReader(archive);
    const listing = await readZipDirectory(read, archive.length);

    expect(listing.zip64).toBe(true);
    expect(listing.entries).toHaveLength(1);
    expect(listing.entries[0]).toMatchObject({
      name: "data/huge.bin",
      size: 5_000_000_000,
      compressedSize: 4_900_000_000,
      isDir: false,
    });
    expect(listing.entries[0]!.modified?.getFullYear()).toBe(2026);
  });

  it("only reads the tail and the central directory of a large archive", async () => {
    const files: Zippable = {};

    for (let i = 0; i < 2000; i++) {
      files[`folder/sub-folder/file-number-${String(i).padStart(5, "0")}.txt`] = strToU8(`#${i}`);
    }

    files["payload.bin"] = [crypto.getRandomValues(new Uint8Array(60_000)), { level: 0 }];

    const zip = zipSync(files);
    const { read, reads } = memoryReader(zip);
    const listing = await readZipDirectory(read, zip.length);

    expect(listing.entries).toHaveLength(2001);
    expect(reads).toHaveLength(2);
    expect(reads[0]).toEqual([zip.length - ZIP_TAIL_BYTES, zip.length]);
    expect(reads[1]![0]).toBeGreaterThan(60_000);

    const bytesRead = reads.reduce((sum, [start, end]) => sum + end - start, 0);
    expect(bytesRead).toBeLessThan(zip.length);
  });

  it("extracts one entry's compressed bytes through its local header", async () => {
    const text = "line of text\n".repeat(50);
    const zip = zipSync({ "other.bin": new Uint8Array(500), "notes/todo.txt": strToU8(text) });
    const { read } = memoryReader(zip);
    const { entries } = await readZipDirectory(read, zip.length);
    const todo = entries.find((e) => e.name === "notes/todo.txt")!;

    const data = await readZipEntryData(read, todo);

    expect(strFromU8(inflateSync(data))).toBe(text);
  });

  it("rejects files that are not ZIP archives", async () => {
    const bytes = strToU8("definitely not a zip archive, just some text that is long enough");
    const { read } = memoryReader(bytes);

    await expect(readZipDirectory(read, bytes.length)).rejects.toBeInstanceOf(ZipFormatError);
  });

  it("refuses to fall back to a full download when Range is ignored", async () => {
    const requested: string[] = [];

    const reader = httpRangeReader("https://example.test/a.zip", undefined, async (_url, init) => {
      requested.push(new Headers(init?.headers).get("range") ?? "");

      return new Response("whole file", { status: 200 });
    });

    await expect(reader(100, 200)).rejects.toThrow(/partial downloads/);
    expect(requested).toEqual(["bytes=100-199"]);
  });
});
