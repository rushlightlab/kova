import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import {
  isSafeObjectKey,
  ruleMatchesScope,
  SCOPE_PERMISSIONS,
  type ScopePermission,
} from "@kova/shared";
import { requireAuth, type AppVariables } from "../auth/middleware";
import type { KovaDb } from "../db/client";
import { connectionPermissions } from "../db/schema";

/**
 * Effective permissions for the signed-in user at a connection / bucket / prefix,
 * so the browser can hide or disable actions instead of surfacing 403s.
 * Evaluation uses the same rule matcher as the server-side checks; the server
 * still enforces every request.
 */
export function createPermissionsRoutes(db: KovaDb) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const connectionId = c.req.query("connectionId");
    const bucket = c.req.query("bucket") || null;
    const prefix = c.req.query("prefix") ?? "";

    if (!connectionId) {
      return c.json({ error: "connectionId is required", code: "BAD_REQUEST" }, 400);
    }

    if (prefix !== "" && !isSafeObjectKey(prefix)) {
      return c.json({ error: "Invalid prefix", code: "INVALID_KEY" }, 400);
    }

    if (currentUser.role === "admin") {
      return c.json({ role: currentUser.role, permissions: [...SCOPE_PERMISSIONS] });
    }

    const rows = await db
      .select()
      .from(connectionPermissions)
      .where(
        and(
          eq(connectionPermissions.userId, currentUser.id),
          eq(connectionPermissions.connectionId, connectionId),
        ),
      );

    const rules = rows.map((row) => ({
      connectionId: row.connectionId,
      bucket: row.bucket,
      prefix: row.prefix,
      // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
      permissions: JSON.parse(row.permissions) as ScopePermission[],
    }));

    const permissions = SCOPE_PERMISSIONS.filter((permission) =>
      rules.some((rule) =>
        ruleMatchesScope(rule, { connectionId, bucket, key: prefix, permission }),
      ),
    );

    return c.json({ role: currentUser.role, permissions });
  });

  return app;
}
