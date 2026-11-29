import { formatBytes } from "@/lib/uploader";

export interface ShareUploadLimits {
  maxFileSize: number | null;
  allowedExtensions: string[] | null;
}

const EXTENSION_PATTERN = /^[a-z0-9]{1,16}$/;

/**
 * Parses a comma/space separated type list (`.pdf, PNG jpg`) into unique lowercase
 * extensions. Empty input means "any type" (`null`); `"INVALID"` flags a bad entry.
 */
export function parseAllowedTypes(input: string): string[] | null | "INVALID" {
  const parts = input
    .split(/[\s,]+/)
    .map((p) => p.trim().replace(/^\.+/, "").toLowerCase())
    .filter(Boolean);

  if (parts.length === 0) return null;

  if (parts.some((p) => !EXTENSION_PATTERN.test(p))) return "INVALID";

  return [...new Set(parts)];
}

export function formatAllowedTypes(list: readonly string[] | null | undefined): string {
  return (list ?? []).map((ext) => `.${ext}`).join(", ");
}

/** Short human summary, e.g. "Up to 250 MB each · PDF, JPG". Empty when unrestricted. */
export function describeUploadLimits(limits: ShareUploadLimits | null | undefined): string {
  if (!limits) return "";

  const parts: string[] = [];

  if (limits.maxFileSize) parts.push(`Up to ${formatBytes(limits.maxFileSize)} each`);

  if (limits.allowedExtensions?.length) {
    parts.push(limits.allowedExtensions.map((ext) => ext.toUpperCase()).join(", "));
  }

  return parts.join(" · ");
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");

  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
}

/** Client-side pre-check mirroring the server rules; returns an error message or null. */
export function checkFileAgainstLimits(
  file: { name: string; size: number },
  limits: ShareUploadLimits | null | undefined,
): string | null {
  if (!limits) return null;

  if (
    limits.allowedExtensions?.length &&
    !limits.allowedExtensions.includes(extensionOf(file.name))
  ) {
    return `Not an allowed type (${formatAllowedTypes(limits.allowedExtensions)})`;
  }

  if (limits.maxFileSize && file.size > limits.maxFileSize) {
    return `Larger than the ${formatBytes(limits.maxFileSize)} limit`;
  }

  return null;
}
