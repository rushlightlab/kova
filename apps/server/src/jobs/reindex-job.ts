import { eq } from "drizzle-orm";
import { z } from "zod";
import { recordActivity } from "../audit/writer";
import type { StorageCache } from "../cache/storage-cache";
import type { DatabaseHandle } from "../db/client";
import { connections } from "../db/schema";
import { getBucketIndexStatus, reindexBucketObjects } from "../search/indexer";
import type { S3ClientPool } from "../storage/client-pool";
import type { JobHandler } from "./runner";

export const REINDEX_JOB_TYPE = "bucket.reindex";

const reindexParamsSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  connectionName: z.string().optional(),
});

export type ReindexJobParams = z.infer<typeof reindexParamsSchema>;

export function reindexLockKey(connectionId: string, bucket: string): string {
  return `reindex:${connectionId}:${bucket}`;
}

/**
 * Background FTS5 reindex of one bucket. Progress total is the previous
 * index size, which is an estimate until the listing finishes.
 */
export function createReindexJobHandler(deps: {
  dbHandle: DatabaseHandle;
  clientPool: S3ClientPool;
  cache: StorageCache;
}): JobHandler<ReindexJobParams> {
  const { dbHandle, clientPool, cache } = deps;
  const db = dbHandle.db;

  return {
    type: REINDEX_JOB_TYPE,
    paramsSchema: reindexParamsSchema,
    lockKey: (params) => reindexLockKey(params.connectionId, params.bucket),
    run: async ({ params, actor, signal, reportProgress }) => {
      const [conn] = await db
        .select()
        .from(connections)
        .where(eq(connections.id, params.connectionId))
        .limit(1);

      if (!conn) throw new Error("Connection no longer exists");

      const previous = await getBucketIndexStatus(db, params.connectionId, params.bucket);
      const estimate = previous.indexedCount > 0 ? previous.indexedCount : null;
      reportProgress(0, estimate);

      const result = await reindexBucketObjects(
        db,
        clientPool.getClient(conn),
        params.connectionId,
        params.bucket,
        {
          dbHandle,
          signal,
          onProgress: (indexed) =>
            reportProgress(indexed, estimate !== null ? Math.max(estimate, indexed) : null),
        },
      );

      reportProgress(result.indexedCount, result.indexedCount);
      cache.invalidateBucketObjects(params.connectionId, params.bucket);

      await recordActivity(db, {
        category: "connection",
        action: "bucket.reindex",
        actorType: actor ? "user" : "system",
        actorId: actor?.id ?? null,
        actorName: actor?.name ?? "Kova",
        actorEmail: actor?.email ?? null,
        connectionId: params.connectionId,
        connectionName: conn.name,
        bucket: params.bucket,
        ipAddress: actor?.ipAddress ?? null,
        metadata: {
          indexed_count: result.indexedCount,
          removed_count: result.removedCount,
          duration_ms: result.durationMs,
        },
      });

      return {
        indexedCount: result.indexedCount,
        removedCount: result.removedCount,
        durationMs: result.durationMs,
      };
    },
  };
}
