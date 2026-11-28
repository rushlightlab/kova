import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  bucketNameSchema,
  ruleMatchesScope,
  type ProviderKind,
  type ScopePermission,
} from "@kova/shared";
import { recordActivity } from "../audit/writer";
import { requireAuth, type AppVariables } from "../auth/middleware";
import type { StorageCache } from "../cache/storage-cache";
import type { DatabaseHandle, KovaDb } from "../db/client";
import { connectionPermissions, connections } from "../db/schema";
import type { KovaEnv } from "../env";
import { clearBucketIndex, getBucketIndexStatus, reindexBucketObjects } from "../search/indexer";
import {
  applyBucketCorsRules,
  cleanupIncompleteMultipartUploads,
  createBucketForConnection,
  deleteBucketForConnection,
  getBucketCorsRules,
  listBucketsForConnection,
} from "../storage/buckets";
import type { S3ClientPool } from "../storage/client-pool";
import { normalizeS3Error } from "../storage/errors";

const createBucketBodySchema = z.object({
  connectionId: z.string().min(1),
  bucket: bucketNameSchema,
  configureCors: z.boolean().default(true),
});

const putCorsBodySchema = z.object({
  origins: z.array(z.string().min(1)).min(1).optional(),
});

const cleanupMultipartBodySchema = z.object({
  olderThanHours: z.number().min(0).max(8760).default(0),
});

async function userHasConnectionPermission(
  db: KovaDb,
  user: { id: string; role: string },
  connectionId: string,
  permission: ScopePermission,
  bucket?: string | null,
): Promise<boolean> {
  if (user.role === "admin") return true;

  const rules = await db
    .select()
    .from(connectionPermissions)
    .where(
      and(
        eq(connectionPermissions.userId, user.id),
        eq(connectionPermissions.connectionId, connectionId),
      ),
    );

  return rules.some((row) => {
    // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
    const permissions = JSON.parse(row.permissions) as ScopePermission[];

    return ruleMatchesScope(
      {
        connectionId: row.connectionId,
        bucket: row.bucket,
        prefix: row.prefix,
        permissions,
      },
      { connectionId, bucket: bucket ?? null, permission },
    );
  });
}

function bucketActor(user: { id: string; name: string; email: string }, ipAddress: string) {
  return {
    actorType: "user" as const,
    actorId: user.id,
    actorName: user.name,
    actorEmail: user.email,
    ipAddress,
  };
}

export function createBucketsRoutes(deps: {
  db: KovaDb;
  dbHandle?: DatabaseHandle;
  env: KovaEnv;
  clientPool: S3ClientPool;
  cache: StorageCache;
}) {
  const { db, dbHandle, env, clientPool, cache } = deps;
  const app = new Hono<{ Variables: AppVariables }>();

  // List buckets for a connection (cached 5m; ?refresh=1 bypasses cache)
  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.query("connectionId");
    const refresh = c.req.query("refresh") === "1";

    if (!connectionId) {
      return c.json(
        { error: "connectionId query parameter is required", code: "BAD_REQUEST" },
        400,
      );
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    // For Members, check which buckets they have at least one scope rule for
    let memberAllowedBuckets: Set<string> | null = null;

    if (currentUser.role !== "admin") {
      const rules = await db
        .select()
        .from(connectionPermissions)
        .where(
          and(
            eq(connectionPermissions.userId, currentUser.id),
            eq(connectionPermissions.connectionId, connectionId),
          ),
        );

      if (rules.length === 0) {
        return c.json({ error: "Access denied to this connection", code: "FORBIDDEN" }, 403);
      }

      const hasWildcardBucket = rules.some((r) => r.bucket === null);

      if (!hasWildcardBucket) {
        memberAllowedBuckets = new Set(
          rules.map((r) => r.bucket).filter((b): b is string => Boolean(b)),
        );
      }
    }

    try {
      let buckets = await listBucketsForConnection(conn, clientPool, cache, {
        refresh,
      });

      if (memberAllowedBuckets) {
        buckets = buckets.filter((b) => memberAllowedBuckets!.has(b.name));
      }

      return c.json({ buckets });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // Create bucket (requires Admin or buckets:create permission)
  app.post("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = createBucketBodySchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid bucket name or request",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const { connectionId, bucket, configureCors } = parsed.data;

    const allowed = await userHasConnectionPermission(
      db,
      currentUser,
      connectionId,
      "buckets:create",
    );

    if (!allowed) {
      return c.json(
        {
          error: "You do not have permission to create buckets on this connection",
          code: "FORBIDDEN",
        },
        403,
      );
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      const result = await createBucketForConnection(db, conn, clientPool, cache, {
        bucket,
        configureCors,
        baseUrl: env.KOVA_BASE_URL,
      });

      await recordActivity(db, {
        category: "connection",
        action: "bucket.create",
        ...bucketActor(currentUser, c.get("clientIp")),
        connectionId,
        connectionName: conn.name,
        bucket,
        metadata: {
          cors_requested: configureCors,
          cors_applied: result.corsApplied,
          cors_warning: result.corsWarning ?? null,
        },
      });

      return c.json(result, 201);
    } catch (err) {
      const normalized = normalizeS3Error(err);

      await recordActivity(db, {
        category: "connection",
        action: "bucket.create",
        status: "failed",
        ...bucketActor(currentUser, c.get("clientIp")),
        connectionId,
        connectionName: conn.name,
        bucket,
        metadata: { error_code: normalized.code },
      });

      return c.json(
        {
          error: normalized.message,
          code: normalized.code,
          hint: normalized.hint,
        },
        normalized.status,
      );
    }
  });

  // Delete bucket (requires Admin or buckets:manage)
  app.delete("/:connectionId/:bucket", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.param("connectionId");
    const bucket = c.req.param("bucket");

    const allowed = await userHasConnectionPermission(
      db,
      currentUser,
      connectionId,
      "buckets:manage",
      bucket,
    );

    if (!allowed) {
      return c.json(
        { error: "You do not have permission to delete buckets", code: "FORBIDDEN" },
        403,
      );
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      await deleteBucketForConnection(conn, clientPool, cache, bucket);
      const clearedIndexRows = await clearBucketIndex(db, connectionId, bucket);

      await recordActivity(db, {
        category: "connection",
        action: "bucket.delete",
        ...bucketActor(currentUser, c.get("clientIp")),
        connectionId,
        connectionName: conn.name,
        bucket,
        metadata: { cleared_index_rows: clearedIndexRows },
      });

      return c.json({ ok: true });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      await recordActivity(db, {
        category: "connection",
        action: "bucket.delete",
        status: "failed",
        ...bucketActor(currentUser, c.get("clientIp")),
        connectionId,
        connectionName: conn.name,
        bucket,
        metadata: { error_code: normalized.code },
      });

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // Get bucket CORS + Kova recommended snippet
  app.get("/:connectionId/:bucket/cors", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.param("connectionId");
    const bucket = c.req.param("bucket");

    const allowed = await userHasConnectionPermission(
      db,
      currentUser,
      connectionId,
      "buckets:manage",
      bucket,
    );

    if (!allowed) {
      return c.json({ error: "Permission denied", code: "FORBIDDEN" }, 403);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      const cors = await getBucketCorsRules(conn, clientPool, bucket, env.KOVA_BASE_URL);

      return c.json(cors);
    } catch (err) {
      // SAFETY: connections.provider is validated against ProviderKind on insert/update.
      const provider = conn.provider as ProviderKind;
      const normalized = normalizeS3Error(err, { provider, operation: "cors" });

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // Apply Kova recommended CORS rules (1-click)
  app.put("/:connectionId/:bucket/cors", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.param("connectionId");
    const bucket = c.req.param("bucket");

    const allowed = await userHasConnectionPermission(
      db,
      currentUser,
      connectionId,
      "buckets:manage",
      bucket,
    );

    if (!allowed) {
      return c.json({ error: "Permission denied", code: "FORBIDDEN" }, 403);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = putCorsBodySchema.safeParse(body);

    const origins =
      parsed.success && parsed.data.origins ? parsed.data.origins : [env.KOVA_BASE_URL];

    try {
      const rules = await applyBucketCorsRules(conn, clientPool, bucket, origins);

      await recordActivity(db, {
        category: "connection",
        action: "bucket.cors_update",
        ...bucketActor(currentUser, c.get("clientIp")),
        connectionId,
        connectionName: conn.name,
        bucket,
        metadata: { origins },
      });

      return c.json({ ok: true, rules });
    } catch (err) {
      // SAFETY: connections.provider is validated against ProviderKind on insert/update.
      const provider = conn.provider as ProviderKind;
      const normalized = normalizeS3Error(err, { provider, operation: "cors" });

      await recordActivity(db, {
        category: "connection",
        action: "bucket.cors_update",
        status: "failed",
        ...bucketActor(currentUser, c.get("clientIp")),
        connectionId,
        connectionName: conn.name,
        bucket,
        metadata: { origins, error_code: normalized.code },
      });

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // Clean up orphaned/incomplete multipart uploads
  app.post("/:connectionId/:bucket/cleanup-multipart", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.param("connectionId");
    const bucket = c.req.param("bucket");

    const allowed = await userHasConnectionPermission(
      db,
      currentUser,
      connectionId,
      "buckets:manage",
      bucket,
    );

    if (!allowed) {
      return c.json({ error: "Permission denied", code: "FORBIDDEN" }, 403);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = cleanupMultipartBodySchema.safeParse(body);
    const olderThanHours = parsed.success ? parsed.data.olderThanHours : 0;

    try {
      const result = await cleanupIncompleteMultipartUploads(
        conn,
        clientPool,
        bucket,
        olderThanHours,
      );

      await recordActivity(db, {
        category: "connection",
        action: "multipart.cleanup",
        status: result.failed > 0 ? "failed" : "ok",
        ...bucketActor(currentUser, c.get("clientIp")),
        connectionId,
        connectionName: conn.name,
        bucket,
        metadata: {
          older_than_hours: olderThanHours,
          aborted: result.aborted,
          failed: result.failed,
        },
      });

      return c.json(result);
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json(
        { error: normalized.message, code: normalized.code, hint: normalized.hint },
        normalized.status,
      );
    }
  });

  // FTS5 index status for a bucket
  app.get("/:connectionId/:bucket/index-status", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.param("connectionId");
    const bucket = c.req.param("bucket");

    const allowed = await userHasConnectionPermission(
      db,
      currentUser,
      connectionId,
      "objects:read",
      bucket,
    );

    if (!allowed) {
      return c.json({ error: "Permission denied", code: "FORBIDDEN" }, 403);
    }

    const status = await getBucketIndexStatus(db, connectionId, bucket);

    return c.json(status);
  });

  // Trigger opt-in FTS5 trigram bucket reindex
  app.post("/:connectionId/:bucket/reindex", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.param("connectionId");
    const bucket = c.req.param("bucket");

    const allowed = await userHasConnectionPermission(
      db,
      currentUser,
      connectionId,
      "objects:read",
      bucket,
    );

    if (!allowed) {
      return c.json({ error: "Permission denied", code: "FORBIDDEN" }, 403);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    try {
      const client = clientPool.getClient(conn);
      const result = await reindexBucketObjects(db, client, connectionId, bucket, dbHandle);
      cache.invalidateBucketObjects(connectionId, bucket);

      await recordActivity(db, {
        category: "connection",
        action: "bucket.reindex",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        connectionId,
        connectionName: conn.name,
        bucket,
        ipAddress: c.get("clientIp"),
        metadata: {
          indexed_count: result.indexedCount,
          duration_ms: result.durationMs,
        },
      });

      return c.json(result);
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
