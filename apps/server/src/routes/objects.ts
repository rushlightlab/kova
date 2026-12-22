import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type DeleteObjectsCommandOutput,
  type HeadObjectCommandOutput,
  type PutObjectCommandInput,
  type PutObjectCommandOutput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  buildContentDisposition,
  isSafeObjectKey,
  sanitizeDispositionFilename,
  stripControlChars,
} from "@kova/shared";
import { getAuditPolicy } from "../audit/policy";
import { recordActivity, type AuditMetadata } from "../audit/writer";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { checkOverwriteAllowed } from "../auth/overwrite-guard";
import { hasScopePermission, loadScopeEvaluator } from "../auth/rbac-check";
import type { CachedObjectPage, PrefixStat, StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import { connections, objectIndex } from "../db/schema";
import { deleteObjectIndexEntries, upsertObjectIndexEntry } from "../search/indexer";
import { retargetFileShares } from "../shares/retarget";
import { etagMatches } from "../http/etag";
import type { S3ClientPool } from "../storage/client-pool";
import {
  extractS3ErrorInfo,
  isNotFoundError,
  isNotImplementedError,
  isPreconditionFailedError,
  normalizeS3Error,
} from "../storage/errors";
import {
  ActiveZipLimiter,
  isZipFolderPrefix,
  iterateZipEntries,
  preflightZipSelection,
  zipActivityKey,
  zipAttachmentResponse,
  zipDownloadSchema,
  zipSelectionKind,
  type ZipLimits,
} from "../storage/zip-download";

export { sanitizeZipEntryName } from "../storage/zip-stream";

const MAX_MEMBER_PRESIGN_SECONDS = 24 * 60 * 60;

const presignGetSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  download: z.boolean().default(false),
  expiresIn: z.number().int().min(60).max(604800).default(900),
});

const presignGetBatchSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  keys: z.array(z.string().min(1)).min(1).max(100),
  expiresIn: z.number().int().min(60).max(3600).default(900),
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
  // Accepted for older clients but ignored: the server HEADs the object instead
  size: z.number().int().min(0).optional(),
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

export function createObjectsRoutes(deps: {
  db: KovaDb;
  clientPool: S3ClientPool;
  cache: StorageCache;
  zipLimits?: ZipLimits;
  activeZipLimiter?: ActiveZipLimiter;
}) {
  const { db, clientPool, cache } = deps;
  const activeZipLimiter = deps.activeZipLimiter ?? new ActiveZipLimiter();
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
        // A "New folder" marker (`folder/`) is the folder itself, not one of its items
        count: sql<number>`sum(case when ${objectIndex.key} = ${folderExpr} then 0 else 1 end)`,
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

  // Recursive object listing (no Delimiter) for direct-to-folder browser sync
  app.get("/recursive", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.query("connectionId");
    const bucket = c.req.query("bucket");
    const prefix = c.req.query("prefix") ?? "";
    const continuationToken = c.req.query("continuationToken") || undefined;

    if (!connectionId || !bucket) {
      return c.json({ error: "connectionId and bucket are required", code: "BAD_REQUEST" }, 400);
    }

    if (!isZipFolderPrefix(prefix)) {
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

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      const res = await clientPool.getClient(conn).send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix || undefined,
          MaxKeys: 1000,
          ContinuationToken: continuationToken,
        }),
      );

      const objects: Array<{
        key: string;
        size: number;
        etag: string | null;
        lastModified: string | null;
      }> = [];

      for (const obj of res.Contents ?? []) {
        if (!obj.Key || obj.Key.endsWith("/")) continue;

        objects.push({
          key: obj.Key,
          size: obj.Size ?? 0,
          etag: obj.ETag ?? null,
          lastModified: obj.LastModified?.toISOString() ?? null,
        });
      }

      return c.json({
        objects,
        nextContinuationToken: res.NextContinuationToken ?? null,
        isTruncated: Boolean(res.IsTruncated),
      });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // Batch presigned GET URLs for direct-to-folder browser sync
  app.post("/presign-get-batch", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = presignGetBatchSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid request",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const { connectionId, bucket, keys } = parsed.data;

    const expiresIn =
      currentUser.role === "admin"
        ? parsed.data.expiresIn
        : Math.min(parsed.data.expiresIn, MAX_MEMBER_PRESIGN_SECONDS);

    const scope = await loadScopeEvaluator(db, currentUser, connectionId);

    for (const key of keys) {
      if (stripControlChars(key) !== key) {
        return c.json({ error: `Invalid object key: ${key}`, code: "INVALID_KEY" }, 400);
      }

      if (currentUser.role !== "admin" && !isSafeObjectKey(key)) {
        return c.json({ error: `Invalid object key: ${key}`, code: "INVALID_KEY" }, 400);
      }

      if (!scope.can({ connectionId, bucket, key, permission: "objects:read" })) {
        return c.json({ error: `Access denied for ${key}`, code: "FORBIDDEN" }, 403);
      }
    }

    const conn = await loadConnection(connectionId);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const client = clientPool.getClient(conn);

    const urls = await Promise.all(
      keys.map(async (key) => ({
        key,
        url: await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
          expiresIn,
        }),
      })),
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
        key: keys.length === 1 ? (keys[0] ?? null) : null,
        ipAddress: c.get("clientIp"),
        metadata: {
          mode: "folder-sync",
          keys_count: keys.length,
        },
      });
    }

    return c.json({ urls, expiresIn });
  });

  // Presigned GET URL for direct download or preview
  app.post("/presign-get", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = presignGetSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, download } = parsed.data;

    // Member links stop being useful soon after access is revoked: cap them at 24h
    const expiresIn =
      currentUser.role === "admin"
        ? parsed.data.expiresIn
        : Math.min(parsed.data.expiresIn, MAX_MEMBER_PRESIGN_SECONDS);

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
        ResponseContentDisposition: download
          ? buildContentDisposition("attachment", filename)
          : "inline",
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

    const overwriteDenial = await checkOverwriteAllowed(db, currentUser, client, {
      connectionId,
      bucket,
      key,
    });

    if (overwriteDenial) {
      return c.json(
        { error: overwriteDenial.error, code: overwriteDenial.code },
        overwriteDenial.status,
      );
    }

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

    const { connectionId, bucket, key } = parsed.data;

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

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    // Index and audit what the provider actually stored, never client-reported size/ETag
    let head: HeadObjectCommandOutput;

    try {
      head = await clientPool
        .getClient(conn)
        .send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    } catch (err) {
      if (isNotFoundError(err)) {
        return c.json({ error: "Uploaded object not found", code: "NOT_FOUND" }, 404);
      }

      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }

    const size = head.ContentLength ?? 0;
    const etag = head.ETag ?? null;

    await upsertObjectIndexEntry(db, {
      connectionId,
      bucket,
      key,
      size,
      etag,
      lastModified: head.LastModified?.getTime(),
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
        size_bytes: size,
        etag,
        upload_mode: "presigned-put",
      },
    });

    return c.json({ ok: true, size, etag });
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

      const updatedShares = await retargetFileShares(
        db,
        { connectionId, sourceBucket: bucket, destBucket: bucket },
        [{ from: sourceKey, to: destKey }],
      );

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
        metadata: { dest_key: destKey, updated_shares: updatedShares },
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

    const scope = await loadScopeEvaluator(db, currentUser, connectionId);

    for (const k of allChecks) {
      const allowed = scope.can({ connectionId, bucket, key: k, permission: "objects:delete" });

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
    const errors: Array<{ key: string; message: string }> = [];

    // Paginate ListObjectsV2 for each selected folder; a failed listing is reported for that
    // prefix (keys already listed are still deleted) instead of failing the whole request
    for (const prefix of normalizedPrefixes) {
      let token: string | undefined;

      try {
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
      } catch (err) {
        errors.push({ key: prefix, message: `Listing failed: ${normalizeS3Error(err).message}` });
      }
    }

    const targetList = [...expandedKeys];

    // Defense-in-depth: re-verify objects:delete on every expanded key before DeleteObjects
    for (const targetKey of targetList) {
      const allowed = scope.can({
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
    const deletedKeys: string[] = [];

    // Execute in sequential 1,000-key S3 DeleteObjects batches; a failed batch marks its keys
    // as failed and the remaining batches still run
    for (let i = 0; i < targetList.length; i += 1000) {
      const batch = targetList.slice(i, i + 1000);
      let res: DeleteObjectsCommandOutput;

      try {
        res = await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: {
              Objects: batch.map((Key) => ({ Key })),
              Quiet: false,
            },
          }),
        );
      } catch (err) {
        const message = normalizeS3Error(err).message;

        for (const key of batch) errors.push({ key, message });

        continue;
      }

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
        failed_keys: errors.slice(0, 20).map((e) => e.key),
      },
    });

    return c.json({
      deleted,
      failed: errors.length,
      errors,
      failedKeys: errors.map((e) => e.key),
    });
  });

  // Pull-based streamed multi-file ZIP64 download (backpressure-aware S3 -> ZIP64 Store -> HTTP)
  app.post("/zip", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = zipDownloadSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid zip request",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const release = activeZipLimiter.acquire(currentUser.id);

    if (!release) {
      return c.json(
        {
          error: "Too many active ZIP downloads. Wait for one to finish and try again.",
          code: "TOO_MANY_DOWNLOADS",
        },
        429,
      );
    }

    try {
      const { connectionId, bucket, filename, basePrefix } = parsed.data;
      const scope = await loadScopeEvaluator(db, currentUser, connectionId);
      const conn = await loadConnection(connectionId);

      if (!conn) {
        release();

        return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
      }

      const client = clientPool.getClient(conn);
      let preflight;

      try {
        preflight = await preflightZipSelection(
          client,
          bucket,
          { keys: parsed.data.keys, prefixes: parsed.data.prefixes },
          {
            scope,
            connectionId,
            limits: deps.zipLimits,
            signal: c.req.raw.signal,
          },
        );
      } catch (err) {
        release();
        const normalized = normalizeS3Error(err);

        return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
      }

      if (!preflight.ok) {
        release();

        return c.json(
          { error: preflight.denial.error, code: preflight.denial.code },
          preflight.denial.status,
        );
      }

      const { selection } = preflight;
      const source = zipSelectionKind(selection);
      const policy = await getAuditPolicy(db);

      if (policy.trackDirectDownloads) {
        const metadata: AuditMetadata = {
          mode: "zip",
          selection: source,
        };

        if (!preflight.truncated) {
          metadata.keys_count = preflight.files;
          metadata.size_bytes = preflight.bytes;
        } else {
          metadata.truncated = true;
        }

        if (selection.prefixes.length > 0) {
          metadata.prefixes_count = selection.prefixes.length;
        }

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
          key: zipActivityKey(selection),
          ipAddress: c.get("clientIp"),
          metadata,
        });
      }

      return zipAttachmentResponse(
        client,
        bucket,
        iterateZipEntries(client, bucket, selection, {
          scope,
          connectionId,
          basePrefix,
          limits: deps.zipLimits,
          signal: c.req.raw.signal,
        }),
        filename,
        { onFinish: release },
      );
    } catch (err) {
      release();
      throw err;
    }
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

    const client = clientPool.getClient(conn);

    const overwriteDenial = await checkOverwriteAllowed(db, currentUser, client, {
      connectionId,
      bucket,
      key,
    });

    if (overwriteDenial) {
      return c.json(
        { error: overwriteDenial.error, code: overwriteDenial.code },
        overwriteDenial.status,
      );
    }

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
    const versionId = c.req.query("versionId") || undefined;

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
        VersionId: versionId,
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
              version_id: versionId,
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

        headers.set("Content-Disposition", buildContentDisposition("inline", safeName));
      } else {
        headers.set("Content-Type", "application/octet-stream");
        headers.set("Content-Disposition", buildContentDisposition("attachment", safeName));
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
    const encoded = new TextEncoder().encode(content);
    const stripQuotes = (v: string) => v.replace(/^W\//, "").replace(/^"+|"+$/g, "");

    const etagConflict = async () => {
      const current = await client
        .send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
        .catch(() => null);

      return c.json(
        {
          error:
            "This file was modified elsewhere since you opened it. Reload before saving to avoid overwriting changes.",
          code: "ETAG_CONFLICT",
          currentEtag: current?.ETag ?? null,
        },
        412,
      );
    };

    // Pre-check catches conflicts on providers that silently ignore conditional PUT headers;
    // a deleted file (404) is a conflict too, and other HEAD errors are surfaced, not ignored.
    if (ifMatch) {
      try {
        const current = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));

        if (current.ETag && stripQuotes(current.ETag) !== stripQuotes(ifMatch)) {
          return await etagConflict();
        }
      } catch (err) {
        if (isNotFoundError(err)) return await etagConflict();

        const normalized = normalizeS3Error(err);

        return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
      }
    }

    const putInput: PutObjectCommandInput = {
      Bucket: bucket,
      Key: key,
      Body: encoded,
      ContentType: contentType,
    };

    try {
      let res: PutObjectCommandOutput;

      try {
        // If-Match makes the write atomic on providers with conditional writes (S3, R2, MinIO)
        res = await client.send(
          new PutObjectCommand(
            ifMatch ? { ...putInput, IfMatch: `"${stripQuotes(ifMatch)}"` } : putInput,
          ),
        );
      } catch (err) {
        if (ifMatch && (isPreconditionFailedError(err) || isNotFoundError(err))) {
          return await etagConflict();
        }

        // Provider rejects conditional writes: the HEAD pre-check above is the guard
        if (!ifMatch || !isNotImplementedError(err)) throw err;

        res = await client.send(new PutObjectCommand(putInput));
      }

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
