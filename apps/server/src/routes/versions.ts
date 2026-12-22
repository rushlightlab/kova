import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  buildContentDisposition,
  isSafeObjectKey,
  sanitizeDispositionFilename,
} from "@kova/shared";
import { getAuditPolicy } from "../audit/policy";
import { recordActivity } from "../audit/writer";
import { requireAuth, type AppVariables, type AuthUser } from "../auth/middleware";
import { loadScopeEvaluator } from "../auth/rbac-check";
import type { StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import { connections } from "../db/schema";
import { deleteObjectIndexEntries, upsertObjectIndexEntry } from "../search/indexer";
import type { S3ClientPool } from "../storage/client-pool";
import {
  extractS3ErrorInfo,
  isNotFoundError,
  isNotImplementedError,
  normalizeS3Error,
} from "../storage/errors";

const MAX_MEMBER_PRESIGN_SECONDS = 24 * 60 * 60;
const DEFAULT_PAGE_SIZE = 100;

export type VersioningStatus = "enabled" | "suspended" | "disabled" | "unavailable";

/** Why version history can't be shown: the key can't read bucket settings, or the provider lacks versioning. */
export type VersioningUnavailableReason = "access_denied" | "unsupported";

export interface ObjectVersionDto {
  versionId: string;
  isLatest: boolean;
  isDeleteMarker: boolean;
  size: number;
  etag: string | null;
  lastModified: string | null;
  storageClass: string | null;
}

const targetQuerySchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  key: z.string().min(1),
});

const listQuerySchema = targetQuerySchema.extend({
  versionIdMarker: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(DEFAULT_PAGE_SIZE),
});

const versionBodySchema = targetQuerySchema.extend({
  versionId: z.string().min(1).max(1024),
});

const presignVersionSchema = versionBodySchema.extend({
  download: z.boolean().default(false),
  expiresIn: z.number().int().min(60).max(604800).default(900),
});

const deleteVersionSchema = versionBodySchema.extend({
  /** Permanent deletion cannot be undone, so callers must say so explicitly. */
  confirm: z.literal(true),
});

function parentPrefixOf(key: string): string {
  const trimmed = key.endsWith("/") ? key.slice(0, -1) : key;
  const idx = trimmed.lastIndexOf("/");

  return idx === -1 ? "" : trimmed.slice(0, idx + 1);
}

function encodeVersionCopySource(bucket: string, key: string, versionId: string): string {
  const path = `${encodeURIComponent(bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;

  return `${path}?versionId=${encodeURIComponent(versionId)}`;
}

/** Maps a provider's GetBucketVersioning failure onto a status the UI can explain. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary S3 error classifier
function isVersioningUnsupported(err: unknown): boolean {
  if (isNotImplementedError(err)) return true;

  const { code } = extractS3ErrorInfo(err);

  return code === "NotSupported" || code === "UnsupportedOperation";
}

/**
 * Bucket-scoped keys (e.g. Cloudflare R2 tokens limited to specific buckets) may read
 * objects but not bucket settings. Bad credentials are a real error, not a limitation.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary S3 error classifier
function isVersioningAccessDenied(err: unknown): boolean {
  const { status, code } = extractS3ErrorInfo(err);

  if (code === "InvalidAccessKeyId" || code === "SignatureDoesNotMatch") return false;

  return status === 403 || code === "AccessDenied" || code === "Forbidden";
}

function toDate(value: Date | string | undefined): Date | null {
  if (!value) return null;

  const date = value instanceof Date ? value : new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Reads the latest version of `key` after a version change and mirrors it into the
 * search index (or drops it from the index when no current version is left).
 * Best effort: resolves `null` and leaves the index alone if the HEAD fails.
 */
async function syncIndexWithLatest(
  db: KovaDb,
  client: S3Client,
  target: { connectionId: string; bucket: string; key: string },
): Promise<boolean | null> {
  try {
    const head = await client.send(
      new HeadObjectCommand({ Bucket: target.bucket, Key: target.key }),
    );

    await upsertObjectIndexEntry(db, {
      ...target,
      size: head.ContentLength ?? 0,
      etag: head.ETag ?? null,
      lastModified: head.LastModified?.getTime(),
    });

    return true;
  } catch (err) {
    if (!isNotFoundError(err)) return null;

    await deleteObjectIndexEntries(db, target.connectionId, target.bucket, [target.key]);

    return false;
  }
}

/**
 * Object version history for versioned buckets: versioning status, per-key version
 * listing, presigned reads of a specific version, restore (copy a version over the
 * latest) and permanent deletion of a version or delete marker.
 */
export function createVersionsRoutes(deps: {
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

  async function denyUnlessAllowed(
    user: AuthUser,
    target: { connectionId: string; bucket: string; key: string },
    permissions: ReadonlyArray<"objects:read" | "objects:edit" | "objects:delete">,
  ): Promise<string | null> {
    if (!isSafeObjectKey(target.key)) return "INVALID_KEY";

    const scope = await loadScopeEvaluator(db, user, target.connectionId);

    for (const permission of permissions) {
      if (!scope.can({ ...target, permission })) return "FORBIDDEN";
    }

    return null;
  }

  // Bucket versioning status; `key` scopes the permission check to the inspected object
  app.get("/status", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;

    const parsed = targetQuerySchema.safeParse({
      connectionId: c.req.query("connectionId"),
      bucket: c.req.query("bucket"),
      key: c.req.query("key"),
    });

    if (!parsed.success) {
      return c.json(
        { error: "connectionId, bucket and key are required", code: "BAD_REQUEST" },
        400,
      );
    }

    const { connectionId, bucket } = parsed.data;
    const denial = await denyUnlessAllowed(currentUser, parsed.data, ["objects:read"]);

    if (denial === "INVALID_KEY") {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    if (denial) return c.json({ error: "Access denied", code: "FORBIDDEN" }, 403);

    const conn = await loadConnection(connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    try {
      const res = await clientPool
        .getClient(conn)
        .send(new GetBucketVersioningCommand({ Bucket: bucket }));

      const status: VersioningStatus =
        res.Status === "Enabled"
          ? "enabled"
          : res.Status === "Suspended"
            ? "suspended"
            : "disabled";

      return c.json({ status, mfaDelete: res.MFADelete === "Enabled" });
    } catch (err) {
      const reason: VersioningUnavailableReason | null = isVersioningUnsupported(err)
        ? "unsupported"
        : isVersioningAccessDenied(err)
          ? "access_denied"
          : null;

      if (reason) {
        return c.json({
          status: "unavailable" satisfies VersioningStatus,
          reason,
          mfaDelete: false,
        });
      }

      const normalized = normalizeS3Error(err);

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // Versions and delete markers of one key, newest first, paged by version id marker
  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;

    const parsed = listQuerySchema.safeParse({
      connectionId: c.req.query("connectionId"),
      bucket: c.req.query("bucket"),
      key: c.req.query("key"),
      versionIdMarker: c.req.query("versionIdMarker") || undefined,
      limit: c.req.query("limit") || undefined,
    });

    if (!parsed.success) {
      return c.json({ error: "Invalid version listing request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, versionIdMarker, limit } = parsed.data;
    const denial = await denyUnlessAllowed(currentUser, parsed.data, ["objects:read"]);

    if (denial === "INVALID_KEY") {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    if (denial) return c.json({ error: "Access denied", code: "FORBIDDEN" }, 403);

    const conn = await loadConnection(connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    try {
      // A key sorts before every longer key sharing its prefix, so its versions come first
      // and the first entry for another key means this key's history is exhausted.
      const res = await clientPool.getClient(conn).send(
        new ListObjectVersionsCommand({
          Bucket: bucket,
          Prefix: key,
          MaxKeys: limit,
          KeyMarker: versionIdMarker ? key : undefined,
          VersionIdMarker: versionIdMarker,
        }),
      );

      const versions: ObjectVersionDto[] = [];
      let sawOtherKey = false;

      for (const v of res.Versions ?? []) {
        if (v.Key !== key) {
          sawOtherKey = true;
          continue;
        }

        versions.push({
          versionId: v.VersionId ?? "null",
          isLatest: v.IsLatest === true,
          isDeleteMarker: false,
          size: v.Size ?? 0,
          etag: v.ETag ?? null,
          lastModified: toDate(v.LastModified)?.toISOString() ?? null,
          storageClass: v.StorageClass ?? null,
        });
      }

      for (const m of res.DeleteMarkers ?? []) {
        if (m.Key !== key) {
          sawOtherKey = true;
          continue;
        }

        versions.push({
          versionId: m.VersionId ?? "null",
          isLatest: m.IsLatest === true,
          isDeleteMarker: true,
          size: 0,
          etag: null,
          lastModified: toDate(m.LastModified)?.toISOString() ?? null,
          storageClass: null,
        });
      }

      versions.sort((a, b) => {
        if (a.isLatest !== b.isLatest) return a.isLatest ? -1 : 1;

        return (b.lastModified ?? "").localeCompare(a.lastModified ?? "");
      });

      const hasMore =
        res.IsTruncated === true &&
        !sawOtherKey &&
        res.NextKeyMarker === key &&
        Boolean(res.NextVersionIdMarker);

      return c.json({
        versions,
        nextVersionIdMarker: hasMore ? (res.NextVersionIdMarker ?? null) : null,
      });
    } catch (err) {
      if (isVersioningUnsupported(err)) {
        return c.json(
          {
            error: "This storage provider does not support object versioning.",
            code: "VERSIONING_UNSUPPORTED",
          },
          501,
        );
      }

      const normalized = normalizeS3Error(err);

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // Presigned (or proxied) GET for one specific version
  app.post("/presign", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const parsed = presignVersionSchema.safeParse(await c.req.json().catch(() => null));

    if (!parsed.success) {
      return c.json({ error: "Invalid request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, versionId, download } = parsed.data;
    const denial = await denyUnlessAllowed(currentUser, parsed.data, ["objects:read"]);

    if (denial === "INVALID_KEY") {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    if (denial) return c.json({ error: "Access denied", code: "FORBIDDEN" }, 403);

    const conn = await loadConnection(connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    // Member links stop being useful soon after access is revoked: cap them at 24h
    const expiresIn =
      currentUser.role === "admin"
        ? parsed.data.expiresIn
        : Math.min(parsed.data.expiresIn, MAX_MEMBER_PRESIGN_SECONDS);

    let url: string;

    if (conn.proxyMode) {
      const qs = new URLSearchParams({ connectionId, bucket, key, versionId });

      if (download) qs.set("download", "1");

      url = `/api/objects/proxy?${qs.toString()}`;
    } else {
      const filename = sanitizeDispositionFilename(key.split("/").pop() || "download");

      url = await getSignedUrl(
        clientPool.getClient(conn),
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          VersionId: versionId,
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
            version_id: versionId,
          },
        });
      }
    }

    return c.json({ url, expiresIn: conn.proxyMode ? null : expiresIn });
  });

  // Restore: copy an older version over the key so it becomes the latest version
  app.post("/restore", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const parsed = versionBodySchema.safeParse(await c.req.json().catch(() => null));

    if (!parsed.success) {
      return c.json({ error: "Invalid restore request", code: "VALIDATION_ERROR" }, 400);
    }

    const { connectionId, bucket, key, versionId } = parsed.data;

    // Restoring replaces the current object, which needs edit (not just upload) access
    const denial = await denyUnlessAllowed(currentUser, parsed.data, [
      "objects:read",
      "objects:edit",
    ]);

    if (denial === "INVALID_KEY") {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    if (denial) {
      return c.json(
        { error: "Read and edit permissions are required to restore a version", code: "FORBIDDEN" },
        403,
      );
    }

    const conn = await loadConnection(connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    const client = clientPool.getClient(conn);

    try {
      const copied = await client.send(
        new CopyObjectCommand({
          Bucket: bucket,
          Key: key,
          CopySource: encodeVersionCopySource(bucket, key, versionId),
          MetadataDirective: "COPY",
        }),
      );

      await syncIndexWithLatest(db, client, { connectionId, bucket, key });
      cache.invalidateBucketObjects(connectionId, bucket, parentPrefixOf(key));

      await recordActivity(db, {
        category: "object",
        action: "object.version_restore",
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
          version_id: versionId,
          new_version_id: copied.VersionId ?? null,
        },
      });

      return c.json({ ok: true, versionId: copied.VersionId ?? null });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // Permanently delete one version or delete marker (cannot be undone)
  app.post("/delete", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const parsed = deleteVersionSchema.safeParse(await c.req.json().catch(() => null));

    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid request; permanent deletion must be confirmed",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const { connectionId, bucket, key, versionId } = parsed.data;
    const denial = await denyUnlessAllowed(currentUser, parsed.data, ["objects:delete"]);

    if (denial === "INVALID_KEY") {
      return c.json({ error: "Invalid object key", code: "INVALID_KEY" }, 400);
    }

    if (denial) {
      return c.json(
        { error: "Delete permission is required to remove a version", code: "FORBIDDEN" },
        403,
      );
    }

    const conn = await loadConnection(connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    const client = clientPool.getClient(conn);

    try {
      const res = await client.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId }),
      );

      const hasCurrentVersion = await syncIndexWithLatest(db, client, {
        connectionId,
        bucket,
        key,
      });

      cache.invalidateBucketObjects(connectionId, bucket, parentPrefixOf(key));

      await recordActivity(db, {
        category: "object",
        action: "object.version_delete",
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
          version_id: versionId,
          delete_marker: res.DeleteMarker === true,
          object_exists: hasCurrentVersion,
        },
      });

      return c.json({ ok: true, objectExists: hasCurrentVersion });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  return app;
}
