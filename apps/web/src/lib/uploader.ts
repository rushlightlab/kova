import { multipartApi, objectsApi } from "@/lib/api";

export const MULTIPART_THRESHOLD_BYTES = 10 * 1024 * 1024; // 10 MB
export const MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB parts
export const DEFAULT_CONCURRENCY = 4;

export type UploadStatus = "queued" | "uploading" | "paused" | "completed" | "cancelled" | "error";

const EXT_MIME_MAP = new Map<string, string>(
  Object.entries({
    // 3D models
    glb: "model/gltf-binary",
    gltf: "model/gltf+json",
    stl: "model/stl",
    obj: "model/obj",
    // Data / Databases
    parquet: "application/vnd.apache.parquet",
    sqlite: "application/vnd.sqlite3",
    sqlite3: "application/vnd.sqlite3",
    db: "application/vnd.sqlite3",
    // Office
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ods: "application/vnd.oasis.opendocument.spreadsheet",
    // Images
    avif: "image/avif",
    webp: "image/webp",
    heic: "image/heic",
    heif: "image/heif",
    tif: "image/tiff",
    tiff: "image/tiff",
    svg: "image/svg+xml",
    ico: "image/x-icon",
    // Fonts
    woff2: "font/woff2",
    woff: "font/woff",
    ttf: "font/ttf",
    otf: "font/otf",
    // Audio / Video
    opus: "audio/opus",
    flac: "audio/flac",
    mkv: "video/x-matroska",
    m4v: "video/x-m4v",
    // Text / Code
    md: "text/markdown; charset=utf-8",
    mdx: "text/markdown; charset=utf-8",
    yaml: "application/yaml",
    yml: "application/yaml",
    toml: "application/toml",
    json: "application/json",
    jsonl: "application/x-ndjson",
    ndjson: "application/x-ndjson",
    ts: "text/typescript; charset=utf-8",
    tsx: "text/typescript; charset=utf-8",
    sql: "application/sql",
    graphql: "application/graphql",
    csv: "text/csv; charset=utf-8",
    tsv: "text/tab-separated-values; charset=utf-8",
  }),
);

export function inferContentType(filename: string, browserType?: string): string {
  if (browserType && browserType !== "application/octet-stream") {
    return browserType;
  }

  const ext = filename.split(".").pop()?.toLowerCase() ?? "";

  return EXT_MIME_MAP.get(ext) ?? browserType ?? "application/octet-stream";
}

export type UploadMode = "single" | "multipart" | "proxy";

export interface UploadTaskState {
  id: string;
  connectionId: string;
  bucket: string;
  key: string;
  filename: string;
  size: number;
  loaded: number;
  status: UploadStatus;
  mode: UploadMode;
  error?: string;
  uploadId?: string;
  /** Set while waiting for a Keep both / Replace / Skip decision. */
  conflict?: boolean;
}

export function uploadModeFor(size: number, proxyMode: boolean): UploadMode {
  if (proxyMode) return "proxy";

  return size > MULTIPART_THRESHOLD_BYTES ? "multipart" : "single";
}

/** Thrown when an upload stops because its AbortSignal fired. */
export class UploadCancelledError extends Error {
  constructor() {
    super("Upload cancelled");
    this.name = "UploadCancelledError";
  }
}

export interface PutBlobOptions {
  contentType?: string;
  withCredentials?: boolean;
  signal?: AbortSignal;
  onProgress: (loaded: number) => void;
}

/**
 * The network edges the uploader talks to. The default goes through XHR (for
 * byte progress) and the Kova API; tests pass an in-memory implementation.
 */
export interface UploadTransport {
  /** PUTs a body and resolves with the response ETag header (if exposed). */
  putBlob: (url: string, body: Blob, options: PutBlobOptions) => Promise<string | null>;
  presignPut: typeof objectsApi.presignPut;
  confirm: typeof objectsApi.confirm;
  createMultipart: typeof multipartApi.create;
  presignPart: typeof multipartApi.presignPart;
  completeMultipart: typeof multipartApi.complete;
  abortMultipart: typeof multipartApi.abort;
}

function xhrPutBlob(url: string, body: Blob, options: PutBlobOptions): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const { signal } = options;

    if (signal?.aborted) {
      reject(new UploadCancelledError());

      return;
    }

    const xhr = new XMLHttpRequest();
    const onAbortSignal = () => xhr.abort();

    xhr.open("PUT", url);
    xhr.withCredentials = Boolean(options.withCredentials);

    if (options.contentType) xhr.setRequestHeader("Content-Type", options.contentType);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) options.onProgress(e.loaded);
    };

    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbortSignal);

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.getResponseHeader("ETag"));
      } else {
        reject(
          new Error(
            options.withCredentials
              ? `Proxy upload failed (${xhr.status})`
              : `S3 upload failed (${xhr.status})`,
          ),
        );
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener("abort", onAbortSignal);
      reject(
        new Error(
          options.withCredentials
            ? "Proxy upload network error"
            : "Direct upload blocked (likely missing bucket CORS). Enable Proxy Fallback or apply CORS in Settings.",
        ),
      );
    };

    xhr.onabort = () => {
      signal?.removeEventListener("abort", onAbortSignal);
      reject(new UploadCancelledError());
    };

    signal?.addEventListener("abort", onAbortSignal, { once: true });
    xhr.send(body);
  });
}

export const defaultUploadTransport: UploadTransport = {
  putBlob: xhrPutBlob,
  presignPut: (body) => objectsApi.presignPut(body),
  confirm: (body) => objectsApi.confirm(body),
  createMultipart: (body) => multipartApi.create(body),
  presignPart: (body) => multipartApi.presignPart(body),
  completeMultipart: (body) => multipartApi.complete(body),
  abortMultipart: (body) => multipartApi.abort(body),
};

export interface UploadFileOptions {
  file: File;
  connectionId: string;
  bucket: string;
  key: string;
  proxyMode: boolean;
  onProgress: (loaded: number, uploadId?: string) => void;
  /** Multipart uploads wait between parts while this returns true. */
  isPaused: () => boolean;
  /** Aborts in-flight requests; multipart uploads are also aborted server-side. */
  signal: AbortSignal;
  /** Parts uploaded at once for multipart uploads. */
  partConcurrency?: number;
  transport?: UploadTransport;
  /** Wait between pause checks (ms). */
  pausePollMs?: number;
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new UploadCancelledError();
}

function waitWhilePaused(isPaused: () => boolean, signal: AbortSignal, pollMs: number) {
  return new Promise<void>((resolve) => {
    const check = () => {
      if (!isPaused() || signal.aborted) {
        resolve();

        return;
      }

      setTimeout(check, pollMs);
    };

    check();
  });
}

/**
 * Direct-to-S3 single-PUT & resumable concurrent multipart uploader
 * with pause/resume/cancel, proxy fallback, and `navigator.sendBeacon` cleanup.
 * Rejects with UploadCancelledError when `signal` aborts.
 */
export async function uploadFileToBucket(options: UploadFileOptions): Promise<void> {
  const { file, connectionId, bucket, key, proxyMode, onProgress, isPaused, signal } = options;
  const transport = options.transport ?? defaultUploadTransport;
  const pollMs = options.pausePollMs ?? 200;
  const contentType = inferContentType(file.name, file.type);

  throwIfCancelled(signal);

  // Proxy fallback mode (no CORS required)
  if (proxyMode) {
    const qs = new URLSearchParams({ connectionId, bucket, key });

    await transport.putBlob(`/api/objects/proxy?${qs.toString()}`, file, {
      contentType,
      withCredentials: true,
      signal,
      onProgress: (loaded) => onProgress(loaded),
    });
    onProgress(file.size);

    return;
  }

  // Direct single-PUT for files <= 10 MB
  if (file.size <= MULTIPART_THRESHOLD_BYTES) {
    const { url } = await transport.presignPut({ connectionId, bucket, key, contentType });

    throwIfCancelled(signal);

    const etag = await transport.putBlob(url, file, {
      contentType,
      signal,
      onProgress: (loaded) => onProgress(loaded),
    });

    await transport.confirm({ connectionId, bucket, key, size: file.size, etag });
    onProgress(file.size);

    return;
  }

  // Resumable concurrent multipart upload for files > 10 MB
  const { uploadId } = await transport.createMultipart({
    connectionId,
    bucket,
    key,
    contentType,
  });

  onProgress(0, uploadId);

  const totalParts = Math.ceil(file.size / MULTIPART_CHUNK_BYTES);
  const completedParts: Array<{ partNumber: number; etag: string }> = [];
  const partLoaded = new Map<number, number>();
  let nextPart = 1;

  const reportTotal = () => {
    let sum = 0;

    for (const v of partLoaded.values()) sum += v;
    onProgress(Math.min(sum, file.size), uploadId);
  };

  async function worker() {
    while (nextPart <= totalParts) {
      throwIfCancelled(signal);
      await waitWhilePaused(isPaused, signal, pollMs);
      throwIfCancelled(signal);

      if (nextPart > totalParts) return;

      const partNumber = nextPart++;
      const start = (partNumber - 1) * MULTIPART_CHUNK_BYTES;
      const end = Math.min(start + MULTIPART_CHUNK_BYTES, file.size);
      const blob = file.slice(start, end);

      const { url } = await transport.presignPart({
        connectionId,
        bucket,
        key,
        uploadId,
        partNumber,
      });

      const etag = await transport.putBlob(url, blob, {
        signal,
        onProgress: (loaded) => {
          partLoaded.set(partNumber, loaded);
          reportTotal();
        },
      });

      partLoaded.set(partNumber, blob.size);
      reportTotal();
      completedParts.push({ partNumber, etag: etag ?? `"part-${partNumber}"` });
    }
  }

  const concurrency = Math.max(1, options.partConcurrency ?? DEFAULT_CONCURRENCY);

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, totalParts) }, () => worker()));
    throwIfCancelled(signal);

    // S3 requires CompleteMultipartUpload parts in ascending order; workers finish out of order.
    completedParts.sort((a, b) => a.partNumber - b.partNumber);

    await transport.completeMultipart({
      connectionId,
      bucket,
      key,
      uploadId,
      size: file.size,
      parts: completedParts,
    });
    onProgress(file.size, uploadId);
  } catch (err) {
    await transport.abortMultipart({ connectionId, bucket, key, uploadId }).catch(() => {});

    throw signal.aborted ? new UploadCancelledError() : err;
  }
}

/**
 * Next free "name (n).ext" for a key that already exists: `report.pdf` becomes
 * `report (1).pdf`, then `report (2).pdf`, skipping any already taken.
 */
export function keepBothKey(key: string, taken: ReadonlySet<string>): string {
  const slash = key.lastIndexOf("/");
  const dir = key.slice(0, slash + 1);
  const name = key.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";

  for (let n = 1; ; n++) {
    const candidate = `${dir}${base} (${n})${ext}`;

    if (!taken.has(candidate)) return candidate;
  }
}

/** Clamps a server-provided upload concurrency to 1–16, falling back to the default. */
export function normalizeUploadConcurrency(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isInteger(value)) return DEFAULT_CONCURRENCY;

  return Math.min(16, Math.max(1, value));
}

/**
 * Best-effort abort of in-flight multipart uploads on tab close.
 */
export function sendAbortMultipartBeacon(payload: {
  connectionId: string;
  bucket: string;
  key: string;
  uploadId: string;
}): void {
  if (typeof navigator !== "undefined" && navigator.sendBeacon) {
    navigator.sendBeacon(
      "/api/multipart/abort",
      new Blob([JSON.stringify(payload)], { type: "text/plain" }),
    );
  }
}

const shortDateFormatter = new Intl.DateTimeFormat();

export function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";

  const ms = Date.parse(value);

  if (Number.isNaN(ms)) return "—";

  return shortDateFormatter.format(ms);
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);

  return `${value >= 10 || i === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}
