import { and, eq, inArray } from "drizzle-orm";
import type { KovaDb } from "../db/client";
import { shareLinks } from "../db/schema";

/** SQLite caps bound parameters per statement; key lists are matched in chunks. */
const KEY_CHUNK = 500;

export interface ShareMoveTarget {
  connectionId: string;
  sourceBucket: string;
  destBucket: string;
}

export interface MovedKey {
  from: string;
  to: string;
}

/**
 * Points file shares of moved objects at their new location so public links keep
 * working after a rename or move. Returns how many share links were updated.
 */
export async function retargetFileShares(
  db: KovaDb,
  target: ShareMoveTarget,
  moved: readonly MovedKey[],
): Promise<number> {
  const destByKey = new Map(moved.map((m) => [m.from, m.to]));
  const sourceKeys = [...destByKey.keys()];
  let updated = 0;

  for (let i = 0; i < sourceKeys.length; i += KEY_CHUNK) {
    const rows = await db
      .select({ id: shareLinks.id, prefix: shareLinks.prefix })
      .from(shareLinks)
      .where(
        and(
          eq(shareLinks.connectionId, target.connectionId),
          eq(shareLinks.bucket, target.sourceBucket),
          eq(shareLinks.targetKind, "object"),
          inArray(shareLinks.prefix, sourceKeys.slice(i, i + KEY_CHUNK)),
        ),
      );

    for (const row of rows) {
      await db
        .update(shareLinks)
        .set({ bucket: target.destBucket, prefix: destByKey.get(row.prefix)! })
        .where(eq(shareLinks.id, row.id));

      updated++;
    }
  }

  return updated;
}

/** Folder shares at or under `fromPrefix` (a non-empty prefix ending in `/`). */
export async function folderSharesUnder(
  db: KovaDb,
  target: Pick<ShareMoveTarget, "connectionId" | "sourceBucket">,
  fromPrefix: string,
): Promise<Array<{ id: string; prefix: string }>> {
  const rows = await db
    .select({ id: shareLinks.id, prefix: shareLinks.prefix })
    .from(shareLinks)
    .where(
      and(
        eq(shareLinks.connectionId, target.connectionId),
        eq(shareLinks.bucket, target.sourceBucket),
        eq(shareLinks.targetKind, "folder"),
      ),
    );

  return rows.filter((row) => fromPrefix !== "" && row.prefix.startsWith(fromPrefix));
}

/**
 * Re-roots folder shares at or under a moved folder: `from/sub/` becomes `to/sub/`
 * (and moves bucket for cross-bucket moves). Returns how many were updated.
 */
export async function retargetFolderShares(
  db: KovaDb,
  target: ShareMoveTarget,
  move: MovedKey,
): Promise<number> {
  const rows = await folderSharesUnder(db, target, move.from);

  for (const row of rows) {
    await db
      .update(shareLinks)
      .set({ bucket: target.destBucket, prefix: move.to + row.prefix.slice(move.from.length) })
      .where(eq(shareLinks.id, row.id));
  }

  return rows.length;
}
