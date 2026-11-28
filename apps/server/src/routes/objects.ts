import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { Zip, ZipPassThrough } from "fflate";
import { Hono } from "hono";
import { z } from "zod";
import { isSafeObjectKey, sanitizeDispositionFilename, stripControlChars } from "@kova/shared";
import { getAuditPolicy } from "../audit/policy";
import { recordActivity } from "../audit/writer";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { hasScopePermission } from "../auth/rbac-check";
import type { CachedObjectPage, PrefixStat, StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import { connections, objectIndex } from "../db/schema";
import { deleteObjectIndexEntries, upsertObjectIndexEntry } from "../search/indexer";
import { etagMatches } from "../http/etag";
import type { S3ClientPool } from "../storage/client-pool";
import { extractS3ErrorInfo, normalizeS3Error } from "../storage/errors";

const presignGetSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  download: z.boolean().default(false),
  expiresIn: z.number().int().min(60).max(604800).default(900),
});

const presignPutSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  contentType: z.string().default("application/octet-stream"),
});

const confirmUploadSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  size: z.number().int().min(0),
  etag: z.string().nullable().optional(),
});

const createFolderSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  prefix: z.string().min(1),
});

const renameObjectSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  sourceKey: z.string().min(1),
  destKey: z.string().min(1),
});

const deleteObjectsSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  keys: z.array(z.string().min(1)).default([]),
  prefixes: z.array(z.string().min(1)).default([]),
});

const zipDownloadSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  keys: z.array(z.string().min(1)).min(1).max(500),
  filename: z.string().default("kova-download.zip"),
});

const saveContentSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  content: z.string(),
  contentType: z.string().default("text/plain; charset=utf-8"),
  ifMatch: z.string().nullable().optional(),
});

const updateMetadataSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  contentType: z.string().min(1),
  cacheControl: z.string().optional(),
  contentDisposition: z.string().optional(),
  metadata: z.record(z.string(), z.string()).default({}),
});

const MAX_ZIP_TOTAL_BYTES = 512 * 1024 * 1024; // 512 MiB aggregate cap per ZIP download

const INLINE_SAFE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/tiff",
  "image/heic",
  "image/heif",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/flac",
  "audio/aac",
  "audio/webm",
  "audio/mp4",
  "audio/opus",
  "video/mp4",
  "video/webm",
  "video/ogg",
  "video/quicktime",
  "video/x-matroska",
  "font/woff2",
  "font/woff",
  "font/ttf",
  "font/otf",
  "text/plain",
  "application/pdf",
]);

function parentPrefixOf(key: string): string {
  const trimmed = key.endsWith("/") ? key.slice(0, -1) : key;
  const idx = trimmed.lastIndexOf("/");

  return idx === -1 ? "" : trimmed.slice(0, idx + 1);
}

function encodeCopySource(bucket: string, key: string): string {
  return `${encodeURIComponent(bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * Normalizes S3 keys into safe relative archive entry names without `..`,
 * backslashes, leading slashes, Windows drive letters, or duplicates.
 */
export function sanitizeZipEntryName(key: string, usedNames: Set<string>): string {
  const parts = key
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => stripControlChars(seg))
    .filter((seg) => seg !== "" && seg !== "." && seg !== "..");

  if (parts.length > 0 && /^[A-Za-z]:/.test(parts[0]!)) {
    const stripped = parts[0]!.replace(/^[A-Za-z]:/, "");

    if (stripped) {
      parts[0] = stripped;
    } else {
      parts.shift();
    }
  }

  const base = parts.join("/") || "file";

  if (!usedNames.has(base)) {
    usedNames.add(base);

    return base;
  }

  const slashIdx = base.lastIndexOf("/");
  const dir = slashIdx === -1 ? "" : base.slice(0, slashIdx + 1);
  const file = slashIdx === -1 ? base : base.slice(slashIdx + 1);
  const dotIdx = file.lastIndexOf(".");
  const stem = dotIdx <= 0 ? file : file.slice(0, dotIdx);
  const ext = dotIdx <= 0 ? "" : file.slice(dotIdx);

  let counter = 2;

  while (true) {
    const candidate = `${dir}${stem} (${counter})${ext}`;

    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);

      return candidate;
    }

    counter++;
  }
}

export function createObjectsRoutes(deps: {
  db: KovaDb;
  clientPool: S3ClientPool;
  cache: StorageCache;
}) {
  const { db, clientPool, cache } = deps;
  const app = new Hono<{ Variables: AppVariables }>();

  async function loadConnection(connectionId: string) {
    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .limit(1);

    return conn ?? null;
  }

  async function computePrefixStats(
    connectionId: string,
    bucket: string,
    parentPrefix: string,
    prefixes: string[],
  ): Promise<Record<string, PrefixStat>> {
    const stats: Record<string, PrefixStat> = {};
    // Cap at 150 folders per page to keep list responses instant
    const slice = prefixes.slice(0, 150);

    if (slice.length === 0) return stats;

    const allowedPrefixes = new Set(slice);
    const parentLen = parentPrefix.length;

    const rangeCondition = parentPrefix
      ? and(
          eq(objectIndex.connectionId, connectionId),
          eq(objectIndex.bucket, bucket),
          gte(objectIndex.key, parentPrefix),
          lt(
            objectIndex.key,
            parentPrefix.slice(0, -1) +
              String.fromCharCode(parentPrefix.charCodeAt(parentPrefix.length - 1) + 1),
          ),
        )
      : and(eq(objectIndex.connectionId, connectionId), eq(objectIndex.bucket, bucket));

    const remainder =
      parentLen > 0 ? sql`substr(${objectIndex.key}, ${parentLen + 1})` : objectIndex.key;

    const folderExpr =
      parentLen > 0
        ? sql<string>`substr(${objectIndex.key}, 1, ${parentLen} + instr(${remainder}, '/'))`
        : sql<string>`substr(${objectIndex.key}, 1, instr(${objectIndex.key}, '/'))`;

    const grouped = await db
      .select({
        folderPrefix: folderExpr,
        count: sql<number>`count(*)`,
        totalSize: sql<number>`coalesce(sum(${objectIndex.size}), 0)`,
        maxMod: sql<number | null>`max(${objectIndex.lastModified})`,
      })
      .from(objectIndex)
      .where(and(rangeCondition, sql`instr(${remainder}, '/') > 0`))
      .groupBy(folderExpr);

    for (const row of grouped) {
      if (!row.folderPrefix || !allowedPrefixes.has(row.folderPrefix)) continue;

      stats[row.folderPrefix] = {
        count: Number(row.count),
        size: Number(row.totalSize),
        lastModified: row.maxMod ? new Date(Number(row.maxMod)).toISOString() : null,
      };
    }

    return stats;
  }

  // List objects in a bucket/prefix (LRU-cached 45s; ?refresh=1 bypasses)
  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.query("connectionId");
    const bucket = c.req.query("bucket");
    const prefix = c.req.query("prefix") ?? "";
    const continuationToken = c.req.query("continuationToken") || undefined;
    const refresh = c.req.query("refresh") === "1";

    if (!connectionId || !bucket) {
      return c.json({ error: "connectionId and bucket are required", code: "BAD_REQUEST" }, 400);
    }

    if (prefix !== "" && !isSafeObjectKey(prefix)) {
      return c.json({ error: "Invalid prefix", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key: prefix,
      permission: "objects:read",
    });

    if (!allowed) {
      return c.json({ error: "Access denied", code: "FORBIDDEN" }, 403);
    }

    if (!refresh) {
      const cached = cache.getObjectPage(connectionId, bucket, prefix, continuationToken);

      if (cached) {
        if (cached.prefixStats !== undefined || cached.prefixes.length === 0) {
          return c.json(cached);
        }

        const prefixStats = await computePrefixStats(connectionId, bucket, prefix, cached.prefixes);

        return c.json({ ...cached, prefixStats });
      }
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      const client = clientPool.getClient(conn);

      const res = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix || undefined,
          Delimiter: "/",
          MaxKeys: 1000,
          ContinuationToken: continuationToken,
        }),
      );

      const prefixes = (res.CommonPrefixes ?? [])
        .map((p) => p.Prefix)
        .filter((p): p is string => Boolean(p));

      const prefixStats =
        prefixes.length > 0 ? await computePrefixStats(connectionId, bucket, prefix, prefixes) : {};

      const page: CachedObjectPage = {
        prefixes,
        prefixStats,
        objects: (res.Contents ?? [])
          .filter((obj): obj is NonNullable<typeof obj> & { Key: string } =>
            Boolean(obj.Key && obj.Key !== prefix),
          )
          .map((obj) => ({
            key: obj.Key,
            size: obj.Size ?? 0,
            etag: obj.ETag ?? null,
            lastModified: obj.LastModified?.toISOString() ?? null,
            storageClass: obj.StorageClass,
          })),
        nextContinuationToken: res.NextContinuationToken ?? null,
        isTruncated: Boolean(res.IsTruncated),
      };

      cache.setObjectPage(connectionId, bucket, prefix, page, continuationToken);

      return c.json(page);
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // Presigned GET URL for direct download or preview
  app.post("/presign-get", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = presignGetSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, download, expiresIn } = parsed.data;

    if (!isSafeObjectKey(key)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key,
      permission: "objects:read",
    });

    if (!allowed) {
      return c.json({ error: "Access denied", code: "FORBIDDEN" }, 403);
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const client = clientPool.getClient(conn);
    const filename = sanitizeDispositionFilename(key.split("/").pop() || "download");

    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseContentDisposition: download ? `attachment; filename="${filename}"` : "inline",
      }),
      { expiresIn },
    );

    const policy = await getAuditPolicy(db);

    if (policy.trackDirectDownloads) {
      await recordActivity(db, {
        category: "object",
        action: "object.download",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        connectionId,
        connectionName: conn.name,
        bucket,
        key,
        ipAddress: c.get("clientIp"),
        metadata: {
          mode: download ? "presigned-download" : "presigned-inline",
        },
      });
    }

    return c.json({ url, expiresIn });
  });

  // Presigned PUT URL for direct browser-to-S3 single-PUT upload
  app.post("/presign-put", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = presignPutSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, contentType } = parsed.data;

    if (!isSafeObjectKey(key)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key,
      permission: "objects:upload",
    });

    if (!allowed) {
      return c.json({ error: "Upload permission required", code: "FORBIDDEN" }, 403);
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const client = clientPool.getClient(conn);

    const url = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
      }),
      { expiresIn: 900 },
    );

    return c.json({ url, key, proxyMode: conn.proxyMode });
  });

  // Post-PUT confirmation hook: atomically updates FTS5 index, invalidates cache & logs audit
  app.post("/confirm", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = confirmUploadSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid confirm payload", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, size, etag } = parsed.data;

    if (!isSafeObjectKey(key)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key,
      permission: "objects:upload",
    });

    if (!allowed) {
      return c.json({ error: "Access denied", code: "FORBIDDEN" }, 403);
    }

    const conn = await loadConnection(connectionId);
    await upsertObjectIndexEntry(db, {
      connectionId,
      bucket,
      key,
      size,
      etag: etag ?? null,
    });
    cache.invalidateBucketObjects(connectionId, bucket, parentPrefixOf(key));

    await recordActivity(db, {
      category: "object",
      action: "object.upload",
      actorType: "user",
      actorId: currentUser.id,
      actorName: currentUser.name,
      actorEmail: currentUser.email,
      connectionId,
      connectionName: conn?.name ?? null,
      bucket,
      key,
      ipAddress: c.get("clientIp"),
      metadata: {
        size_bytes: size,
        etag: etag ?? null,
        upload_mode: "presigned-put",
      },
    });

    return c.json({ ok: true });
  });

  // Create zero-byte trailing-'/' folder marker
  app.post("/folder", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = createFolderSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid folder path", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket } = parsed.data;

    const folderKey = parsed.data.prefix.endsWith("/")
      ? parsed.data.prefix
      : `${parsed.data.prefix}/`;

    if (!isSafeObjectKey(folderKey)) {
      return c.json({ error: "Invalid folder path", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key: folderKey,
      permission: "objects:upload",
    });

    if (!allowed) {
      return c.json({ error: "Upload permission required", code: "FORBIDDEN" }, 403);
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      const client = clientPool.getClient(conn);
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: folderKey,
          Body: new Uint8Array(0),
          ContentType: "application/x-directory",
        }),
      );
      cache.invalidateBucketObjects(connectionId, bucket, parentPrefixOf(folderKey));

      await recordActivity(db, {
        category: "object",
        action: "object.folder_create",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        connectionId,
        connectionName: conn.name,
        bucket,
        key: folderKey,
        ipAddress: c.get("clientIp"),
      });

      return c.json({ ok: true, key: folderKey }, 201);
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  // Safe rename/move: CopyObject -> HeadObject verify -> DeleteObject
  app.post("/rename", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = renameObjectSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid rename request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, sourceKey, destKey } = parsed.data;

    if (!isSafeObjectKey(sourceKey) || !isSafeObjectKey(destKey)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    if (sourceKey === destKey) {
      return c.json({ ok: true, key: destKey });
    }

    const canRead = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key: sourceKey,
      permission: "objects:read",
    });

    const canWrite = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key: destKey,
      permission: "objects:edit",
    });

    const canDelete = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key: sourceKey,
      permission: "objects:delete",
    });

    if (!canRead || !canWrite || !canDelete) {
      return c.json(
        {
          error: "Read, edit, and delete permissions are required to rename or move",
          code: "FORBIDDEN",
        },
        403,
      );
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      const client = clientPool.getClient(conn);
      await client.send(
        new CopyObjectCommand({
          Bucket: bucket,
          Key: destKey,
          CopySource: encodeCopySource(bucket, sourceKey),
        }),
      );

      // Verify destination exists before deleting source
      const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: destKey }));

      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: sourceKey }));

      await deleteObjectIndexEntries(db, connectionId, bucket, [sourceKey]);
      await upsertObjectIndexEntry(db, {
        connectionId,
        bucket,
        key: destKey,
        size: head.ContentLength ?? 0,
        etag: head.ETag ?? null,
      });

      cache.invalidateBucketObjects(connectionId, bucket, parentPrefixOf(sourceKey));
      cache.invalidateBucketObjects(connectionId, bucket, parentPrefixOf(destKey));

      await recordActivity(db, {
        category: "object",
        action:
          parentPrefixOf(sourceKey) === parentPrefixOf(destKey) ? "object.rename" : "object.move",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        connectionId,
        connectionName: conn.name,
        bucket,
        key: sourceKey,
        ipAddress: c.get("clientIp"),
        metadata: { dest_key: destKey },
      });

      return c.json({ ok: true, key: destKey });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  // Multi-select & recursive folder delete (sequential 1,000-key S3 batches)
  app.post("/delete", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = deleteObjectsSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid delete payload", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, keys, prefixes } = parsed.data;

    for (const k of keys) {
      if (!isSafeObjectKey(k)) {
        return c.json({ error: `Invalid key: ${k}`, code: "INVALID_KEY" }, 400);
      }
    }

    const normalizedPrefixes = prefixes.map((p) => (p.endsWith("/") ? p : `${p}/`));

    for (const p of normalizedPrefixes) {
      if (!isSafeObjectKey(p)) {
        return c.json({ error: `Invalid prefix: ${p}`, code: "INVALID_KEY" }, 400);
      }
    }

    const allChecks = [...keys, ...normalizedPrefixes];

    if (allChecks.length === 0) {
      return c.json({ deleted: 0, failed: 0, errors: [] });
    }

    for (const k of allChecks) {
      const allowed = await hasScopePermission(db, currentUser, {
        connectionId,
        bucket,
        key: k,
        permission: "objects:delete",
      });

      if (!allowed) {
        return c.json({ error: `Delete permission denied for ${k}`, code: "FORBIDDEN" }, 403);
      }
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const client = clientPool.getClient(conn);
    const expandedKeys = new Set<string>(keys);

    // Paginate ListObjectsV2 for each selected normalized folder prefix
    for (const prefix of normalizedPrefixes) {
      let token: string | undefined;

      do {
        const listRes = await client.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: prefix,
            MaxKeys: 1000,
            ContinuationToken: token,
          }),
        );

        for (const obj of listRes.Contents ?? []) {
          if (obj.Key) expandedKeys.add(obj.Key);
        }

        token = listRes.IsTruncated ? listRes.NextContinuationToken : undefined;
      } while (token);
    }

    const targetList = [...expandedKeys];

    // Defense-in-depth: re-verify objects:delete on every expanded key before DeleteObjects
    for (const targetKey of targetList) {
      const allowed = await hasScopePermission(db, currentUser, {
        connectionId,
        bucket,
        key: targetKey,
        permission: "objects:delete",
      });

      if (!allowed) {
        return c.json(
          { error: `Delete permission denied for ${targetKey}`, code: "FORBIDDEN" },
          403,
        );
      }
    }

    let deleted = 0;
    const errors: Array<{ key: string; message: string }> = [];
    const deletedKeys: string[] = [];

    // Execute in sequential 1,000-key S3 DeleteObjects batches
    for (let i = 0; i < targetList.length; i += 1000) {
      const batch = targetList.slice(i, i + 1000);

      const res = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: batch.map((Key) => ({ Key })),
            Quiet: false,
          },
        }),
      );

      for (const d of res.Deleted ?? []) {
        if (d.Key) {
          deleted++;
          deletedKeys.push(d.Key);
        }
      }

      for (const e of res.Errors ?? []) {
        errors.push({
          key: e.Key ?? "unknown",
          message: e.Message ?? e.Code ?? "Delete failed",
        });
      }
    }

    await deleteObjectIndexEntries(db, connectionId, bucket, deletedKeys);
    cache.invalidateBucketObjects(connectionId, bucket);

    await recordActivity(db, {
      category: "object",
      action: "object.delete",
      status: errors.length > 0 && deleted === 0 ? "failed" : "ok",
      actorType: "user",
      actorId: currentUser.id,
      actorName: currentUser.name,
      actorEmail: currentUser.email,
      connectionId,
      connectionName: conn.name,
      bucket,
      key: deletedKeys[0] ?? allChecks[0] ?? null,
      ipAddress: c.get("clientIp"),
      metadata: {
        deleted_count: deleted,
        failed_count: errors.length,
        prefixes_count: prefixes.length,
      },
    });

    return c.json({ deleted, failed: errors.length, errors });
  });

  // Pull-based streamed multi-file ZIP download (backpressure-aware S3 -> fflate Zip -> HTTP)
  app.post("/zip", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = zipDownloadSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid zip request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, keys, filename } = parsed.data;
    const uniqueKeys = [...new Set(keys)];

    for (const key of uniqueKeys) {
      if (!isSafeObjectKey(key)) {
        return c.json({ error: `Invalid key: ${key}`, code: "INVALID_KEY" }, 400);
      }

      const allowed = await hasScopePermission(db, currentUser, {
        connectionId,
        bucket,
        key,
        permission: "objects:read",
      });

      if (!allowed) {
        return c.json({ error: `Access denied for ${key}`, code: "FORBIDDEN" }, 403);
      }
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const client = clientPool.getClient(conn);

    // Pre-flight aggregate size check (concurrency 8) to bound bandwidth & memory
    let totalBytes = 0;

    for (let i = 0; i < uniqueKeys.length; i += 8) {
      const batch = uniqueKeys.slice(i, i + 8);

      const heads = await Promise.all(
        batch.map((key) =>
          client
            .send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
            .catch(() => ({ ContentLength: 0 })),
        ),
      );

      for (const h of heads) {
        totalBytes += h.ContentLength ?? 0;
      }

      if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
        return c.json(
          {
            error: "Selected files exceed the 512 MiB ZIP archive limit.",
            code: "PAYLOAD_TOO_LARGE",
          },
          413,
        );
      }
    }

    const policy = await getAuditPolicy(db);

    if (policy.trackDirectDownloads) {
      await recordActivity(db, {
        category: "object",
        action: "object.download",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        connectionId,
        connectionName: conn.name,
        bucket,
        key: uniqueKeys[0] ?? null,
        ipAddress: c.get("clientIp"),
        metadata: {
          mode: "zip",
          keys_count: uniqueKeys.length,
        },
      });
    }

    const safeFilename = sanitizeDispositionFilename(filename.replace(/[^A-Za-z0-9._-]/g, "_"));
    const usedNames = new Set<string>();
    const outChunks: Uint8Array[] = [];
    const abortController = new AbortController();
    let zipError: Error | null = null;
    let zipEnded = false;

    const zip = new Zip((err, data, final) => {
      if (err) {
        zipError = err;

        return;
      }

      if (data && data.length > 0) {
        outChunks.push(data);
      }

      if (final) {
        zipEnded = true;
      }
    });

    let keyIndex = 0;
    let currentEntry: ZipPassThrough | null = null;

    let currentReader: {
      read: () => Promise<{ done: boolean; value?: Uint8Array }>;
      cancel: () => Promise<void>;
    } | null = null;

    const stream = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            while (outChunks.length === 0 && !zipEnded && !zipError) {
              if (!currentReader) {
                if (keyIndex >= uniqueKeys.length) {
                  zip.end();
                  break;
                }

                const key = uniqueKeys[keyIndex++]!;

                const obj = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
                  abortSignal: abortController.signal,
                });

                const entry = new ZipPassThrough(sanitizeZipEntryName(key, usedNames));
                zip.add(entry);

                if (obj.Body) {
                  currentEntry = entry;
                  currentReader = obj.Body.transformToWebStream().getReader();
                } else {
                  entry.push(new Uint8Array(0), true);
                }
              } else {
                const { done, value } = await currentReader.read();

                if (done) {
                  currentEntry?.push(new Uint8Array(0), true);
                  currentReader = null;
                  currentEntry = null;
                } else if (value && value.byteLength > 0) {
                  currentEntry?.push(value, false);
                }
              }
            }

            if (zipError) {
              controller.error(zipError);

              return;
            }

            if (outChunks.length > 0) {
              controller.enqueue(outChunks.shift()!);

              return;
            }

            if (zipEnded) {
              controller.close();
            }
          } catch (err) {
            abortController.abort();
            controller.error(err);
          }
        },
        async cancel() {
          abortController.abort();

          if (currentReader) {
            try {
              await currentReader.cancel();
            } catch {
              // Ignore stream cancel error during client disconnect
            }

            currentReader = null;
          }
        },
      },
      { highWaterMark: 1 },
    );

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${safeFilename}"`,
        "Cache-Control": "no-store",
      },
    });
  });

  // Streaming Proxy Fallback Upload (for buckets where users cannot set CORS)
  app.put("/proxy", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.query("connectionId");
    const bucket = c.req.query("bucket");
    const key = c.req.query("key");

    if (!connectionId || !bucket || !key) {
      return c.json(
        { error: "connectionId, bucket, and key are required", code: "BAD_REQUEST" },
        400,
      );
    }

    if (!isSafeObjectKey(key)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key,
      permission: "objects:upload",
    });

    if (!allowed) {
      return c.json({ error: "Upload permission required", code: "FORBIDDEN" }, 403);
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const rawLen = Number(c.req.header("content-length"));
    const knownLen = Number.isInteger(rawLen) && rawLen >= 0 ? rawLen : null;
    const contentType = c.req.header("content-type") ?? "application/octet-stream";
    const PROXY_STREAM_THRESHOLD_BYTES = 4 * 1024 * 1024;
    const rawBodyStream = c.req.raw.body;

    const shouldStream =
      knownLen !== null && knownLen > PROXY_STREAM_THRESHOLD_BYTES && rawBodyStream !== null;

    let uploadBody: ReadableStream<Uint8Array> | Uint8Array;
    let uploadSize: number;

    if (shouldStream && rawBodyStream) {
      uploadBody = rawBodyStream;
      uploadSize = knownLen;
    } else {
      const buffered = new Uint8Array(await c.req.arrayBuffer());
      uploadBody = buffered;
      uploadSize = buffered.byteLength;
    }

    try {
      const client = clientPool.getClient(conn);

      const res = await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: uploadBody,
          ContentLength: uploadSize,
          ContentType: contentType,
        }),
      );

      await upsertObjectIndexEntry(db, {
        connectionId,
        bucket,
        key,
        size: uploadSize,
        etag: res.ETag ?? null,
      });
      cache.invalidateBucketObjects(connectionId, bucket, parentPrefixOf(key));

      await recordActivity(db, {
        category: "object",
        action: "object.upload",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        connectionId,
        connectionName: conn.name,
        bucket,
        key,
        ipAddress: c.get("clientIp"),
        metadata: {
          size_bytes: uploadSize,
          etag: res.ETag ?? null,
          upload_mode: "proxy",
        },
      });

      return c.json({ ok: true, etag: res.ETag ?? null, size: uploadSize });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  // Streaming Proxy Fallback Download
  app.get("/proxy", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.query("connectionId");
    const bucket = c.req.query("bucket");
    const key = c.req.query("key");
    const download = c.req.query("download") === "1";

    if (!connectionId || !bucket || !key) {
      return c.json(
        { error: "connectionId, bucket, and key are required", code: "BAD_REQUEST" },
        400,
      );
    }

    if (!isSafeObjectKey(key)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key,
      permission: "objects:read",
    });

    if (!allowed) {
      return c.json({ error: "Access denied", code: "FORBIDDEN" }, 403);
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const range = c.req.header("range");
    const ifNoneMatch = !range ? c.req.header("if-none-match") : undefined;

    try {
      const client = clientPool.getClient(conn);

      const getInput: ConstructorParameters<typeof GetObjectCommand>[0] = {
        Bucket: bucket,
        Key: key,
      };

      if (range) {
        getInput.Range = range;
      }

      if (ifNoneMatch) {
        getInput.IfNoneMatch = ifNoneMatch;
      }

      const obj = await client.send(new GetObjectCommand(getInput));

      if (ifNoneMatch && obj.ETag && etagMatches(ifNoneMatch, obj.ETag)) {
        if (obj.Body) {
          void obj.Body.transformToWebStream()
            .cancel()
            .catch(() => {});
        }

        return new Response(null, {
          status: 304,
          headers: {
            "Cache-Control": "private, no-cache",
            ETag: obj.ETag,
          },
        });
      }

      if (!range || /^bytes=0-/i.test(range)) {
        const policy = await getAuditPolicy(db);

        if (policy.trackDirectDownloads) {
          await recordActivity(db, {
            category: "object",
            action: "object.download",
            actorType: "user",
            actorId: currentUser.id,
            actorName: currentUser.name,
            actorEmail: currentUser.email,
            connectionId,
            connectionName: conn.name,
            bucket,
            key,
            ipAddress: c.get("clientIp"),
            metadata: {
              mode: "proxy",
              download,
            },
          });
        }
      }

      const headers = new Headers();
      const rawMime = (obj.ContentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      const safeName = sanitizeDispositionFilename(key.split("/").pop() || "download");
      const canRenderInline = !download && INLINE_SAFE_MIME_TYPES.has(rawMime);

      if (canRenderInline) {
        if (rawMime === "application/pdf") {
          headers.set("Content-Type", "application/pdf");
          headers.set(
            "Content-Security-Policy",
            "default-src 'none'; object-src 'self'; frame-ancestors 'self'",
          );
        } else {
          headers.set(
            "Content-Type",
            rawMime === "text/plain" ? "text/plain; charset=utf-8" : rawMime,
          );
          headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
        }

        headers.set("Content-Disposition", `inline; filename="${safeName}"`);
      } else {
        headers.set("Content-Type", "application/octet-stream");
        headers.set("Content-Disposition", `attachment; filename="${safeName}"`);
        headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
      }

      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Cache-Control", "private, no-cache");

      if (obj.ContentLength !== undefined) {
        headers.set("Content-Length", String(obj.ContentLength));
      }

      if (obj.ETag) headers.set("ETag", obj.ETag);

      if (obj.ContentRange) headers.set("Content-Range", obj.ContentRange);
      headers.set("Accept-Ranges", "bytes");

      const bodyStream = obj.Body ? obj.Body.transformToWebStream() : null;

      return new Response(bodyStream, {
        status: obj.ContentRange ? 206 : 200,
        headers,
      });
    } catch (err) {
      if (ifNoneMatch && extractS3ErrorInfo(err).status === 304) {
        return new Response(null, {
          status: 304,
          headers: {
            "Cache-Control": "private, no-cache",
            ETag: ifNoneMatch,
          },
        });
      }

      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  // Object HEAD metadata (Content-Type, ETag, Cache-Control, Content-Disposition, x-amz-meta-*)
  app.get("/head", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.query("connectionId");
    const bucket = c.req.query("bucket");
    const key = c.req.query("key");

    if (!connectionId || !bucket || !key) {
      return c.json(
        { error: "connectionId, bucket, and key are required", code: "BAD_REQUEST" },
        400,
      );
    }

    if (!isSafeObjectKey(key)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key,
      permission: "objects:read",
    });

    if (!allowed) {
      return c.json({ error: "Access denied", code: "FORBIDDEN" }, 403);
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      const client = clientPool.getClient(conn);
      const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));

      return c.json({
        key,
        size: head.ContentLength ?? 0,
        contentType: head.ContentType ?? "application/octet-stream",
        etag: head.ETag ?? null,
        lastModified: head.LastModified?.toISOString() ?? null,
        cacheControl: head.CacheControl ?? "",
        contentDisposition: head.ContentDisposition ?? "",
        storageClass: head.StorageClass ?? null,
        metadata: head.Metadata ?? {},
      });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  // In-place text/JSON/Markdown edit with If-Match ETag conflict guard
  app.put("/content", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = saveContentSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid edit payload", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, content, contentType, ifMatch } = parsed.data;

    if (!isSafeObjectKey(key)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key,
      permission: "objects:edit",
    });

    if (!allowed) {
      return c.json({ error: "Edit permission required", code: "FORBIDDEN" }, 403);
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const client = clientPool.getClient(conn);

    // Explicit ETag conflict check so providers without native PutObject IfMatch still guard against overwrites
    if (ifMatch) {
      try {
        const current = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        const stripQuotes = (v: string) => v.replace(/^"+|"+$/g, "");

        if (current.ETag && stripQuotes(current.ETag) !== stripQuotes(ifMatch)) {
          return c.json(
            {
              error:
                "This file was modified elsewhere since you opened it. Reload before saving to avoid overwriting changes.",
              code: "ETAG_CONFLICT",
              currentEtag: current.ETag,
            },
            412,
          );
        }
      } catch {
        // Object may have been deleted; proceed or let PutObject handle
      }
    }

    try {
      const encoded = new TextEncoder().encode(content);

      const res = await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: encoded,
          ContentType: contentType,
        }),
      );

      await upsertObjectIndexEntry(db, {
        connectionId,
        bucket,
        key,
        size: encoded.byteLength,
        etag: res.ETag ?? null,
      });
      cache.invalidateBucketObjects(connectionId, bucket, parentPrefixOf(key));

      await recordActivity(db, {
        category: "object",
        action: "object.edit",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        connectionId,
        connectionName: conn.name,
        bucket,
        key,
        ipAddress: c.get("clientIp"),
        metadata: {
          size_bytes: encoded.byteLength,
          etag: res.ETag ?? null,
        },
      });

      return c.json({
        ok: true,
        etag: res.ETag ?? null,
        size: encoded.byteLength,
      });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  // Update object metadata (Content-Type, Cache-Control, Content-Disposition, x-amz-meta-*)
  app.put("/metadata", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = updateMetadataSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid metadata payload", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, contentType, cacheControl, contentDisposition, metadata } =
      parsed.data;

    if (!isSafeObjectKey(key)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId,
      bucket,
      key,
      permission: "objects:edit",
    });

    if (!allowed) {
      return c.json({ error: "Edit permission required", code: "FORBIDDEN" }, 403);
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      const client = clientPool.getClient(conn);

      const copyInput: ConstructorParameters<typeof CopyObjectCommand>[0] = {
        Bucket: bucket,
        Key: key,
        CopySource: encodeCopySource(bucket, key),
        MetadataDirective: "REPLACE",
        ContentType: contentType,
        Metadata: metadata,
      };

      if (cacheControl) {
        copyInput.CacheControl = cacheControl;
      }

      if (contentDisposition) {
        copyInput.ContentDisposition = contentDisposition;
      }

      await client.send(new CopyObjectCommand(copyInput));

      cache.invalidateBucketObjects(connectionId, bucket, parentPrefixOf(key));

      await recordActivity(db, {
        category: "object",
        action: "object.metadata",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        connectionId,
        connectionName: conn.name,
        bucket,
        key,
        ipAddress: c.get("clientIp"),
        metadata: {
          content_type: contentType,
          custom_keys: Object.keys(metadata),
        },
      });

      return c.json({ ok: true });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  return app;
}
