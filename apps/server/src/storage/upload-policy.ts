/**
 * Server-side upload policy for anonymous share uploads: Kova (not the uploader)
 * decides the stored Content-Type, and only passive, non-scriptable types get a
 * specific MIME. Everything else (HTML, SVG, XML, JS, unknown) is stored as
 * `application/octet-stream` so a public bucket/CDN never renders uploader-chosen markup.
 */
const SAFE_UPLOAD_CONTENT_TYPES = new Map<string, string>([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["bmp", "image/bmp"],
  ["ico", "image/x-icon"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
  ["heic", "image/heic"],
  ["heif", "image/heif"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["flac", "audio/flac"],
  ["aac", "audio/aac"],
  ["m4a", "audio/mp4"],
  ["opus", "audio/opus"],
  ["mp4", "video/mp4"],
  ["m4v", "video/mp4"],
  ["webm", "video/webm"],
  ["mov", "video/quicktime"],
  ["mkv", "video/x-matroska"],
  ["pdf", "application/pdf"],
  ["txt", "text/plain; charset=utf-8"],
  ["log", "text/plain; charset=utf-8"],
  ["md", "text/markdown; charset=utf-8"],
  ["csv", "text/csv; charset=utf-8"],
  ["tsv", "text/tab-separated-values; charset=utf-8"],
  ["json", "application/json"],
  ["zip", "application/zip"],
  ["gz", "application/gzip"],
  ["tgz", "application/gzip"],
  ["tar", "application/x-tar"],
  ["7z", "application/x-7z-compressed"],
  ["rar", "application/vnd.rar"],
  ["doc", "application/msword"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xls", "application/vnd.ms-excel"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["ppt", "application/vnd.ms-powerpoint"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["odt", "application/vnd.oasis.opendocument.text"],
  ["ods", "application/vnd.oasis.opendocument.spreadsheet"],
  ["odp", "application/vnd.oasis.opendocument.presentation"],
  ["parquet", "application/vnd.apache.parquet"],
]);

export const FALLBACK_UPLOAD_CONTENT_TYPE = "application/octet-stream";

/** Largest single presigned PUT accepted by S3-compatible providers (5 GiB). */
export const MAX_SINGLE_PUT_BYTES = 5 * 1024 * 1024 * 1024;

const EXTENSION_PATTERN = /^[a-z0-9]{1,16}$/;

/** Lowercased extension after the last dot of the final path segment, or "" when absent. */
export function fileExtension(filename: string): string {
  const base = filename.split("/").pop() ?? filename;
  const dotIdx = base.lastIndexOf(".");

  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";

  return base.slice(dotIdx + 1).toLowerCase();
}

export function resolveUploadContentType(filename: string): string {
  return SAFE_UPLOAD_CONTENT_TYPES.get(fileExtension(filename)) ?? FALLBACK_UPLOAD_CONTENT_TYPE;
}

/**
 * Normalizes an allowed-extension list (`".PDF"`, `"png"`) into unique lowercase
 * extensions without dots. Returns `null` for "any type" and `undefined` if an entry is invalid.
 */
export function normalizeAllowedExtensions(
  raw: readonly string[] | null | undefined,
): string[] | null | undefined {
  if (raw === null || raw === undefined) return null;

  const out = new Set<string>();

  for (const entry of raw) {
    const ext = entry.trim().replace(/^\.+/, "").toLowerCase();

    if (!EXTENSION_PATTERN.test(ext)) return undefined;

    out.add(ext);
  }

  return out.size > 0 ? [...out] : null;
}

export function parseAllowedExtensions(stored: string | null): string[] | null {
  if (!stored) return null;

  try {
    const parsed: string[] = JSON.parse(stored);

    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/** Appends ` (n)` before the extension: `photos/a.png` -> `photos/a (2).png`. */
export function numberedKeyVariant(key: string, n: number): string {
  const slashIdx = key.lastIndexOf("/");
  const dir = key.slice(0, slashIdx + 1);
  const file = key.slice(slashIdx + 1);
  const dotIdx = file.lastIndexOf(".");
  const stem = dotIdx <= 0 ? file : file.slice(0, dotIdx);
  const ext = dotIdx <= 0 ? "" : file.slice(dotIdx);

  return `${dir}${stem} (${n})${ext}`;
}
