import { z } from "zod";
import { isSafeObjectKey } from "@kova/shared";
import { recordActivity } from "../audit/writer";
import type { StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import { folderSharesUnder, retargetFolderShares } from "../shares/retarget";
import type { S3ClientPool } from "../storage/client-pool";
import {
  createMoveTally,
  jobActorFields,
  listObjectPages,
  loadActorScope,
  loadJobConnection,
  moveObjectBatch,
  scanPrefix,
  type MovePair,
} from "./object-job-support";
import type { JobHandler, JobJsonObject } from "./runner";

export const PREFIX_MOVE_JOB_TYPE = "prefix-move";

const folderPrefix = z
  .string()
  .min(1)
  .refine(
    (p) => p.endsWith("/") && isSafeObjectKey(p),
    "Folder prefixes end with / and must be valid keys",
  );

export const prefixMoveParamsSchema = z
  .object({
    connectionId: z.string().min(1),
    sourceBucket: z.string().min(1),
    destBucket: z.string().min(1),
    moves: z
      .array(z.object({ from: folderPrefix, to: folderPrefix }))
      .min(1)
      .max(100),
    onConflict: z.enum(["skip", "overwrite"]).default("skip"),
    estimatedTotal: z.number().int().min(0).nullable().default(null),
  })
  .superRefine((params, ctx) => {
    const message = invalidMoveReason(params);

    if (message) ctx.addIssue({ code: "custom", message });
  });

export type PrefixMoveJobParams = z.infer<typeof prefixMoveParamsSchema>;

/** Why a folder move can't run (same place, or into its own subfolder), or null. */
export function invalidMoveReason(params: {
  sourceBucket: string;
  destBucket: string;
  moves: ReadonlyArray<{ from: string; to: string }>;
}): string | null {
  if (params.sourceBucket !== params.destBucket) return null;

  for (const move of params.moves) {
    if (move.to === move.from) return `${move.from} is already in that location`;

    for (const other of params.moves) {
      if (move.to.startsWith(other.from)) {
        return `Can't move ${other.from} into itself`;
      }
    }
  }

  return null;
}

export function prefixMoveLockKey(params: PrefixMoveJobParams): string {
  const froms = params.moves
    .map((m) => m.from)
    .sort()
    .join("|");

  return `objects:${params.connectionId}:${params.sourceBucket}:move:${froms}`;
}

/**
 * Recursive folder move/rename (also across buckets of one connection): each
 * listed page is copied, verified and then deleted in one `DeleteObjects`
 * batch. Metadata and Content-Type travel with `CopyObject`. File share links
 * follow their files; folder share links follow the folder once every file in it
 * moved into a previously empty destination (so a link never starts exposing
 * files that were already there).
 */
export function createPrefixMoveJobHandler(deps: {
  db: KovaDb;
  clientPool: S3ClientPool;
  cache: StorageCache;
}): JobHandler<PrefixMoveJobParams> {
  const { db, clientPool, cache } = deps;

  return {
    type: PREFIX_MOVE_JOB_TYPE,
    paramsSchema: prefixMoveParamsSchema,
    lockKey: prefixMoveLockKey,
    run: async ({ jobId, params, actor, signal, reportProgress }) => {
      const { connectionId, sourceBucket, destBucket } = params;
      const conn = await loadJobConnection(db, connectionId);
      const scope = await loadActorScope(db, actor, connectionId);
      const client = clientPool.getClient(conn);
      const tally = createMoveTally();
      let outcome: "completed" | "cancelled" | "failed" = "completed";

      const detail = (): JobJsonObject => ({
        moved: tally.moved,
        skipped: tally.skipped,
        bytes: tally.bytes,
        ...tally.failures.toJson(),
      });

      const progress = () => {
        const processed = tally.moved + tally.skipped + tally.failures.count;

        const total =
          params.estimatedTotal === null ? null : Math.max(params.estimatedTotal, processed);

        reportProgress(processed, total, detail());
      };

      const ctx = {
        db,
        client,
        scope,
        connectionId,
        sourceBucket,
        destBucket,
        onConflict: params.onConflict,
        signal,
      };

      progress();

      try {
        for (const move of params.moves) {
          const shareTarget = { connectionId, sourceBucket, destBucket };
          const failedBefore = tally.failures.count;

          const followShares =
            (await folderSharesUnder(db, shareTarget, move.from)).length > 0 &&
            (await scanPrefix(client, destBucket, move.to, { maxObjects: 1, signal })).objects ===
              0;

          for await (const page of listObjectPages(client, sourceBucket, move.from, signal)) {
            signal.throwIfAborted();

            const pairs: MovePair[] = page.map((obj) => ({
              sourceKey: obj.key,
              destKey: move.to + obj.key.slice(move.from.length),
              size: obj.size,
            }));

            await moveObjectBatch(ctx, pairs, tally);

            cache.invalidateBucketObjects(connectionId, sourceBucket);
            cache.invalidateBucketObjects(connectionId, destBucket);
            progress();
          }

          if (followShares && !signal.aborted && tally.failures.count === failedBefore) {
            tally.updatedShares += await retargetFolderShares(db, shareTarget, move);
          }
        }

        signal.throwIfAborted();
      } catch (err) {
        outcome = signal.aborted ? "cancelled" : "failed";

        throw err;
      } finally {
        cache.invalidateBucketObjects(connectionId, sourceBucket);
        cache.invalidateBucketObjects(connectionId, destBucket);

        await recordActivity(db, {
          category: "object",
          action: "object.move",
          status:
            outcome === "failed" || (tally.failures.count > 0 && tally.moved === 0)
              ? "failed"
              : "ok",
          ...jobActorFields(actor),
          connectionId,
          connectionName: conn.name,
          bucket: sourceBucket,
          key: params.moves[0]?.from ?? null,
          metadata: {
            job_id: jobId,
            mode: "folder-job",
            outcome,
            dest_bucket: destBucket,
            moves: params.moves.map((m) => `${m.from} -> ${m.to}`),
            moved_count: tally.moved,
            skipped_count: tally.skipped,
            failed_count: tally.failures.count,
            updated_shares: tally.updatedShares,
            failed_keys: tally.failures.items.slice(0, 20).map((f) => f.key),
          },
        });
      }

      return detail();
    },
  };
}
