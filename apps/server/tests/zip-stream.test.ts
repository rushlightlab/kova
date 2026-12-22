import { describe, expect, it } from "bun:test";
import { S3Client } from "@aws-sdk/client-s3";
import { strFromU8, unzipSync } from "fflate";
import { buildZipContentDisposition } from "../src/storage/zip-download";
import { createZipStream, type ZipStreamEntry } from "../src/storage/zip-stream";

function fakeClient(
  handler: (
    commandName: string,
    input: { Bucket?: string; Key?: string },
    options?: { abortSignal?: AbortSignal },
  ) => Promise<{
    ContentLength?: number;
    LastModified?: Date;
    Body?: { transformToWebStream: () => ReadableStream<Uint8Array> };
  }>,
): S3Client {
  const client = new S3Client({
    region: "us-east-1",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  });

  // SAFETY: replace send on this test-only S3Client instance so no network calls happen.
  client.send = (async (
    cmd: { constructor: { name: string }; input: { Bucket?: string; Key?: string } },
    opts?: { abortSignal?: AbortSignal },
  ) => handler(cmd.constructor.name, cmd.input, opts)) as S3Client["send"];

  return client;
}

function bodyStream(data: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (data.byteLength > 0) controller.enqueue(data);
      controller.close();
    },
  });
}

async function readAllBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();

    if (done) break;

    chunks.push(value);
    total += value.byteLength;
  }

  const out = new Uint8Array(total);
  let pos = 0;

  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }

  return out;
}

function findLastUint32(bytes: Uint8Array, signature: number): number {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = bytes.byteLength - 4; i >= 0; i--) {
    if (dv.getUint32(i, true) === signature) return i;
  }

  return -1;
}

describe("streaming ZIP64 writer", () => {
  it("writes a valid ZIP64 archive with more than 65,535 entries", async () => {
    const total = 65_537;
    const empty = new Uint8Array(0);

    const client = fakeClient(async () => ({
      ContentLength: 0,
      Body: { transformToWebStream: () => bodyStream(empty) },
    }));

    const entries: ZipStreamEntry[] = Array.from({ length: total }, (_, i) => ({
      key: `f${i}`,
      name: `f${i}`,
      size: 0,
    }));

    const zipBytes = await readAllBytes(
      createZipStream({ client, bucket: "b", entries, prefetchConcurrency: 1 }),
    );

    const eocdOffset = findLastUint32(zipBytes, 0x06054b50);
    const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

    expect(eocdOffset).toBeGreaterThan(-1);
    expect(dv.getUint16(eocdOffset + 8, true)).toBe(0xffff);
    expect(dv.getUint16(eocdOffset + 10, true)).toBe(0xffff);
    expect(findLastUint32(zipBytes, 0x06064b50)).toBeGreaterThan(-1);
    expect(findLastUint32(zipBytes, 0x07064b50)).toBeGreaterThan(-1);

    const files = unzipSync(zipBytes);

    expect(Object.keys(files).length).toBe(total);
  });

  it("emits ZIP64 extra fields, locator, and 0xffffffff sentinels past 4 GiB offsets", async () => {
    const payload = new TextEncoder().encode("past-4gb");

    const client = fakeClient(async () => ({
      ContentLength: payload.byteLength,
      Body: { transformToWebStream: () => bodyStream(payload) },
    }));

    const initialOffset = 0x1_0000_0000n;

    const zipBytes = await readAllBytes(
      createZipStream({
        client,
        bucket: "b",
        entries: [{ key: "big-offset.txt", name: "big-offset.txt", size: payload.byteLength }],
        initialOffset,
      }),
    );

    const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    const cdOffset = findLastUint32(zipBytes, 0x02014b50);
    const z64EocdOffset = findLastUint32(zipBytes, 0x06064b50);
    const locatorOffset = findLastUint32(zipBytes, 0x07064b50);
    const eocdOffset = findLastUint32(zipBytes, 0x06054b50);

    expect(cdOffset).toBeGreaterThan(-1);
    expect(dv.getUint32(cdOffset + 42, true)).toBe(0xffffffff);
    expect(dv.getUint16(cdOffset + 6, true)).toBe(45);

    const nameLen = dv.getUint16(cdOffset + 28, true);
    const extraStart = cdOffset + 46 + nameLen;
    expect(dv.getUint16(extraStart, true)).toBe(0x0001);
    expect(dv.getUint16(extraStart + 2, true)).toBe(8);
    expect(dv.getBigUint64(extraStart + 4, true)).toBe(initialOffset);

    expect(z64EocdOffset).toBeGreaterThan(-1);
    expect(locatorOffset).toBeGreaterThan(-1);
    expect(eocdOffset).toBeGreaterThan(-1);
    expect(dv.getUint32(eocdOffset + 16, true)).toBe(0xffffffff);
    expect(dv.getBigUint64(z64EocdOffset + 48, true)).toBeGreaterThan(initialOffset);
  });

  it("preserves S3 LastModified timestamps in DOS and 0x5455 extra fields and clamps pre-1980 dates", async () => {
    const body = new TextEncoder().encode("dated");
    const modernDate = new Date("2025-07-04T12:34:56Z");
    const oldDate = new Date("1970-01-01T00:00:00Z");

    const client = fakeClient(async (_name, input) => ({
      ContentLength: body.byteLength,
      LastModified: input.Key === "modern.txt" ? modernDate : oldDate,
      Body: { transformToWebStream: () => bodyStream(body) },
    }));

    const zipBytes = await readAllBytes(
      createZipStream({
        client,
        bucket: "b",
        entries: [
          { key: "modern.txt", name: "modern.txt" },
          { key: "old.txt", name: "old.txt" },
        ],
      }),
    );

    const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    const entries: Array<{ name: string; dosDate: number; unixSec: number }> = [];
    let pos = findLastUint32(zipBytes, 0x02014b50);

    // Find first central directory header
    for (let i = 0; i <= zipBytes.byteLength - 4; i++) {
      if (dv.getUint32(i, true) === 0x02014b50) {
        pos = i;
        break;
      }
    }

    while (pos >= 0 && pos + 46 <= zipBytes.byteLength && dv.getUint32(pos, true) === 0x02014b50) {
      const dosDate = dv.getUint16(pos + 14, true);
      const nameLen = dv.getUint16(pos + 28, true);
      const extraLen = dv.getUint16(pos + 30, true);
      const commentLen = dv.getUint16(pos + 32, true);
      const name = strFromU8(zipBytes.subarray(pos + 46, pos + 46 + nameLen));
      let unixSec = 0;

      for (let x = pos + 46 + nameLen; x + 4 <= pos + 46 + nameLen + extraLen;) {
        const id = dv.getUint16(x, true);
        const len = dv.getUint16(x + 2, true);

        if (id === 0x5455 && len >= 5) {
          unixSec = dv.getUint32(x + 5, true);
        }

        x += 4 + len;
      }

      entries.push({ name, dosDate, unixSec });
      pos += 46 + nameLen + extraLen + commentLen;
    }

    expect(entries).toHaveLength(2);
    expect(entries[0]!.name).toBe("modern.txt");
    expect(entries[0]!.unixSec).toBe(Math.floor(modernDate.getTime() / 1000));
    expect(((entries[0]!.dosDate >> 9) & 0x7f) + 1980).toBe(2025);
    expect(entries[1]!.name).toBe("old.txt");
    expect(((entries[1]!.dosDate >> 9) & 0x7f) + 1980).toBe(1980);
  });

  it("handles UTF-8 filenames and RFC 5987 Content-Disposition headers", async () => {
    const content = new TextEncoder().encode("hola");

    const client = fakeClient(async () => ({
      ContentLength: content.byteLength,
      Body: { transformToWebStream: () => bodyStream(content) },
    }));

    const zipBytes = await readAllBytes(
      createZipStream({
        client,
        bucket: "b",
        entries: [{ key: "日本語/café.txt", name: "日本語/café.txt" }],
      }),
    );

    const files = unzipSync(zipBytes);
    expect(strFromU8(files["日本語/café.txt"]!)).toBe("hola");

    expect(buildZipContentDisposition("assets-selection.zip")).toBe(
      'attachment; filename="assets-selection.zip"',
    );
    expect(buildZipContentDisposition("日本語.zip")).toContain("filename*=UTF-8''");
    expect(buildZipContentDisposition("日本語.zip")).toContain(encodeURIComponent("日本語.zip"));
  });

  it("overlaps GetObject prefetches after the first entry and aborts in-flight fetches on cancel", async () => {
    const started: string[] = [];
    const aborted: string[] = [];

    const client = fakeClient(async (_name, input, options) => {
      const key = input.Key ?? "";
      started.push(key);
      options?.abortSignal?.addEventListener("abort", () => {
        aborted.push(key);
      });

      if (key === "0.txt") {
        const data = new TextEncoder().encode("first");

        return {
          ContentLength: data.byteLength,
          Body: { transformToWebStream: () => bodyStream(data) },
        };
      }

      if (key === "1.txt") {
        return {
          ContentLength: 5,
          Body: {
            transformToWebStream: () =>
              new ReadableStream<Uint8Array>({
                start() {
                  // Keep pending until cancelled.
                },
              }),
          },
        };
      }

      return {
        ContentLength: 10,
        Body: {
          transformToWebStream: () =>
            new ReadableStream<Uint8Array>({
              start() {
                // Keep hanging until aborted.
              },
            }),
        },
      };
    });

    const entries: ZipStreamEntry[] = [
      { key: "0.txt", name: "0.txt" },
      { key: "1.txt", name: "1.txt" },
      { key: "2.txt", name: "2.txt" },
      { key: "3.txt", name: "3.txt" },
    ];

    const stream = createZipStream({
      client,
      bucket: "b",
      entries,
      prefetchConcurrency: 3,
    });

    const reader = stream.getReader();

    // First entry completes, which unlocks slow-start prefetching for entries 1..3.
    await reader.read();
    await reader.read();
    await reader.read();

    // Wait a tick for prefetch slots to start.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(started).toContain("0.txt");
    expect(started).toContain("1.txt");
    expect(started.length).toBeGreaterThanOrEqual(3);

    await reader.cancel();
    expect(aborted.length).toBeGreaterThanOrEqual(1);
  });

  it("skips objects that disappear with NoSuchKey mid-stream without corrupting the archive", async () => {
    const skipped: string[] = [];
    let finished = 0;

    const client = fakeClient(async (_name, input) => {
      if (input.Key === "gone.txt") {
        const err = new Error("NoSuchKey");
        err.name = "NoSuchKey";
        throw err;
      }

      const data = new TextEncoder().encode(`ok:${input.Key}`);

      return {
        ContentLength: data.byteLength,
        Body: { transformToWebStream: () => bodyStream(data) },
      };
    });

    const zipBytes = await readAllBytes(
      createZipStream({
        client,
        bucket: "b",
        entries: [
          { key: "keep1.txt", name: "keep1.txt" },
          { key: "gone.txt", name: "gone.txt" },
          { key: "keep2.txt", name: "keep2.txt" },
        ],
        onSkip: (key) => skipped.push(key),
        onFinish: () => {
          finished++;
        },
      }),
    );

    const files = unzipSync(zipBytes);

    expect(Object.keys(files).sort()).toEqual(["keep1.txt", "keep2.txt"]);
    expect(strFromU8(files["keep1.txt"]!)).toBe("ok:keep1.txt");
    expect(strFromU8(files["keep2.txt"]!)).toBe("ok:keep2.txt");
    expect(skipped).toEqual(["gone.txt"]);
    expect(finished).toBe(1);
  });
});
