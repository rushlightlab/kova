import { createHash } from "node:crypto";

export const MAX_ICON_BYTES = 64 * 1024; // 64 KB hard server cap

export type AllowedIconMime = "image/webp" | "image/png";

export interface ValidatedIcon {
  mimeType: AllowedIconMime;
  bytes: Buffer;
  hash: string; // 8-char SHA-256 for immutable cache busting
}

/**
 * Validates an uploaded connection avatar strictly by size (<= 64 KB) and
 * magic bytes (WebP or PNG only — blocks SVG/HTML/arbitrary payloads).
 */
export function validateConnectionIcon(raw: Uint8Array | Buffer): ValidatedIcon {
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);

  if (bytes.length === 0) {
    throw new Error("Icon file is empty");
  }

  if (bytes.length > MAX_ICON_BYTES) {
    throw new Error(`Icon exceeds maximum size of ${MAX_ICON_BYTES / 1024} KB`);
  }

  let mimeType: AllowedIconMime | null = null;

  // PNG magic: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    mimeType = "image/png";
  }

  // WebP magic: "RIFF" .... "WEBP"
  if (
    !mimeType &&
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    mimeType = "image/webp";
  }

  if (!mimeType) {
    throw new Error(
      "Only WebP and PNG images are allowed for connection icons (SVG is not permitted)",
    );
  }

  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 8);

  return { mimeType, bytes, hash };
}
