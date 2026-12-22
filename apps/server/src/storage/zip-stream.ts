import { crc32 } from "node:zlib";
import { GetObjectCommand, type GetObjectCommandOutput, type S3Client } from "@aws-sdk/client-s3";
import { stripControlChars } from "@kova/shared";
import { isNotFoundError } from "./errors";

export const MAX_ZIP_TOTAL_BYTES = 512 * 1024 * 1024; // 512 MiB aggregate cap per ZIP download

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const EOCD_SIGNATURE = 0x06054b50;

const ZIP_FLAGS_DATA_DESCRIPTOR_UTF8 = 0x0808;
const ZIP_METHOD_STORE = 0;
const ZIP_VERSION_CLASSIC = 20;
const ZIP_VERSION_ZIP64 = 45;
const ZIP_OS_UNIX = 3;
const UINT16_MAX = 0xffff;
const UINT16_MAX_BIG = 0xffffn;
const UINT32_MAX = 0xffffffff;
const UINT32_MAX_BIG = 0xffffffffn;

const DEFAULT_PREFETCH_CONCURRENCY = 6;
const DEFAULT_PREFETCH_BUFFER_BYTES = 16 * 1024 * 1024;
const PREFETCH_SMALL_FILE_MAX_BYTES = 2 * 1024 * 1024;
const CENTRAL_DIRECTORY_FLUSH_BYTES = 64 * 1024;

const MIN_DOS_TIME = Date.UTC(1980, 0, 1, 0, 0, 0);
const MAX_DOS_TIME = Date.UTC(2107, 11, 31, 23, 59, 58);

const utf8Encoder = new TextEncoder();

export interface ZipStreamEntry {
  /** Object key fetched from the bucket. */
  key: string;
  /** Path inside the archive (sanitized and de-duplicated before use). */
  name: string;
  /** Optional object size from listing metadata, used to enable ZIP64 local headers up front. */
  size?: number;
  /** Optional modification time from listing metadata. */
  lastModified?: Date;
}

export interface ZipStreamSource {
  client: S3Client;
  bucket: string;
  entries: Iterable<ZipStreamEntry> | AsyncIterable<ZipStreamEntry>;
  /** Concurrent `GetObject` fetches after the first entry completes. */
  prefetchConcurrency?: number;
  /** Total memory reserved for prefetching small queued objects. */
  prefetchBufferBytes?: number;
  /** Starting byte offset for archive headers (for testing >4 GiB ZIP64 offsets). */
  initialOffset?: bigint;
  /** Called when an object disappears (`NoSuchKey` / 404) before its stream starts. */
  onSkip?: (key: string, reason: string) => void;
  /** Called once when the stream closes, errors, or is cancelled. */
  onFinish?: () => void;
}

interface CompletedEntry {
  nameBytes: Uint8Array;
  crc: number;
  size: bigint;
  localHeaderOffset: bigint;
  mtime: Date;
  usedZip64Local: boolean;
}

interface ByteStreamReader {
  read: () => Promise<{ done: boolean; value?: Uint8Array }>;
  cancel: () => Promise<void>;
}

interface ActiveEntryState {
  nameBytes: Uint8Array;
  localHeaderOffset: bigint;
  mtime: Date;
  usedZip64Local: boolean;
  crc: number;
  size: bigint;
  reader: ByteStreamReader | null;
  bufferedChunks: Uint8Array[] | null;
  bufferedHead: number;
  reservedBytes: number;
}

interface PrefetchSlot {
  entry: ZipStreamEntry;
  status: "fetching" | "streaming" | "buffered" | "skipped" | "error";
  promise: Promise<void>;
  response: GetObjectCommandOutput | null;
  reader: ByteStreamReader | null;
  bufferedChunks: Uint8Array[];
  reservedBytes: number;
  drainPromise: Promise<void> | null;
  error: Error | null;
}

function toError(value: Error | string): Error {
  return value instanceof Error ? value : new Error(value);
}

function clampDosDate(date: Date): Date {
  const ms = date.getTime();

  if (Number.isNaN(ms) || ms < MIN_DOS_TIME) return new Date(MIN_DOS_TIME);

  if (ms > MAX_DOS_TIME) return new Date(MAX_DOS_TIME);

  return date;
}

interface DosDateTime {
  dosTime: number;
  dosDate: number;
}

function encodeDosDateTime(date: Date): DosDateTime {
  const clamped = clampDosDate(date);

  const dosTime =
    (clamped.getUTCHours() << 11) | (clamped.getUTCMinutes() << 5) | (clamped.getUTCSeconds() >> 1);

  const dosDate =
    ((clamped.getUTCFullYear() - 1980) << 9) |
    ((clamped.getUTCMonth() + 1) << 5) |
    clamped.getUTCDate();

  return { dosTime, dosDate };
}

function encodeExtendedTimestamp(date: Date): Uint8Array {
  const rawSec = Math.floor(date.getTime() / 1000);
  const unixSec = Number.isFinite(rawSec) ? Math.min(Math.max(rawSec, 0), UINT32_MAX) : 0;
  const buf = new Uint8Array(9);
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, 0x5455, true);
  dv.setUint16(2, 5, true);
  dv.setUint8(4, 0x01);
  dv.setUint32(5, unixSec, true);

  return buf;
}

function buildLocalFileHeader(
  nameBytes: Uint8Array,
  mtime: Date,
  useZip64Local: boolean,
): Uint8Array {
  if (nameBytes.byteLength > UINT16_MAX) {
    throw new RangeError("ZIP entry filename exceeds 65,535 bytes");
  }

  const extraLen = useZip64Local ? 20 : 0;
  const buf = new Uint8Array(30 + nameBytes.byteLength + extraLen);
  const dv = new DataView(buf.buffer);
  const { dosTime, dosDate } = encodeDosDateTime(mtime);

  dv.setUint32(0, LOCAL_HEADER_SIGNATURE, true);
  dv.setUint16(4, useZip64Local ? ZIP_VERSION_ZIP64 : ZIP_VERSION_CLASSIC, true);
  dv.setUint16(6, ZIP_FLAGS_DATA_DESCRIPTOR_UTF8, true);
  dv.setUint16(8, ZIP_METHOD_STORE, true);
  dv.setUint16(10, dosTime, true);
  dv.setUint16(12, dosDate, true);
  dv.setUint32(14, 0, true);
  dv.setUint32(18, 0, true);
  dv.setUint32(22, 0, true);
  dv.setUint16(26, nameBytes.byteLength, true);
  dv.setUint16(28, extraLen, true);
  buf.set(nameBytes, 30);

  if (useZip64Local) {
    const ex = 30 + nameBytes.byteLength;
    dv.setUint16(ex, 0x0001, true);
    dv.setUint16(ex + 2, 16, true);
    dv.setBigUint64(ex + 4, 0n, true);
    dv.setBigUint64(ex + 12, 0n, true);
  }

  return buf;
}

function buildDataDescriptor(crc: number, size: bigint, useZip64Local: boolean): Uint8Array {
  if (!useZip64Local && size > UINT32_MAX_BIG) {
    throw new Error("Object exceeded 4 GiB without a known ContentLength for ZIP64 framing");
  }

  const buf = new Uint8Array(useZip64Local ? 24 : 16);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, DATA_DESCRIPTOR_SIGNATURE, true);
  dv.setUint32(4, crc >>> 0, true);

  if (useZip64Local) {
    dv.setBigUint64(8, size, true);
    dv.setBigUint64(16, size, true);
  } else {
    dv.setUint32(8, Number(size), true);
    dv.setUint32(12, Number(size), true);
  }

  return buf;
}

function buildCentralDirectoryHeader(entry: CompletedEntry): Uint8Array {
  const needSize64 = entry.size >= UINT32_MAX_BIG;
  const needOff64 = entry.localHeaderOffset >= UINT32_MAX_BIG;
  const zip64PayloadLen = (needSize64 ? 16 : 0) + (needOff64 ? 8 : 0);
  const zip64ExtraLen = zip64PayloadLen > 0 ? 4 + zip64PayloadLen : 0;
  const timestampExtra = encodeExtendedTimestamp(entry.mtime);
  const extraLen = zip64ExtraLen + timestampExtra.byteLength;
  const buf = new Uint8Array(46 + entry.nameBytes.byteLength + extraLen);
  const dv = new DataView(buf.buffer);
  const { dosTime, dosDate } = encodeDosDateTime(entry.mtime);

  const versionNeeded =
    needSize64 || needOff64 || entry.usedZip64Local ? ZIP_VERSION_ZIP64 : ZIP_VERSION_CLASSIC;

  dv.setUint32(0, CENTRAL_HEADER_SIGNATURE, true);
  dv.setUint16(4, (ZIP_OS_UNIX << 8) | versionNeeded, true);
  dv.setUint16(6, versionNeeded, true);
  dv.setUint16(8, ZIP_FLAGS_DATA_DESCRIPTOR_UTF8, true);
  dv.setUint16(10, ZIP_METHOD_STORE, true);
  dv.setUint16(12, dosTime, true);
  dv.setUint16(14, dosDate, true);
  dv.setUint32(16, entry.crc >>> 0, true);
  dv.setUint32(20, needSize64 ? UINT32_MAX : Number(entry.size), true);
  dv.setUint32(24, needSize64 ? UINT32_MAX : Number(entry.size), true);
  dv.setUint16(28, entry.nameBytes.byteLength, true);
  dv.setUint16(30, extraLen, true);
  dv.setUint16(32, 0, true);
  dv.setUint16(34, 0, true);
  dv.setUint16(36, 0, true);
  dv.setUint32(38, 0, true);
  dv.setUint32(42, needOff64 ? UINT32_MAX : Number(entry.localHeaderOffset), true);
  buf.set(entry.nameBytes, 46);

  let pos = 46 + entry.nameBytes.byteLength;

  if (zip64ExtraLen > 0) {
    dv.setUint16(pos, 0x0001, true);
    dv.setUint16(pos + 2, zip64PayloadLen, true);
    pos += 4;

    if (needSize64) {
      dv.setBigUint64(pos, entry.size, true);
      pos += 8;
      dv.setBigUint64(pos, entry.size, true);
      pos += 8;
    }

    if (needOff64) {
      dv.setBigUint64(pos, entry.localHeaderOffset, true);
      pos += 8;
    }
  }

  buf.set(timestampExtra, pos);

  return buf;
}

function buildEndOfCentralDirectory(
  count: bigint,
  cdSize: bigint,
  cdOffset: bigint,
  anyZip64Entry: boolean,
): Uint8Array[] {
  const out: Uint8Array[] = [];

  const needsZip64Eocd =
    count >= UINT16_MAX_BIG ||
    cdSize >= UINT32_MAX_BIG ||
    cdOffset >= UINT32_MAX_BIG ||
    anyZip64Entry;

  if (needsZip64Eocd) {
    const z64 = new Uint8Array(56);
    const zv = new DataView(z64.buffer);
    zv.setUint32(0, ZIP64_EOCD_SIGNATURE, true);
    zv.setBigUint64(4, 44n, true);
    zv.setUint16(12, (ZIP_OS_UNIX << 8) | ZIP_VERSION_ZIP64, true);
    zv.setUint16(14, ZIP_VERSION_ZIP64, true);
    zv.setUint32(16, 0, true);
    zv.setUint32(20, 0, true);
    zv.setBigUint64(24, count, true);
    zv.setBigUint64(32, count, true);
    zv.setBigUint64(40, cdSize, true);
    zv.setBigUint64(48, cdOffset, true);
    out.push(z64);

    const loc = new Uint8Array(20);
    const lv = new DataView(loc.buffer);
    lv.setUint32(0, ZIP64_LOCATOR_SIGNATURE, true);
    lv.setUint32(4, 0, true);
    lv.setBigUint64(8, cdOffset + cdSize, true);
    lv.setUint32(16, 1, true);
    out.push(loc);
  }

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIGNATURE, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, count >= UINT16_MAX_BIG ? UINT16_MAX : Number(count), true);
  ev.setUint16(10, count >= UINT16_MAX_BIG ? UINT16_MAX : Number(count), true);
  ev.setUint32(12, cdSize >= UINT32_MAX_BIG ? UINT32_MAX : Number(cdSize), true);
  ev.setUint32(16, cdOffset >= UINT32_MAX_BIG ? UINT32_MAX : Number(cdOffset), true);
  ev.setUint16(20, 0, true);
  out.push(eocd);

  return out;
}

function isAsyncIterable(
  value: Iterable<ZipStreamEntry> | AsyncIterable<ZipStreamEntry>,
): value is AsyncIterable<ZipStreamEntry> {
  return Symbol.asyncIterator in value;
}

function getEntryIterator(
  entries: Iterable<ZipStreamEntry> | AsyncIterable<ZipStreamEntry>,
): Iterator<ZipStreamEntry> | AsyncIterator<ZipStreamEntry> {
  if (isAsyncIterable(entries)) {
    return entries[Symbol.asyncIterator]();
  }

  return entries[Symbol.iterator]();
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;

  const merged = new Uint8Array(totalBytes);
  let pos = 0;

  for (const chunk of chunks) {
    merged.set(chunk, pos);
    pos += chunk.byteLength;
  }

  return merged;
}

/**
 * Normalizes S3 keys into safe relative archive entry names without `..`,
 * backslashes, leading slashes, Windows drive letters, or duplicates.
 */
export function sanitizeZipEntryName(key: string, usedNames: Set<string>): string {
  const parts = key
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => stripControlChars(seg))
    .filter((seg) => seg !== "" && seg !== "." && seg !== "..");

  if (parts.length > 0 && /^[A-Za-z]:/.test(parts[0]!)) {
    const stripped = parts[0]!.replace(/^[A-Za-z]:/, "");

    if (stripped) {
      parts[0] = stripped;
    } else {
      parts.shift();
    }
  }

  const base = parts.join("/") || "file";

  if (!usedNames.has(base)) {
    usedNames.add(base);

    return base;
  }

  const slashIdx = base.lastIndexOf("/");
  const dir = slashIdx === -1 ? "" : base.slice(0, slashIdx + 1);
  const file = slashIdx === -1 ? base : base.slice(slashIdx + 1);
  const dotIdx = file.lastIndexOf(".");
  const stem = dotIdx <= 0 ? file : file.slice(0, dotIdx);
  const ext = dotIdx <= 0 ? "" : file.slice(dotIdx);

  let counter = 2;

  while (true) {
    const candidate = `${dir}${stem} (${counter})${ext}`;

    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);

      return candidate;
    }

    counter++;
  }
}

/**
 * Pull-based streamed ZIP64 Store writer (S3 GetObject -> ZIP64 -> HTTP) with:
 * - true 64-bit offsets/sizes and >65,535 entry support,
 * - preserved S3 LastModified timestamps (DOS + 0x5455 UTC extra field),
 * - slow-start bounded prefetch after the first entry completes,
 * - graceful skipping of objects that disappear (`NoSuchKey` / 404) mid-stream.
 */
export function createZipStream(source: ZipStreamSource): ReadableStream<Uint8Array> {
  const { client, bucket, entries } = source;
  const maxConcurrency = Math.max(1, source.prefetchConcurrency ?? DEFAULT_PREFETCH_CONCURRENCY);
  const bufferBudgetMax = Math.max(0, source.prefetchBufferBytes ?? DEFAULT_PREFETCH_BUFFER_BYTES);
  const usedNames = new Set<string>();
  const abortController = new AbortController();
  const iterator = getEntryIterator(entries);

  const outChunks: Uint8Array[] = [];
  let outHead = 0;

  const completed: CompletedEntry[] = [];
  let anyZip64Entry = false;
  let currentOffset = source.initialOffset ?? 0n;
  let cdOffset = 0n;
  let cdSize = 0n;
  let cdIndex = 0;
  let phase: "entries" | "central-dir" | "done" = "entries";

  let iteratorDone = false;
  let nextEntryPromise: Promise<IteratorResult<ZipStreamEntry>> | null = null;
  let fillingPromise: Promise<void> | null = null;
  const slots: PrefetchSlot[] = [];
  let activeEntry: ActiveEntryState | null = null;
  let reservedBufferBytes = 0;
  let finishedCalled = false;

  const finishOnce = () => {
    if (finishedCalled) return;
    finishedCalled = true;
    source.onFinish?.();
  };

  const releaseReserved = (bytes: number) => {
    reservedBufferBytes = Math.max(0, reservedBufferBytes - bytes);
  };

  const enqueueOut = (chunk: Uint8Array) => {
    if (chunk.byteLength > 0) {
      outChunks.push(chunk);
    }
  };

  const dequeueOut = (): Uint8Array | null => {
    if (outHead >= outChunks.length) return null;

    const chunk = outChunks[outHead]!;
    outHead++;

    if (outHead === outChunks.length) {
      outChunks.length = 0;
      outHead = 0;
    }

    return chunk;
  };

  const cleanupSlot = async (slot: PrefetchSlot) => {
    if (slot.reservedBytes > 0) {
      releaseReserved(slot.reservedBytes);
      slot.reservedBytes = 0;
    }

    const reader = slot.reader;
    slot.reader = null;

    if (reader) {
      await reader.cancel().catch(() => {});
    }

    if (slot.drainPromise) {
      await slot.drainPromise.catch(() => {});
      slot.drainPromise = null;
    }
  };

  const cleanupAll = async () => {
    abortController.abort();

    if (activeEntry) {
      if (activeEntry.reservedBytes > 0) {
        releaseReserved(activeEntry.reservedBytes);
        activeEntry.reservedBytes = 0;
      }

      const reader = activeEntry.reader;
      activeEntry.reader = null;

      if (reader) {
        await reader.cancel().catch(() => {});
      }

      activeEntry = null;
    }

    const pending = slots.splice(0, slots.length);
    await Promise.all(pending.map((slot) => cleanupSlot(slot)));

    if (iterator.return) {
      await Promise.resolve(iterator.return()).catch(() => {});
    }
  };

  const drainSlotInBackground = (slot: PrefetchSlot, reader: ByteStreamReader) => {
    slot.drainPromise = (async () => {
      try {
        let actualBytes = 0;

        while (!abortController.signal.aborted) {
          const { done, value } = await reader.read();

          if (done) break;

          if (value && value.byteLength > 0) {
            slot.bufferedChunks.push(value);
            actualBytes += value.byteLength;

            if (actualBytes > slot.reservedBytes) {
              const delta = actualBytes - slot.reservedBytes;
              reservedBufferBytes += delta;
              slot.reservedBytes = actualBytes;
            }
          }
        }

        slot.reader = null;
        slot.status = "buffered";
      } catch (err) {
        slot.reader = null;

        if (!abortController.signal.aborted) {
          slot.error = toError(err instanceof Error ? err : String(err));
          slot.status = "error";
        }
      }
    })();
  };

  const startPrefetchSlot = (entry: ZipStreamEntry, eagerBuffer: boolean): PrefetchSlot => {
    const slot: PrefetchSlot = {
      entry,
      status: "fetching",
      promise: Promise.resolve(),
      response: null,
      reader: null,
      bufferedChunks: [],
      reservedBytes: 0,
      drainPromise: null,
      error: null,
    };

    slot.promise = (async () => {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: entry.key }), {
          abortSignal: abortController.signal,
        });

        if (abortController.signal.aborted) {
          if (res.Body) {
            await res.Body.transformToWebStream()
              .cancel()
              .catch(() => {});
          }

          return;
        }

        slot.response = res;

        if (!res.Body) {
          slot.status = "buffered";

          return;
        }

        const reader = res.Body.transformToWebStream().getReader();
        slot.reader = reader;

        const length = res.ContentLength;

        const canBuffer =
          eagerBuffer &&
          length !== undefined &&
          length >= 0 &&
          length <= PREFETCH_SMALL_FILE_MAX_BYTES &&
          reservedBufferBytes + length <= bufferBudgetMax;

        if (canBuffer) {
          reservedBufferBytes += length;
          slot.reservedBytes = length;
          drainSlotInBackground(slot, reader);
        } else {
          slot.status = "streaming";
        }
      } catch (err) {
        if (abortController.signal.aborted) return;

        if (isNotFoundError(err)) {
          slot.status = "skipped";

          return;
        }

        slot.error = toError(err instanceof Error ? err : String(err));
        slot.status = "error";
      }
    })();

    return slot;
  };

  const fillPrefetchWindow = async (): Promise<void> => {
    if (iteratorDone || abortController.signal.aborted) return;

    if (fillingPromise) {
      await fillingPromise;

      return;
    }

    const run = async () => {
      // Slow start: keep only the first entry in flight until entry #0 finishes,
      // so early cancels never open subsequent objects unnecessarily.
      const desiredSlots = completed.length === 0 ? 1 : maxConcurrency;

      while (
        !iteratorDone &&
        !abortController.signal.aborted &&
        slots.length + (activeEntry ? 1 : 0) < desiredSlots
      ) {
        if (!nextEntryPromise) {
          nextEntryPromise = Promise.resolve(iterator.next());
        }

        const result = await nextEntryPromise;
        nextEntryPromise = null;

        if (abortController.signal.aborted) break;

        if (result.done) {
          iteratorDone = true;
          break;
        }

        const eagerBuffer = activeEntry !== null || slots.length > 0;
        slots.push(startPrefetchSlot(result.value, eagerBuffer));
      }
    };

    fillingPromise = run().finally(() => {
      fillingPromise = null;
    });

    await fillingPromise;
  };

  const emitCentralDirectoryBatch = () => {
    const batch: Uint8Array[] = [];
    let batchBytes = 0;

    while (cdIndex < completed.length && batchBytes < CENTRAL_DIRECTORY_FLUSH_BYTES) {
      const header = buildCentralDirectoryHeader(completed[cdIndex]!);
      cdIndex++;
      batch.push(header);
      batchBytes += header.byteLength;
      cdSize += BigInt(header.byteLength);
    }

    if (batch.length > 0) {
      enqueueOut(concatChunks(batch, batchBytes));
    }

    if (cdIndex >= completed.length) {
      const footers = buildEndOfCentralDirectory(
        BigInt(completed.length),
        cdSize,
        cdOffset,
        anyZip64Entry,
      );

      for (const footer of footers) {
        enqueueOut(footer);
      }

      phase = "done";
    }
  };

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          while (outHead >= outChunks.length && phase !== "done") {
            if (phase === "central-dir") {
              emitCentralDirectoryBatch();
              continue;
            }

            if (activeEntry) {
              if (activeEntry.bufferedChunks) {
                if (activeEntry.bufferedHead < activeEntry.bufferedChunks.length) {
                  const chunk = activeEntry.bufferedChunks[activeEntry.bufferedHead]!;
                  activeEntry.bufferedHead++;

                  if (chunk.byteLength > 0) {
                    activeEntry.crc = crc32(chunk, activeEntry.crc) >>> 0;
                    activeEntry.size += BigInt(chunk.byteLength);
                    currentOffset += BigInt(chunk.byteLength);
                    enqueueOut(chunk);
                  }

                  continue;
                }

                releaseReserved(activeEntry.reservedBytes);
                activeEntry.reservedBytes = 0;
                activeEntry.bufferedChunks = null;
              }

              if (activeEntry.reader) {
                const { done, value } = await activeEntry.reader.read();

                if (!done) {
                  if (value && value.byteLength > 0) {
                    activeEntry.crc = crc32(value, activeEntry.crc) >>> 0;
                    activeEntry.size += BigInt(value.byteLength);
                    currentOffset += BigInt(value.byteLength);
                    enqueueOut(value);
                  }

                  continue;
                }

                activeEntry.reader = null;
              }

              const dd = buildDataDescriptor(
                activeEntry.crc,
                activeEntry.size,
                activeEntry.usedZip64Local,
              );

              currentOffset += BigInt(dd.byteLength);
              enqueueOut(dd);
              completed.push({
                nameBytes: activeEntry.nameBytes,
                crc: activeEntry.crc,
                size: activeEntry.size,
                localHeaderOffset: activeEntry.localHeaderOffset,
                mtime: activeEntry.mtime,
                usedZip64Local: activeEntry.usedZip64Local,
              });
              activeEntry = null;
              continue;
            }

            await fillPrefetchWindow();

            if (slots.length === 0) {
              cdOffset = currentOffset;
              phase = "central-dir";
              continue;
            }

            const slot = slots.shift()!;
            await slot.promise;

            if (slot.drainPromise) {
              await slot.drainPromise;
              slot.drainPromise = null;
            }

            if (slot.status === "skipped") {
              console.warn(`[kova] Skipped missing object during ZIP stream: ${slot.entry.key}`);
              source.onSkip?.(slot.entry.key, "NoSuchKey");
              continue;
            }

            if (slot.status === "error") {
              throw slot.error ?? new Error(`Failed to fetch ${slot.entry.key}`);
            }

            const res = slot.response;
            const safeName = sanitizeZipEntryName(slot.entry.name, usedNames);
            const nameBytes = utf8Encoder.encode(safeName);
            const mtime = res?.LastModified ?? slot.entry.lastModified ?? new Date();
            const knownSize = res?.ContentLength ?? slot.entry.size;

            const useZip64Local =
              knownSize !== undefined && knownSize >= 0 && BigInt(knownSize) >= UINT32_MAX_BIG;

            if (useZip64Local) anyZip64Entry = true;

            const localHeaderOffset = currentOffset;
            const lfh = buildLocalFileHeader(nameBytes, mtime, useZip64Local);
            currentOffset += BigInt(lfh.byteLength);
            enqueueOut(lfh);

            activeEntry = {
              nameBytes,
              localHeaderOffset,
              mtime,
              usedZip64Local: useZip64Local,
              crc: 0,
              size: 0n,
              reader: slot.reader,
              bufferedChunks: slot.bufferedChunks.length > 0 ? slot.bufferedChunks : null,
              bufferedHead: 0,
              reservedBytes: slot.reservedBytes,
            };
            slot.reader = null;
            slot.reservedBytes = 0;

            // Start prefetching ahead now that entry #0 is active only once entry #0 has completed.
            if (completed.length > 0) {
              void fillPrefetchWindow().catch(() => {});
            }
          }

          const nextChunk = dequeueOut();

          if (nextChunk) {
            controller.enqueue(nextChunk);

            return;
          }

          if (phase === "done") {
            finishOnce();
            controller.close();
          }
        } catch (err) {
          const aborted = abortController.signal.aborted;

          if (!aborted) {
            console.error("[kova] ZIP stream failed:", err);
          }

          await cleanupAll();
          finishOnce();
          controller.error(err);
        }
      },
      async cancel() {
        await cleanupAll();
        finishOnce();
      },
    },
    { highWaterMark: 1 },
  );
}
