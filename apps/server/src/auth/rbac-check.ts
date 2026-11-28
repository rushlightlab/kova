import { and, eq } from "drizzle-orm";
import { ruleMatchesScope, type ScopePermission, type ScopeRule } from "@kova/shared";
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
