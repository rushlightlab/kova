import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  HeadObjectCommand,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { isSafeObjectKey } from "@kova/shared";
import { recordActivity } from "../audit/writer";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { checkOverwriteAllowed } from "../auth/overwrite-guard";
import { hasScopePermission } from "../auth/rbac-check";
import type { StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import { connections } from "../db/schema";
import { upsertObjectIndexEntry } from "../search/indexer";
import type { S3ClientPool } from "../storage/client-pool";
import { normalizeS3Error } from "../storage/errors";

const createMultipartSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  contentType: z.string().default("application/octet-stream"),
});

const presignPartSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  uploadId: z.string().min(1),
  partNumber: z.number().int().min(1).max(10_000),
});

const completeMultipartSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  uploadId: z.string().min(1),
  // Accepted for older clients but ignored: the server HEADs the completed object instead
  size: z.number().int().min(0).optional(),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1),
        etag: z.string().min(1),
      }),
    )
    .min(1),
});

const abortMultipartSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  uploadId: z.string().min(1),
});

/**
 * Largest part accepted by the proxied part endpoint. Stays below Bun's 128 MiB
 * `maxRequestBodySize` so each part is one bounded, streamed request.
 */
export const MAX_PROXY_PART_BYTES = 100 * 1024 * 1024;

const proxyPartQuerySchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
  uploadId: z.string().min(1),
  partNumber: z.coerce.number().int().min(1).max(10_000),
});

function parentPrefixOf(key: string): string {
  const idx = key.lastIndexOf("/");

  return idx === -1 ? "" : key.slice(0, idx + 1);
}

export function createMultipartRoutes(deps: {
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

  app.post("/create", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = createMultipartSchema.safeParse(body);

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

    try {
      const res = await client.send(
        new CreateMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          ContentType: contentType,
        }),
      );

      return c.json({ uploadId: res.UploadId, key }, 201);
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  app.post("/presign-part", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = presignPartSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, uploadId, partNumber } = parsed.data;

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
      new UploadPartCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: 900 },
    );

    return c.json({ url, partNumber });
  });

  // Proxied part upload for proxy-mode connections (no bucket CORS): streams one part through
  // Kova to UploadPart so files larger than a single proxied PUT can still be uploaded
  app.put("/proxy-part", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;

    const parsed = proxyPartQuerySchema.safeParse({
      connectionId: c.req.query("connectionId"),
      bucket: c.req.query("bucket"),
      key: c.req.query("key"),
      uploadId: c.req.query("uploadId"),
      partNumber: c.req.query("partNumber"),
    });

    if (!parsed.success) {
      return c.json({ error: "Invalid part upload request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, uploadId, partNumber } = parsed.data;

    if (!isSafeObjectKey(key)) {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    const contentLength = Number(c.req.header("content-length"));

    if (!Number.isInteger(contentLength) || contentLength <= 0) {
      return c.json({ error: "Content-Length is required", code: "LENGTH_REQUIRED" }, 411);
    }

    if (contentLength > MAX_PROXY_PART_BYTES) {
      return c.json(
        {
          error: "Part exceeds the proxied part size limit",
          code: "PAYLOAD_TOO_LARGE",
          maxPartBytes: MAX_PROXY_PART_BYTES,
        },
        413,
      );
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

    const body = c.req.raw.body;

    if (!body) {
      return c.json({ error: "Part body is required", code: "VALIDATION_ERROR" }, 400);
    }

    try {
      const res = await clientPool.getClient(conn).send(
        new UploadPartCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: body,
          ContentLength: contentLength,
        }),
      );

      if (!res.ETag) {
        return c.json({ error: "Storage did not return a part ETag", code: "S3Error" }, 502);
      }

      return c.json({ partNumber, etag: res.ETag });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  app.post("/complete", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = completeMultipartSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, uploadId, parts } = parsed.data;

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

    // Re-check at completion: the key may have been created since the upload started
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

    try {
      const sortedParts = [...parts]
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag }));

      const res = await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: sortedParts },
        }),
      );

      // Index/audit the provider's view of the object, not client-reported values
      const head = await client
        .send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
        .catch(() => null);

      const size = head?.ContentLength ?? null;
      const etag = head?.ETag ?? res.ETag ?? null;

      if (size !== null) {
        await upsertObjectIndexEntry(db, {
          connectionId,
          bucket,
          key,
          size,
          etag,
          lastModified: head?.LastModified?.getTime(),
        });
      }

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
          parts_count: sortedParts.length,
          upload_mode: "multipart",
        },
      });

      return c.json({ ok: true, etag, key, size });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  // Abort multipart upload (accepts application/json OR text/plain from navigator.sendBeacon)
  app.post("/abort", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const rawText = await c.req.text();
    let parsed = abortMultipartSchema.safeParse(null);

    if (rawText) {
      try {
        parsed = abortMultipartSchema.safeParse(JSON.parse(rawText));
      } catch {
        // Leave parsed as failed validation
      }
    }

    if (!parsed.success) {
      return c.json({ error: "Invalid abort request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, uploadId } = parsed.data;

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

    try {
      const client = clientPool.getClient(conn);
      await client.send(
        new AbortMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );

      return c.json({ ok: true });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  return app;
}
