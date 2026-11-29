import { z } from "zod";
import { isSafeObjectKey } from "@kova/shared";
import { recordActivity } from "../audit/writer";
import type { StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import { deleteObjectIndexEntries } from "../search/indexer";
import type { S3ClientPool } from "../storage/client-pool";
import {
  DELETE_BATCH_SIZE,
  deleteKeyBatch,
  FailureLog,
  jobActorFields,
  listObjectPages,
  loadActorScope,
  loadJobConnection,
} from "./object-job-support";
import type { JobHandler, JobJsonObject } from "./runner";

export const PREFIX_DELETE_JOB_TYPE = "prefix-delete";

const safeKey = z.string().min(1).refine(isSafeObjectKey, "Invalid object key");

export const prefixDeleteParamsSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  prefixes: z
    .array(safeKey.refine((p) => p.endsWith("/"), "Folder prefixes end with /"))
    .min(1)
    .max(100),
  /** Loose files deleted alongside the folders (from the same selection). */
  keys: z.array(safeKey).max(DELETE_BATCH_SIZE).default([]),
  /** Object count from the confirmation preview, shown as the progress total. */
  estimatedTotal: z.number().int().min(0).nullable().default(null),
});

export type PrefixDeleteJobParams = z.infer<typeof prefixDeleteParamsSchema>;

export function prefixDeleteLockKey(params: PrefixDeleteJobParams): string {
  return `objects:${params.connectionId}:${params.bucket}:delete:${[...params.prefixes].sort().join("|")}`;
}

/**
 * Recursive folder delete: pages `ListObjectsV2` under each prefix and deletes
 * each page with one 1,000-key `DeleteObjects` call. Cancellation is checked
 * between batches; failures are counted and the first few kept in the result.
 */
export function createPrefixDeleteJobHandler(deps: {
  db: KovaDb;
  clientPool: S3ClientPool;
  cache: StorageCache;
}): JobHandler<PrefixDeleteJobParams> {
  const { db, clientPool, cache } = deps;

  return {
    type: PREFIX_DELETE_JOB_TYPE,
    paramsSchema: prefixDeleteParamsSchema,
    lockKey: prefixDeleteLockKey,
    run: async ({ jobId, params, actor, signal, reportProgress }) => {
      const { connectionId, bucket } = params;
      const conn = await loadJobConnection(db, connectionId);
      const scope = await loadActorScope(db, actor, connectionId);
      const client = clientPool.getClient(conn);
      const failures = new FailureLog();
      let deleted = 0;
      let batches = 0;
      let outcome: "completed" | "cancelled" | "failed" = "completed";

      const detail = (): JobJsonObject => ({ deleted, batches, ...failures.toJson() });

      const progress = () => {
        const processed = deleted + failures.count;

        const total =
          params.estimatedTotal === null ? null : Math.max(params.estimatedTotal, processed);

        reportProgress(processed, total, detail());
      };

      const deleteBatch = async (keys: string[]) => {
        const allowed: string[] = [];

        for (const key of keys) {
          if (scope.can({ connectionId, bucket, key, permission: "objects:delete" }))
            allowed.push(key);
          else failures.add(key, "Permission denied");
        }

        const res = await deleteKeyBatch(client, bucket, allowed);

        for (const failure of res.failures) failures.add(failure.key, failure.message);

        deleted += res.deleted.length;
        batches++;
        await deleteObjectIndexEntries(db, connectionId, bucket, res.deleted);
        cache.invalidateBucketObjects(connectionId, bucket);
        progress();
      };

      progress();

      try {
        if (params.keys.length > 0) await deleteBatch(params.keys);

        for (const prefix of params.prefixes) {
          for await (const page of listObjectPages(client, bucket, prefix, signal)) {
            signal.throwIfAborted();

            if (page.length > 0) await deleteBatch(page.map((obj) => obj.key));
          }
        }
      } catch (err) {
        outcome = signal.aborted ? "cancelled" : "failed";

        throw err;
      } finally {
        cache.invalidateBucketObjects(connectionId, bucket);

        await recordActivity(db, {
          category: "object",
          action: "object.delete",
          status: outcome === "failed" || (failures.count > 0 && deleted === 0) ? "failed" : "ok",
          ...jobActorFields(actor),
          connectionId,
          connectionName: conn.name,
          bucket,
          key: params.prefixes[0] ?? null,
          metadata: {
            job_id: jobId,
            mode: "folder-job",
            outcome,
            prefixes: params.prefixes,
            deleted_count: deleted,
            failed_count: failures.count,
            failed_keys: failures.items.slice(0, 20).map((f) => f.key),
          },
        });
      }

      return { ...detail(), prefixes: params.prefixes };
    },
  };
}
