import { and, count, eq, inArray, max, sql } from "drizzle-orm";
import { ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import type { KovaDb } from "../db/client";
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

/**
 * Fast SQLite FTS5 trigram substring search (falls back to LIKE for queries < 3 chars).
 */
export async function searchIndexedObjects(
  db: KovaDb,
  options: {
    query: string;
    connectionIds?: string[];
    bucket?: string;
    limit?: number;
  },
): Promise<SearchHit[]> {
  const q = options.query.trim();

  if (!q) return [];

  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);

  const connFilter =
    options.connectionIds && options.connectionIds.length > 0
      ? sql`AND oi.connection_id IN (${sql.join(
          options.connectionIds.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql``;

  const bucketFilter = options.bucket ? sql`AND oi.bucket = ${options.bucket}` : sql``;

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

  // Clear stale rows for this bucket, then batch-insert fresh snapshot
  await db
    .delete(objectIndex)
    .where(and(eq(objectIndex.connectionId, connectionId), eq(objectIndex.bucket, bucket)));

  const now = Date.now();

  for (let i = 0; i < seenKeys.length; i += 250) {
    const chunk = seenKeys.slice(i, i + 250);
    await db.insert(objectIndex).values(
      chunk.map((item) => ({
        connectionId,
        bucket,
        key: item.key,
        size: item.size,
        etag: item.etag,
        lastModified: item.lastModified,
        indexedAt: now,
      })),
    );
  }

  return {
    indexedCount: seenKeys.length,
    durationMs: Date.now() - started,
  };
}
