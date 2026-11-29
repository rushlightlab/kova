import { extOf } from "@/lib/browser-rows";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "avif", "gif", "svg", "ico", "bmp"]);

export interface PresignDuration {
  label: string;
  hint: string;
  seconds: number;
  adminOnly: boolean;
}

export const PRESIGN_DURATIONS: readonly PresignDuration[] = [
  { label: "15 minutes", hint: "quick share", seconds: 15 * 60, adminOnly: false },
  { label: "1 hour", hint: "default", seconds: 60 * 60, adminOnly: false },
  { label: "24 hours", hint: "longest for members", seconds: 24 * 60 * 60, adminOnly: false },
  { label: "7 days", hint: "admins only", seconds: 7 * 24 * 60 * 60, adminOnly: true },
];

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** Public CDN URL for a key under the connection's public base URL (path segments encoded). */
export function publicObjectUrl(publicBaseUrl: string, key: string): string {
  const base = publicBaseUrl.replace(/\/+$/, "");
  const path = key.split("/").map(encodeURIComponent).join("/");

  return `${base}/${path}`;
}

export interface PublicLinkFormats {
  plain: string;
  markdown: string;
  html: string;
}

/** Plain, Markdown and HTML forms of a public link; images embed, other files link. */
export function publicLinkFormats(publicBaseUrl: string, key: string): PublicLinkFormats {
  const url = publicObjectUrl(publicBaseUrl, key);
  const name = key.split("/").pop() || key;
  const isImage = IMAGE_EXTS.has(extOf(key));
  const mdLabel = name.replace(/[[\]]/g, "\\$&");

  return {
    plain: url,
    markdown: isImage ? `![${mdLabel}](${url})` : `[${mdLabel}](${url})`,
    html: isImage
      ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(name)}">`
      : `<a href="${escapeHtml(url)}">${escapeHtml(name)}</a>`,
  };
}

export function s3Uri(bucket: string, key: string): string {
  return `s3://${bucket}/${key}`;
}

/** "cdn.example.com" from a base URL, for the menu heading. */
export function publicHostLabel(publicBaseUrl: string): string {
  try {
    return new URL(publicBaseUrl).host;
  } catch {
    return publicBaseUrl;
  }
}
