import { and, count, eq, inArray, max, sql } from "drizzle-orm";
import { ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import type { DatabaseHandle, KovaDb } from "../db/client";
import { objectIndex } from "../db/schema";

export async function upsertObjectIndexEntry(
  db: KovaDb,
  entry: {
    connectionId: string;
    bucket: string;
    key: string;
    size: number;
    etag?: string | null;
    lastModified?: number;
  },
): Promise<void> {
  const now = Date.now();
  await db
    .insert(objectIndex)
    .values({
      connectionId: entry.connectionId,
      bucket: entry.bucket,
      key: entry.key,
      size: entry.size,
      etag: entry.etag ?? null,
      lastModified: entry.lastModified ?? now,
      indexedAt: now,
    })
    .onConflictDoUpdate({
      target: [objectIndex.connectionId, objectIndex.bucket, objectIndex.key],
      set: {
        size: entry.size,
        etag: entry.etag ?? null,
        lastModified: entry.lastModified ?? now,
        indexedAt: now,
      },
    });
}

export async function deleteObjectIndexEntries(
  db: KovaDb,
  connectionId: string,
  bucket: string,
  keys: string[],
): Promise<void> {
  if (keys.length === 0) return;

  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    await db
      .delete(objectIndex)
      .where(
        and(
          eq(objectIndex.connectionId, connectionId),
          eq(objectIndex.bucket, bucket),
          inArray(objectIndex.key, chunk),
        ),
      );
  }
}

export interface SearchHit {
  connectionId: string;
  bucket: string;
  key: string;
  size: number;
  etag: string | null;
  lastModified: number;
}

export interface SearchScope {
  connectionId: string;
  bucket: string | null;
  prefix: string | null;
}

/**
 * SQL `AND (...)` restricting hits to the given connection/bucket/prefix scopes, so the
 * LIMIT applies to visible rows only. Prefix length is in code points to match SQLite substr().
 */
function buildScopeFilter(scopes: readonly SearchScope[]) {
  const clauses = scopes.map((scope) => {
    const parts = [sql`oi.connection_id = ${scope.connectionId}`];

    if (scope.bucket) parts.push(sql`oi.bucket = ${scope.bucket}`);

    if (scope.prefix) {
      const prefix = scope.prefix.endsWith("/") ? scope.prefix : `${scope.prefix}/`;
      parts.push(sql`substr(oi.key, 1, ${[...prefix].length}) = ${prefix}`);
    }

    return sql`(${sql.join(parts, sql` AND `)})`;
  });

  return sql`AND (${sql.join(clauses, sql` OR `)})`;
}

/**
 * Fast SQLite FTS5 trigram substring search (falls back to LIKE for queries < 3 chars).
 * `scopes` (when given) limits results to those scopes in SQL; an empty list matches nothing.
 */
export async function searchIndexedObjects(
  db: KovaDb,
  options: {
    query: string;
    connectionIds?: string[];
    bucket?: string;
    limit?: number;
    scopes?: readonly SearchScope[];
  },
): Promise<SearchHit[]> {
  const q = options.query.trim();

  if (!q || options.scopes?.length === 0) return [];

  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);

  const connFilter =
    options.connectionIds && options.connectionIds.length > 0
      ? sql`AND oi.connection_id IN (${sql.join(
          options.connectionIds.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql``;

  const bucketFilter = options.bucket ? sql`AND oi.bucket = ${options.bucket}` : sql``;
  const scopeFilter = options.scopes ? buildScopeFilter(options.scopes) : sql``;

  if (q.length >= 3) {
    // Escape double quotes for FTS5 phrase literal
    const escaped = `"${q.replace(/"/g, '""')}"`;

    const rows = await db.all<{
      connection_id: string;
      bucket: string;
      key: string;
      size: number;
      etag: string | null;
      last_modified: number;
    }>(
      sql`SELECT oi.connection_id, oi.bucket, oi.key, oi.size, oi.etag, oi.last_modified
          FROM object_index_fts fts
          JOIN object_index oi ON oi.id = fts.rowid
          WHERE object_index_fts MATCH ${escaped}
          ${connFilter}
          ${bucketFilter}
          ${scopeFilter}
          LIMIT ${limit}`,
    );

    return rows.map((r) => ({
      connectionId: r.connection_id,
      bucket: r.bucket,
      key: r.key,
      size: r.size,
      etag: r.etag,
      lastModified: r.last_modified,
    }));
  }

  // Short 1-2 char fallback
  const likePattern = `%${q}%`;

  const rows = await db.all<{
    connection_id: string;
    bucket: string;
    key: string;
    size: number;
    etag: string | null;
    last_modified: number;
  }>(
    sql`SELECT oi.connection_id, oi.bucket, oi.key, oi.size, oi.etag, oi.last_modified
        FROM object_index oi
        WHERE oi.key LIKE ${likePattern}
        ${connFilter}
        ${bucketFilter}
        ${scopeFilter}
        LIMIT ${limit}`,
  );

  return rows.map((r) => ({
    connectionId: r.connection_id,
    bucket: r.bucket,
    key: r.key,
    size: r.size,
    etag: r.etag,
    lastModified: r.last_modified,
  }));
}

export async function getBucketIndexStatus(
  db: KovaDb,
  connectionId: string,
  bucket: string,
): Promise<{ indexedCount: number; lastIndexedAt: number | null }> {
  const [row] = await db
    .select({
      total: count(),
      lastIndexedAt: max(objectIndex.indexedAt),
    })
    .from(objectIndex)
    .where(and(eq(objectIndex.connectionId, connectionId), eq(objectIndex.bucket, bucket)));

  return {
    indexedCount: row?.total ?? 0,
    lastIndexedAt: row?.lastIndexedAt ?? null,
  };
}

/**
 * Full bucket FTS5 reindex: paginates ListObjectsV2, replaces the bucket's
 * rows in `object_index` (triggers update `object_index_fts` automatically).
 */
export async function reindexBucketObjects(
  db: KovaDb,
  client: S3Client,
  connectionId: string,
  bucket: string,
  dbHandle?: DatabaseHandle,
): Promise<{ indexedCount: number; durationMs: number }> {
  const started = Date.now();

  const seenKeys: Array<{
    key: string;
    size: number;
    etag: string | null;
    lastModified: number;
  }> = [];

  let token: string | undefined;

  do {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        MaxKeys: 1000,
        ContinuationToken: token,
      }),
    );

    for (const obj of res.Contents ?? []) {
      if (!obj.Key) continue;
      seenKeys.push({
        key: obj.Key,
        size: obj.Size ?? 0,
        etag: obj.ETag ?? null,
        lastModified: obj.LastModified?.getTime() ?? started,
      });
    }

    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);

  const now = Date.now();

  const buildChunkRows = (start: number) =>
    seenKeys.slice(start, start + 250).map((item) => ({
      connectionId,
      bucket,
      key: item.key,
      size: item.size,
      etag: item.etag,
      lastModified: item.lastModified,
      indexedAt: now,
    }));

  // Clear stale rows for this bucket and batch-insert fresh snapshot atomically when possible
  if (dbHandle) {
    await dbHandle.runInTransaction({
      bunSqlite: (tx) => {
        tx.delete(objectIndex)
          .where(and(eq(objectIndex.connectionId, connectionId), eq(objectIndex.bucket, bucket)))
          .run();

        for (let i = 0; i < seenKeys.length; i += 250) {
          tx.insert(objectIndex).values(buildChunkRows(i)).run();
        }
      },
      libsql: async (tx) => {
        await tx
          .delete(objectIndex)
          .where(and(eq(objectIndex.connectionId, connectionId), eq(objectIndex.bucket, bucket)));

        for (let i = 0; i < seenKeys.length; i += 250) {
          await tx.insert(objectIndex).values(buildChunkRows(i));
        }
      },
    });
  } else {
    await db
      .delete(objectIndex)
      .where(and(eq(objectIndex.connectionId, connectionId), eq(objectIndex.bucket, bucket)));

    for (let i = 0; i < seenKeys.length; i += 250) {
      await db.insert(objectIndex).values(buildChunkRows(i));
    }
  }

  return {
    indexedCount: seenKeys.length,
    durationMs: Date.now() - started,
  };
}

export interface BucketIndexSummary {
  connectionId: string;
  connectionName: string;
  provider: string;
  bucket: string;
  indexedCount: number;
  totalSize: number;
  lastIndexedAt: number | null;
}

export async function listBucketIndexSummaries(db: KovaDb): Promise<BucketIndexSummary[]> {
  const rows = await db.all<{
    connection_id: string;
    connection_name: string | null;
    provider: string | null;
    bucket: string;
    indexed_count: number;
    total_size: number | null;
    last_indexed_at: number | null;
  }>(
    sql`SELECT
          oi.connection_id,
          c.name AS connection_name,
          c.provider AS provider,
          oi.bucket,
          COUNT(*) AS indexed_count,
          COALESCE(SUM(oi.size), 0) AS total_size,
          MAX(oi.indexed_at) AS last_indexed_at
        FROM object_index oi
        LEFT JOIN connections c ON c.id = oi.connection_id
        GROUP BY oi.connection_id, oi.bucket
        ORDER BY last_indexed_at DESC`,
  );

  return rows.map((r) => ({
    connectionId: r.connection_id,
    connectionName: r.connection_name ?? r.connection_id,
    provider: r.provider ?? "custom",
    bucket: r.bucket,
    indexedCount: Number(r.indexed_count ?? 0),
    totalSize: Number(r.total_size ?? 0),
    lastIndexedAt: r.last_indexed_at ? Number(r.last_indexed_at) : null,
  }));
}

export async function clearBucketIndex(
  db: KovaDb,
  connectionId: string,
  bucket: string,
): Promise<number> {
  const before = await getBucketIndexStatus(db, connectionId, bucket);
  await db
    .delete(objectIndex)
    .where(and(eq(objectIndex.connectionId, connectionId), eq(objectIndex.bucket, bucket)));

  return before.indexedCount;
}
