import { and, eq } from "drizzle-orm";
import { ruleMatchesScope, type ScopePermission } from "@kova/shared";
import type { KovaDb } from "../db/client";
import { connectionPermissions } from "../db/schema";
import type { AuthUser } from "./middleware";

export async function hasScopePermission(
  db: KovaDb,
  user: Pick<AuthUser, "id" | "role">,
  target: {
    connectionId: string;
    bucket?: string | null;
    key?: string | null;
    permission: ScopePermission;
  },
): Promise<boolean> {
  if (user.role === "admin") return true;

  const rules = await db
    .select()
    .from(connectionPermissions)
    .where(
      and(
        eq(connectionPermissions.userId, user.id),
        eq(connectionPermissions.connectionId, target.connectionId),
      ),
    );

  return rules.some((row) => {
    // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
    const permissions = JSON.parse(row.permissions) as ScopePermission[];

    return ruleMatchesScope(
      {
        connectionId: row.connectionId,
        bucket: row.bucket,
        prefix: row.prefix,
        permissions,
      },
      target,
    );
  });
}
