/**
 * Lists a ZIP archive from its End Of Central Directory and central directory, so a
 * remote archive can be inspected with a couple of HTTP Range reads instead of a
 * full download. Handles ZIP64 archives and trailing archive comments.
 */

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;

const EOCD_SIZE = 22;
const ZIP64_LOCATOR_SIZE = 20;
const ZIP64_EOCD_SIZE = 56;
const CENTRAL_HEADER_SIZE = 46;
const LOCAL_HEADER_SIZE = 30;
const MAX_COMMENT_LENGTH = 0xffff;

/** Bytes read from the end of the file: largest EOCD + comment + ZIP64 locator. */
export const ZIP_TAIL_BYTES = EOCD_SIZE + MAX_COMMENT_LENGTH + ZIP64_LOCATOR_SIZE;

export interface ZipCentralEntry {
  name: string;
  isDir: boolean;
  /** Uncompressed size in bytes. */
  size: number;
  compressedSize: number;
  /** 0 = stored, 8 = deflate; anything else can only be listed. */
  method: number;
  encrypted: boolean;
  modified: Date | null;
  localHeaderOffset: number;
}

export interface ZipDirectoryLocation {
  entryCount: number;
  directoryOffset: number;
  directorySize: number;
  comment: string;
  zip64: boolean;
}

export interface ZipEndLocation extends ZipDirectoryLocation {
  /** Absolute offset of the End Of Central Directory record. */
  eocdOffset: number;
  /** Absolute offset of the ZIP64 end record, when the archive has one. */
  zip64RecordOffset: number | null;
}

export interface Zip64EndRecord {
  entryCount: number;
  directorySize: number;
  directoryOffset: number;
}

/** Reads bytes `[start, end)` of the archive. */
export type ZipByteReader = (start: number, end: number) => Promise<Uint8Array>;

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipFormatError";
  }
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function readUint64(dv: DataView, offset: number): number {
  const value = dv.getBigUint64(offset, true);

  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ZipFormatError("Archive offsets are too large to read");
  }

  return Number(value);
}

const utf8 = new TextDecoder("utf-8");
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
const latin1 = new TextDecoder("latin1");

function decodeName(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return utf8.decode(bytes);

  try {
    return strictUtf8.decode(bytes);
  } catch {
    return latin1.decode(bytes);
  }
}

function dosDateTime(time: number, date: number): Date | null {
  const day = date & 0x1f;
  const month = (date >> 5) & 0x0f;

  if (day === 0 || month === 0) return null;

  return new Date(
    ((date >> 9) & 0x7f) + 1980,
    month - 1,
    day,
    (time >> 11) & 0x1f,
    (time >> 5) & 0x3f,
    (time & 0x1f) * 2,
  );
}

/**
 * Finds the End Of Central Directory record in the last bytes of an archive.
 * `tailOffset` is the absolute position of `tail[0]` within the archive.
 */
export function locateCentralDirectory(tail: Uint8Array, tailOffset: number): ZipEndLocation {
  const dv = view(tail);
  let eocd = -1;
  let fallback = -1;

  // Scan backwards; prefer a record whose comment length reaches exactly the end of file
  for (let i = tail.length - EOCD_SIZE; i >= 0; i--) {
    if (dv.getUint32(i, true) !== EOCD_SIGNATURE) continue;

    const commentLength = dv.getUint16(i + 20, true);

    if (i + EOCD_SIZE + commentLength === tail.length) {
      eocd = i;
      break;
    }

    if (fallback === -1 && i + EOCD_SIZE + commentLength <= tail.length) fallback = i;
  }

  if (eocd === -1) eocd = fallback;

  if (eocd === -1) throw new ZipFormatError("Not a ZIP archive (no end of central directory)");

  const commentLength = dv.getUint16(eocd + 20, true);
  const comment = utf8.decode(tail.subarray(eocd + EOCD_SIZE, eocd + EOCD_SIZE + commentLength));
  const entryCount = dv.getUint16(eocd + 10, true);
  const directorySize = dv.getUint32(eocd + 12, true);
  const directoryOffset = dv.getUint32(eocd + 16, true);
  const locator = eocd - ZIP64_LOCATOR_SIZE;

  const hasLocator = locator >= 0 && dv.getUint32(locator, true) === ZIP64_LOCATOR_SIGNATURE;

  const needsZip64 =
    entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff;

  if (needsZip64 && !hasLocator) {
    throw new ZipFormatError("ZIP64 archive is missing its locator record");
  }

  return {
    entryCount,
    directoryOffset,
    directorySize,
    comment,
    zip64: hasLocator,
    eocdOffset: tailOffset + eocd,
    zip64RecordOffset: hasLocator ? readUint64(dv, locator + 8) : null,
  };
}

/** Parses the 56-byte ZIP64 End Of Central Directory record. */
export function parseZip64EndRecord(record: Uint8Array): Zip64EndRecord {
  if (record.length < ZIP64_EOCD_SIZE) throw new ZipFormatError("Truncated ZIP64 record");

  const dv = view(record);

  if (dv.getUint32(0, true) !== ZIP64_EOCD_SIGNATURE) {
    throw new ZipFormatError("Invalid ZIP64 end of central directory");
  }

  return {
    entryCount: readUint64(dv, 32),
    directorySize: readUint64(dv, 40),
    directoryOffset: readUint64(dv, 48),
  };
}

/** Parses `count` central directory file headers. */
export function parseCentralDirectory(directory: Uint8Array, count: number): ZipCentralEntry[] {
  const dv = view(directory);
  const entries: ZipCentralEntry[] = [];
  let pos = 0;

  for (let n = 0; n < count; n++) {
    if (pos + CENTRAL_HEADER_SIZE > directory.length) {
      throw new ZipFormatError("Central directory is truncated");
    }

    if (dv.getUint32(pos, true) !== CENTRAL_HEADER_SIGNATURE) {
      throw new ZipFormatError("Invalid central directory entry");
    }

    const flags = dv.getUint16(pos + 8, true);
    const nameLength = dv.getUint16(pos + 28, true);
    const extraLength = dv.getUint16(pos + 30, true);
    const commentLength = dv.getUint16(pos + 32, true);
    const nameStart = pos + CENTRAL_HEADER_SIZE;
    const extraStart = nameStart + nameLength;
    const next = extraStart + extraLength + commentLength;

    if (next > directory.length) throw new ZipFormatError("Central directory is truncated");

    let compressedSize = dv.getUint32(pos + 20, true);
    let size = dv.getUint32(pos + 24, true);
    let localHeaderOffset = dv.getUint32(pos + 42, true);
    let modified = dosDateTime(dv.getUint16(pos + 12, true), dv.getUint16(pos + 14, true));

    // Extra fields: ZIP64 sizes/offset (0x0001) and extended UTC timestamp (0x5455)
    for (let x = extraStart; x + 4 <= extraStart + extraLength;) {
      const id = dv.getUint16(x, true);
      const length = dv.getUint16(x + 2, true);
      const data = x + 4;

      if (id === 0x0001) {
        let field = data;

        if (size === 0xffffffff && field + 8 <= data + length) {
          size = readUint64(dv, field);
          field += 8;
        }

        if (compressedSize === 0xffffffff && field + 8 <= data + length) {
          compressedSize = readUint64(dv, field);
          field += 8;
        }

        if (localHeaderOffset === 0xffffffff && field + 8 <= data + length) {
          localHeaderOffset = readUint64(dv, field);
        }
      } else if (id === 0x5455 && length >= 5 && (dv.getUint8(data) & 1) === 1) {
        modified = new Date(dv.getUint32(data + 1, true) * 1000);
      }

      x = data + length;
    }

    const name = decodeName(directory.subarray(nameStart, extraStart), (flags & 0x800) !== 0);

    entries.push({
      name,
      isDir: name.endsWith("/"),
      size,
      compressedSize,
      method: dv.getUint16(pos + 10, true),
      encrypted: (flags & 1) !== 0,
      modified,
      localHeaderOffset,
    });

    pos = next;
  }

  return entries;
}

export interface ZipDirectory {
  entries: ZipCentralEntry[];
  comment: string;
  zip64: boolean;
}

/**
 * Lists an archive of `size` bytes with at most three reads: the tail (EOCD, comment,
 * ZIP64 locator), the ZIP64 record when it isn't in the tail, and the central directory
 * when it isn't in the tail either. Refuses directories over `maxDirectoryBytes`.
 */
export async function readZipDirectory(
  read: ZipByteReader,
  size: number,
  maxDirectoryBytes = 32 * 1024 * 1024,
): Promise<ZipDirectory> {
  if (size < EOCD_SIZE) throw new ZipFormatError("Not a ZIP archive (file too small)");

  const tailStart = Math.max(0, size - ZIP_TAIL_BYTES);
  const tail = await read(tailStart, size);
  const located = locateCentralDirectory(tail, tailStart);
  let { entryCount, directoryOffset, directorySize } = located;

  if (located.zip64RecordOffset !== null) {
    const recordStart = located.zip64RecordOffset;

    const record =
      recordStart >= tailStart && recordStart + ZIP64_EOCD_SIZE <= size
        ? tail.subarray(recordStart - tailStart, recordStart - tailStart + ZIP64_EOCD_SIZE)
        : await read(recordStart, recordStart + ZIP64_EOCD_SIZE);

    ({ entryCount, directoryOffset, directorySize } = parseZip64EndRecord(record));
  }

  if (directoryOffset + directorySize > size) {
    throw new ZipFormatError("Central directory points past the end of the file");
  }

  if (directorySize > maxDirectoryBytes) {
    throw new ZipFormatError(
      `Archive lists ${entryCount.toLocaleString()} entries; the directory is too large to preview`,
    );
  }

  if (entryCount === 0 || directorySize === 0) {
    return { entries: [], comment: located.comment, zip64: located.zip64 };
  }

  const directory =
    directoryOffset >= tailStart
      ? tail.subarray(directoryOffset - tailStart, directoryOffset - tailStart + directorySize)
      : await read(directoryOffset, directoryOffset + directorySize);

  return {
    entries: parseCentralDirectory(directory, entryCount),
    comment: located.comment,
    zip64: located.zip64,
  };
}

/**
 * Reads one entry's compressed bytes via its local header (whose name/extra lengths
 * can differ from the central directory's). Returns the raw stored/deflated data.
 */
export async function readZipEntryData(
  read: ZipByteReader,
  entry: ZipCentralEntry,
): Promise<Uint8Array> {
  const header = await read(entry.localHeaderOffset, entry.localHeaderOffset + LOCAL_HEADER_SIZE);
  const dv = view(header);

  if (header.length < LOCAL_HEADER_SIZE || dv.getUint32(0, true) !== LOCAL_HEADER_SIGNATURE) {
    throw new ZipFormatError("Invalid local file header");
  }

  const dataStart =
    entry.localHeaderOffset + LOCAL_HEADER_SIZE + dv.getUint16(26, true) + dv.getUint16(28, true);

  return read(dataStart, dataStart + entry.compressedSize);
}

/**
 * Byte reader over HTTP Range requests (presigned or proxied URLs). A server that
 * ignores Range would send the whole file, so a non-206 answer is cancelled and fails.
 */
export function httpRangeReader(
  url: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): ZipByteReader {
  return async (start, end) => {
    if (end <= start) return new Uint8Array(0);

    const res = await fetchImpl(url, {
      headers: { Range: `bytes=${start}-${end - 1}` },
      signal,
    });

    if (res.status !== 206) {
      await res.body?.cancel().catch(() => {});

      throw new ZipFormatError(
        res.ok
          ? "The storage server does not support partial downloads (HTTP Range)"
          : `HTTP ${res.status}`,
      );
    }

    return new Uint8Array(await res.arrayBuffer());
  };
}
