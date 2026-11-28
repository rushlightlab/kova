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

export interface UploadTaskState {
  id: string;
  connectionId: string;
  bucket: string;
  key: string;
  filename: string;
  size: number;
  loaded: number;
  status: UploadStatus;
  error?: string;
  uploadId?: string;
}

/**
 * Direct-to-S3 single-PUT & resumable concurrent multipart uploader
 * with pause/resume/cancel, proxy fallback, and `navigator.sendBeacon` cleanup.
 */
export async function uploadFileToBucket(options: {
  file: File;
  connectionId: string;
  bucket: string;
  key: string;
  proxyMode: boolean;
  onProgress: (loaded: number, uploadId?: string) => void;
  isPaused: () => boolean;
  isCancelled: () => boolean;
}): Promise<void> {
  const { file, connectionId, bucket, key, proxyMode, onProgress, isPaused, isCancelled } = options;
  const contentType = inferContentType(file.name, file.type);

  // Proxy fallback mode (no CORS required)
  if (proxyMode) {
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const qs = new URLSearchParams({ connectionId, bucket, key });
      xhr.open("PUT", `/api/objects/proxy?${qs.toString()}`);
      xhr.withCredentials = true;
      xhr.setRequestHeader("Content-Type", contentType);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded);
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(file.size);
          resolve();
        } else {
          reject(new Error(`Proxy upload failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => reject(new Error("Proxy upload network error"));
      xhr.send(file);
    });

    return;
  }

  // Direct single-PUT for files <= 10 MB
  if (file.size <= MULTIPART_THRESHOLD_BYTES) {
    const { url } = await objectsApi.presignPut({
      connectionId,
      bucket,
      key,
      contentType,
    });

    const etag = await putChunkWithProgress(url, file, contentType, (loaded) => onProgress(loaded));

    await objectsApi.confirm({
      connectionId,
      bucket,
      key,
      size: file.size,
      etag,
    });
    onProgress(file.size);

    return;
  }

  // Resumable concurrent multipart upload for files > 10 MB
  const { uploadId } = await multipartApi.create({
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
      if (isCancelled()) return;

      while (isPaused() && !isCancelled()) {
        await new Promise((r) => setTimeout(r, 200));
      }

      if (isCancelled()) return;

      const partNumber = nextPart++;
      const start = (partNumber - 1) * MULTIPART_CHUNK_BYTES;
      const end = Math.min(start + MULTIPART_CHUNK_BYTES, file.size);
      const blob = file.slice(start, end);

      const { url } = await multipartApi.presignPart({
        connectionId,
        bucket,
        key,
        uploadId,
        partNumber,
      });

      const etag = await putChunkWithProgress(url, blob, undefined, (loaded) => {
        partLoaded.set(partNumber, loaded);
        reportTotal();
      });

      partLoaded.set(partNumber, blob.size);
      reportTotal();
      completedParts.push({ partNumber, etag: etag ?? `"part-${partNumber}"` });
    }
  }

  try {
    const workers = Array.from({ length: Math.min(DEFAULT_CONCURRENCY, totalParts) }, () =>
      worker(),
    );

    await Promise.all(workers);

    if (isCancelled()) {
      await multipartApi.abort({ connectionId, bucket, key, uploadId });

      return;
    }

    await multipartApi.complete({
      connectionId,
      bucket,
      key,
      uploadId,
      size: file.size,
      parts: completedParts,
    });
    onProgress(file.size, uploadId);
  } catch (err) {
    await multipartApi.abort({ connectionId, bucket, key, uploadId }).catch(() => {});
    throw err;
  }
}

function putChunkWithProgress(
  url: string,
  body: Blob,
  contentType: string | undefined,
  onProgress: (loaded: number) => void,
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);

    if (contentType) {
      xhr.setRequestHeader("Content-Type", contentType);
    }

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded);
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.getResponseHeader("ETag"));
      } else {
        reject(new Error(`S3 upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () =>
      reject(
        new Error(
          "Direct upload blocked (likely missing bucket CORS). Enable Proxy Fallback or apply CORS in Settings.",
        ),
      );
    xhr.send(body);
  });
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
