import { and, count, isNotNull, lte } from "drizzle-orm";
import { recordActivity } from "../audit/writer";
import type { KovaDb } from "../db/client";
import { shareLinks } from "../db/schema";

function expiredShareCondition(now: number) {
  return and(isNotNull(shareLinks.expiresAt), lte(shareLinks.expiresAt, now));
}

export async function countExpiredShares(db: KovaDb, now = Date.now()): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(shareLinks)
    .where(expiredShareCondition(now));

  return row?.total ?? 0;
}

/**
 * Deletes share links whose expiry has passed (they already return 410 to
 * visitors) and records one `share.purge_expired` row when anything was removed.
 */
export async function purgeExpiredShares(
  db: KovaDb,
  actor: { id: string; name: string; email: string } | null = null,
  now = Date.now(),
): Promise<number> {
  const removed = await db
    .delete(shareLinks)
    .where(expiredShareCondition(now))
    .returning({ id: shareLinks.id });

  if (removed.length > 0) {
    await recordActivity(db, {
      category: "system",
      action: "share.purge_expired",
      actorType: actor ? "user" : "system",
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? "Kova",
      actorEmail: actor?.email ?? null,
      metadata: { purged: removed.length, trigger: actor ? "manual" : "scheduled" },
    });
  }

  return removed.length;
}
