import { and, count, eq, sql } from "drizzle-orm";
import type { KovaDb } from "../db/client";
import { user } from "../db/schema";

export class LastAdminConflictError extends Error {
  readonly status = 409;
  readonly code = "LAST_ADMIN_PROTECTED";

  constructor(message = "Cannot demote or delete the last remaining Admin account.") {
    super(message);
    this.name = "LastAdminConflictError";
  }
}

/**
 * Counts how many active (not disabled) Admin accounts exist in the database.
 */
export async function countAdmins(db: KovaDb): Promise<number> {
  const rows = await db
    .select({ total: count() })
    .from(user)
    .where(and(eq(user.role, "admin"), eq(user.disabled, false)));

  return rows[0]?.total ?? 0;
}

/**
 * Throws `LastAdminConflictError` (409 Conflict) if `targetUserId` is currently
 * an Admin and is the only Admin in the instance.
 */
export async function assertNotLastAdmin(db: KovaDb, targetUserId: string): Promise<void> {
  const [target] = await db
    .select({ id: user.id, role: user.role, disabled: user.disabled })
    .from(user)
    .where(eq(user.id, targetUserId))
    .limit(1);

  // Disabled admins don't count toward the active-admin total, so removing one never strands the instance.
  if (!target || target.role !== "admin" || target.disabled) {
    return;
  }

  const adminTotal = await countAdmins(db);

  if (adminTotal <= 1) {
    throw new LastAdminConflictError();
  }
}

/**
 * SQL predicate that is true only while more than one active Admin exists. Used inside the same
 * UPDATE/DELETE statement that demotes or removes an Admin, so concurrent requests cannot
 * both pass a separate check-then-act count and leave the instance with zero Admins.
 */
export function moreThanOneAdminSql() {
  return sql`(SELECT count(*) FROM ${user} WHERE ${user.role} = 'admin' AND ${user.disabled} = 0) > 1`;
}
