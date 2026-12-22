import { and, eq } from "drizzle-orm";
import {
  isSafeObjectKey,
  ruleMatchesScope,
  stripControlChars,
  type ScopePermission,
  type ScopeRule,
} from "@kova/shared";
import type { KovaDb } from "../db/client";
import { connectionPermissions } from "../db/schema";
import type { AuthUser } from "./middleware";

export interface ScopeTarget {
  connectionId: string;
  bucket?: string | null;
  key?: string | null;
  permission: ScopePermission;
}

/**
 * A user's scope rules loaded once per request and matched in memory, so bulk
 * operations (delete, ZIP, search) cost one query instead of one per key.
 */
export interface ScopeEvaluator {
  /** `null` for Admins (unrestricted); otherwise the user's parsed scope rules. */
  readonly rules: readonly ScopeRule[] | null;
  can: (target: ScopeTarget) => boolean;
}

const ADMIN_EVALUATOR: ScopeEvaluator = { rules: null, can: () => true };

export async function loadScopeEvaluator(
  db: KovaDb,
  user: Pick<AuthUser, "id" | "role">,
  connectionId?: string,
): Promise<ScopeEvaluator> {
  if (user.role === "admin") return ADMIN_EVALUATOR;

  const rows = await db
    .select()
    .from(connectionPermissions)
    .where(
      connectionId
        ? and(
            eq(connectionPermissions.userId, user.id),
            eq(connectionPermissions.connectionId, connectionId),
          )
        : eq(connectionPermissions.userId, user.id),
    );

  const rules: ScopeRule[] = rows.map((row) => {
    // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
    const permissions = JSON.parse(row.permissions) as ScopePermission[];

    return {
      connectionId: row.connectionId,
      bucket: row.bucket,
      prefix: row.prefix,
      permissions,
    };
  });

  return {
    rules,
    can: (target) => rules.some((rule) => ruleMatchesScope(rule, target)),
  };
}

export async function hasScopePermission(
  db: KovaDb,
  user: Pick<AuthUser, "id" | "role">,
  target: ScopeTarget,
): Promise<boolean> {
  const evaluator = await loadScopeEvaluator(db, user, target.connectionId);

  return evaluator.can(target);
}

/**
 * Read check for one object key. Safe keys go through the normal scope match;
 * unusual S3 keys (double slashes, `..` segments, backslashes) are allowed when
 * an authorized parent folder prefix contains them. Control bytes are rejected.
 */
export function scopeAllowsObjectRead(
  scope: ScopeEvaluator,
  request: { connectionId: string; bucket: string },
  key: string,
): boolean {
  if (stripControlChars(key) !== key) return false;

  if (scope.can({ ...request, key, permission: "objects:read" })) return true;

  if (isSafeObjectKey(key)) return false;

  for (let idx = key.lastIndexOf("/"); idx > 0; idx = key.lastIndexOf("/", idx - 1)) {
    const parent = key.slice(0, idx + 1);

    if (
      isSafeObjectKey(parent) &&
      parent.endsWith("/") &&
      scope.can({ ...request, key: parent, permission: "objects:read" })
    ) {
      return true;
    }
  }

  return false;
}
