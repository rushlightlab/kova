export const ACCOUNT_ROLES = ["admin", "member"] as const;

export type AccountRole = (typeof ACCOUNT_ROLES)[number];

export const SCOPE_PERMISSIONS = [
  "objects:read",
  "objects:upload",
  "objects:edit",
  "objects:delete",
  "shares:manage",
  "buckets:create",
  "buckets:manage",
  "activity:read",
] as const;

export type ScopePermission = (typeof SCOPE_PERMISSIONS)[number];

export const PERMISSION_PRESETS = {
  viewer: ["objects:read"],
  editor: ["objects:read", "objects:upload", "objects:edit", "shares:manage", "activity:read"],
  manager: [
    "objects:read",
    "objects:upload",
    "objects:edit",
    "objects:delete",
    "shares:manage",
    "buckets:create",
    "activity:read",
  ],
} as const satisfies Record<string, readonly ScopePermission[]>;

export type PermissionPresetName = keyof typeof PERMISSION_PRESETS | "custom";

const PRESET_NAMES = ["viewer", "editor", "manager"] as const;

export function detectPermissionPreset(
  permissions: readonly ScopePermission[],
): PermissionPresetName {
  const unique = new Set(permissions);

  for (const presetName of PRESET_NAMES) {
    const presetPerms = PERMISSION_PRESETS[presetName];

    if (unique.size === presetPerms.length && presetPerms.every((p) => unique.has(p))) {
      return presetName;
    }
  }

  return "custom";
}

export interface ScopeRule {
  connectionId: string;
  bucket: string | null;
  prefix: string | null;
  permissions: readonly ScopePermission[];
}

/**
 * Normalizes a folder scope prefix to either `null` (connection/bucket-wide)
 * or a canonical slash-terminated prefix with no leading slashes.
 */
export function normalizeScopePrefix(prefix: string | null | undefined): string | null {
  if (prefix === null || prefix === undefined) return null;
  const trimmed = prefix.trim().replace(/^\/+/, "");

  if (!trimmed) return null;

  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/**
 * Validates that an S3 object key or folder prefix contains no traversal
 * segments (`.` or `..`), backslashes, NUL/control characters, leading slashes,
 * or Windows drive-letter prefixes.
 */
export function isSafeObjectKey(key: string): boolean {
  if (!key || key.length > 1024) return false;

  if (key.includes("\\") || key.startsWith("/")) return false;

  // Check ASCII control characters (0x00-0x1f, 0x7f)
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);

    if (code <= 0x1f || code === 0x7f) return false;
  }

  const segments = key.split("/");

  if (/^[A-Za-z]:/.test(segments[0] ?? "")) return false;

  // Allow single trailing empty segment for directory markers like "folder/"
  const checkSegments = key.endsWith("/") ? segments.slice(0, -1) : segments;

  if (checkSegments.length === 0) return false;

  for (const seg of checkSegments) {
    if (seg === "" || seg === "." || seg === "..") {
      return false;
    }
  }

  return true;
}

/**
 * Strips ASCII control characters from a string without using control-char regexes.
 */
export function stripControlChars(input: string, replaceWith = ""): string {
  let out = "";

  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? replaceWith : input[i]!;
  }

  return out;
}

/**
 * Produces a safe `Content-Disposition` filename value without quotes, slashes, or control bytes.
 */
export function sanitizeDispositionFilename(raw: string): string {
  const noCtl = stripControlChars(raw, "_");

  return noCtl.replace(/["\\/]/g, "_").trim() || "download";
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Builds a `Content-Disposition` header value that is always valid ASCII via an
 * RFC 5987 `filename*` fallback for Unicode names. Safe for HTTP headers and
 * presigned `ResponseContentDisposition` parameters.
 */
export function buildContentDisposition(
  disposition: "inline" | "attachment",
  rawFilename: string,
): string {
  const sanitized = sanitizeDispositionFilename(rawFilename);
  let ascii = "";

  for (let i = 0; i < sanitized.length; i++) {
    const ch = sanitized[i]!;
    const code = ch.charCodeAt(0);

    ascii += code >= 0x20 && code <= 0x7e ? ch : "_";
  }

  ascii = ascii.trim();

  if (!/[A-Za-z0-9]/.test(ascii)) ascii = "download";

  if (ascii === sanitized) {
    return `${disposition}; filename="${ascii}"`;
  }

  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(sanitized)}`;
}

/**
 * Checks whether a single scope rule grants `required` permission for
 * `(connectionId, bucket, keyOrPrefix)`.
 */
export function ruleMatchesScope(
  rule: ScopeRule,
  target: {
    connectionId: string;
    bucket?: string | null;
    key?: string | null;
    permission: ScopePermission;
  },
): boolean {
  if (rule.connectionId !== target.connectionId) return false;

  if (!rule.permissions.includes(target.permission)) return false;

  if (rule.bucket !== null) {
    if (!target.bucket || rule.bucket !== target.bucket) return false;
  }

  const candidate = target.key ?? "";

  if (candidate !== "" && !isSafeObjectKey(candidate)) {
    return false;
  }

  if (rule.prefix !== null && rule.prefix !== "") {
    const normalizedRulePrefix = rule.prefix.endsWith("/") ? rule.prefix : `${rule.prefix}/`;

    if (candidate !== normalizedRulePrefix && !candidate.startsWith(normalizedRulePrefix)) {
      return false;
    }
  }

  return true;
}
