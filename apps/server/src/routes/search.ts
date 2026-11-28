import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { ruleMatchesScope, type ScopePermission } from "@kova/shared";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { hasScopePermission } from "../auth/rbac-check";
import type { StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import { connectionPermissions } from "../db/schema";
import {
  compareNullableNumbers,
  compareNullableStrings,
  paginateRows,
  parseCsvFilter,
  parseTableQuery,
} from "../http/table-query";
import {
  clearBucketIndex,
  listBucketIndexSummaries,
  searchIndexedObjects,
} from "../search/indexer";

export function createSearchRoutes(db: KovaDb, cache?: StorageCache) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const q = c.req.query("q") ?? "";
    const connectionId = c.req.query("connectionId") || undefined;
    const bucket = c.req.query("bucket") || undefined;
    const limitRaw = Number.parseInt(c.req.query("limit") ?? "50", 10);
    const limit = Number.isNaN(limitRaw) ? 50 : limitRaw;

    if (!q.trim()) {
      return c.json({ hits: [] });
    }

    if (currentUser.role === "admin") {
      const hits = await searchIndexedObjects(db, {
        query: q,
        connectionIds: connectionId ? [connectionId] : undefined,
        bucket,
        limit,
      });

      return c.json({ hits });
    }

    // Member: restrict to scopes where user holds objects:read
    const rules = await db
      .select()
      .from(connectionPermissions)
      .where(
        connectionId
          ? and(
              eq(connectionPermissions.userId, currentUser.id),
              eq(connectionPermissions.connectionId, connectionId),
            )
          : eq(connectionPermissions.userId, currentUser.id),
      );

    const parsedRules = rules.map((r) => {
      // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
      const permissions = JSON.parse(r.permissions) as ScopePermission[];

      return {
        connectionId: r.connectionId,
        bucket: r.bucket,
        prefix: r.prefix,
        permissions,
      };
    });

    const allowedConnIds = [...new Set(parsedRules.map((r) => r.connectionId))];

    if (allowedConnIds.length === 0) {
      return c.json({ hits: [] });
    }

    const rawHits = await searchIndexedObjects(db, {
      query: q,
      connectionIds: allowedConnIds,
      bucket,
      limit: Math.min(limit * 3, 200),
    });

    const filtered = rawHits
      .filter((hit) =>
        parsedRules.some((rule) =>
          ruleMatchesScope(rule, {
            connectionId: hit.connectionId,
            bucket: hit.bucket,
            key: hit.key,
            permission: "objects:read",
          }),
        ),
      )
      .slice(0, limit);

    return c.json({ hits: filtered });
  });

  // List FTS5 indexed bucket summaries (supports server-side DataTable search, filter, sort, pagination)
  app.get("/indexes", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const tq = parseTableQuery((k) => c.req.query(k), 10);
    const providerFilter = parseCsvFilter(c.req.query("provider"));

    let rows = (await listBucketIndexSummaries(db)).map((r) => ({ ...r, canManage: true }));

    if (currentUser.role !== "admin") {
      const rules = await db
        .select()
        .from(connectionPermissions)
        .where(eq(connectionPermissions.userId, currentUser.id));

      const parsedRules = rules.map((r) => {
        // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
        const permissions = JSON.parse(r.permissions) as ScopePermission[];

        return {
          connectionId: r.connectionId,
          bucket: r.bucket,
          prefix: r.prefix,
          permissions,
        };
      });

      rows = rows
        .filter((row) =>
          parsedRules.some((rule) =>
            ruleMatchesScope(rule, {
              connectionId: row.connectionId,
              bucket: row.bucket,
              permission: "objects:read",
            }),
          ),
        )
        .map((row) => ({
          ...row,
          canManage: parsedRules.some((rule) =>
            ruleMatchesScope(rule, {
              connectionId: row.connectionId,
              bucket: row.bucket,
              permission: "buckets:manage",
            }),
          ),
        }));
    }

    const totalBuckets = rows.length;
    const totalObjects = rows.reduce((acc, r) => acc + r.indexedCount, 0);
    const totalSize = rows.reduce((acc, r) => acc + r.totalSize, 0);

    const qLower = tq.q.toLowerCase();

    const filtered = rows.filter((r) => {
      if (providerFilter.size > 0 && !providerFilter.has(r.provider.toLowerCase())) {
        return false;
      }

      if (qLower) {
        const hay = `${r.bucket} ${r.connectionName} ${r.provider}`.toLowerCase();

        if (!hay.includes(qLower)) return false;
      }

      return true;
    });

    const dir = tq.sortDir === "asc" ? 1 : -1;

    filtered.sort((a, b) => {
      switch (tq.sortBy) {
        case "bucket":
          return compareNullableStrings(a.bucket, b.bucket) * dir;
        case "provider":
          return compareNullableStrings(a.provider, b.provider) * dir;
        case "indexedCount":
          return compareNullableNumbers(a.indexedCount, b.indexedCount) * dir;
        case "totalSize":
          return compareNullableNumbers(a.totalSize, b.totalSize) * dir;
        case "lastIndexedAt":
          return compareNullableNumbers(a.lastIndexedAt, b.lastIndexedAt) * dir;
        default:
          return compareNullableNumbers(a.lastIndexedAt, b.lastIndexedAt) * -1;
      }
    });

    const { items, pagination } = paginateRows(filtered, tq.page, tq.pageSize);

    return c.json({
      indexes: items,
      summary: { totalBuckets, totalObjects, totalSize },
      pagination,
    });
  });

  // Clear FTS5 index entries for a bucket (Admin or buckets:manage only — never Viewer)
  app.delete("/indexes/:connectionId/:bucket", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.param("connectionId");
    const bucket = c.req.param("bucket");

    const allowed =
      currentUser.role === "admin" ||
      (await hasScopePermission(db, currentUser, {
        connectionId,
        bucket,
        permission: "buckets:manage",
      }));

    if (!allowed) {
      return c.json({ error: "Permission denied", code: "FORBIDDEN" }, 403);
    }

    const cleared = await clearBucketIndex(db, connectionId, bucket);
    cache?.invalidateBucketObjects(connectionId, bucket);

    return c.json({ ok: true, cleared });
  });

  return app;
}
