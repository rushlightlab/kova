import { z } from "zod";

export const ACCOUNT_ROLES = ["admin", "member"] as const;

export type AccountRole = (typeof ACCOUNT_ROLES)[number];

export const accountRoleSchema = z.enum(ACCOUNT_ROLES);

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

export const scopePermissionSchema = z.enum(SCOPE_PERMISSIONS);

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

  if (rule.prefix !== null && rule.prefix !== "") {
    const normalizedRulePrefix = rule.prefix.endsWith("/") ? rule.prefix : `${rule.prefix}/`;
    const candidate = target.key ?? "";

    if (
      candidate !== rule.prefix &&
      candidate !== normalizedRulePrefix &&
      !candidate.startsWith(normalizedRulePrefix)
    ) {
      return false;
    }
  }

  return true;
}
