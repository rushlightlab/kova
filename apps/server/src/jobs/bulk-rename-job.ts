import { z } from "zod";
import { MAX_BULK_RENAME_ITEMS, validateRenamePairs } from "@kova/shared";
import { recordActivity } from "../audit/writer";
import type { StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import type { S3ClientPool } from "../storage/client-pool";
import {
  createMoveTally,
  DELETE_BATCH_SIZE,
  forEachWithConcurrency,
  headOrNull,
  jobActorFields,
  loadActorScope,
  loadJobConnection,
  moveObjectBatch,
  parentPrefixOf,
} from "./object-job-support";
import type { JobHandler, JobJsonObject } from "./runner";

export const BULK_RENAME_JOB_TYPE = "bulk-rename";

export const bulkRenameParamsSchema = z
  .object({
    connectionId: z.string().min(1),
    bucket: z.string().min(1),
    items: z
      .array(z.object({ sourceKey: z.string().min(1), destKey: z.string().min(1) }))
      .min(1)
      .max(MAX_BULK_RENAME_ITEMS),
    /**
     * Existing destination: `skip` leaves that file alone, `fail` stops the job
     * before anything is renamed, `overwrite` replaces it (needs objects:edit).
     */
    onConflict: z.enum(["skip", "fail", "overwrite"]).default("skip"),
  })
  .superRefine((params, ctx) => {
    const message = validateRenamePairs(params.items);

    if (message) ctx.addIssue({ code: "custom", message });
  });

export type BulkRenameJobParams = z.infer<typeof bulkRenameParamsSchema>;

/**
 * Bulk rename as copy → verify → delete per file, in 1,000-file batches. With
 * `onConflict: "fail"` every destination is checked first and the job fails
 * without changing anything if one already exists.
 */
export function createBulkRenameJobHandler(deps: {
  db: KovaDb;
  clientPool: S3ClientPool;
  cache: StorageCache;
}): JobHandler<BulkRenameJobParams> {
  const { db, clientPool, cache } = deps;

  return {
    type: BULK_RENAME_JOB_TYPE,
    paramsSchema: bulkRenameParamsSchema,
    lockKey: (params) => `objects:${params.connectionId}:${params.bucket}:rename`,
    run: async ({ jobId, params, actor, signal, reportProgress }) => {
      const { connectionId, bucket, items } = params;
      const conn = await loadJobConnection(db, connectionId);
      const scope = await loadActorScope(db, actor, connectionId);
      const client = clientPool.getClient(conn);
      const tally = createMoveTally();
      let outcome: "completed" | "cancelled" | "failed" = "completed";

      const detail = (): JobJsonObject => ({
        renamed: tally.moved,
        skipped: tally.skipped,
        ...tally.failures.toJson(),
      });

      const progress = () => {
        reportProgress(tally.moved + tally.skipped + tally.failures.count, items.length, detail());
      };

      progress();

      try {
        if (params.onConflict === "fail") {
          const existing: string[] = [];

          await forEachWithConcurrency(items, 8, signal, async (item) => {
            if (await headOrNull(client, bucket, item.destKey, signal)) existing.push(item.destKey);
          });

          signal.throwIfAborted();

          if (existing.length > 0) {
            const sample = existing.slice(0, 3).join(", ");

            throw new Error(
              `${existing.length} file name${existing.length === 1 ? "" : "s"} already exist${existing.length === 1 ? "s" : ""} (${sample}); nothing was renamed`,
            );
          }
        }

        const ctx = {
          db,
          client,
          scope,
          connectionId,
          sourceBucket: bucket,
          destBucket: bucket,
          onConflict: params.onConflict,
          signal,
        };

        for (let i = 0; i < items.length; i += DELETE_BATCH_SIZE) {
          signal.throwIfAborted();

          const batch = items
            .slice(i, i + DELETE_BATCH_SIZE)
            .map((item) => ({ ...item, size: null }));

          await moveObjectBatch(ctx, batch, tally);
          cache.invalidateBucketObjects(connectionId, bucket);
          progress();
        }
      } catch (err) {
        outcome = signal.aborted ? "cancelled" : "failed";

        throw err;
      } finally {
        cache.invalidateBucketObjects(connectionId, bucket);

        const folders = new Set(items.map((item) => parentPrefixOf(item.sourceKey)));

        await recordActivity(db, {
          category: "object",
          action: "object.rename",
          status:
            outcome === "failed" || (tally.failures.count > 0 && tally.moved === 0)
              ? "failed"
              : "ok",
          ...jobActorFields(actor),
          connectionId,
          connectionName: conn.name,
          bucket,
          key: items[0]?.sourceKey ?? null,
          metadata: {
            job_id: jobId,
            mode: "bulk-rename",
            outcome,
            on_conflict: params.onConflict,
            requested_count: items.length,
            renamed_count: tally.moved,
            skipped_count: tally.skipped,
            failed_count: tally.failures.count,
            folders_count: folders.size,
            updated_shares: tally.updatedShares,
            sample: items.slice(0, 5).map((item) => `${item.sourceKey} -> ${item.destKey}`),
            failed_keys: tally.failures.items.slice(0, 20).map((f) => f.key),
          },
        });
      }

      return detail();
    },
  };
}
