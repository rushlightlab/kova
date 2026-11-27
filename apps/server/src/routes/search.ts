import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { ruleMatchesScope, type ScopePermission } from "@kova/shared";
import { requireAuth, type AppVariables } from "../auth/middleware";
import type { KovaDb } from "../db/client";
import { connectionPermissions } from "../db/schema";
import { searchIndexedObjects } from "../search/indexer";

export function createSearchRoutes(db: KovaDb) {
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

  return app;
}
