import { and, count, desc, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import { recordActivity } from "../audit/writer";
import { requireAdmin, type AppVariables } from "../auth/middleware";
import type { KovaDb } from "../db/client";
import { session as sessionTable, user as userTable } from "../db/schema";

/**
 * Admin account controls mounted beside `/api/users`: disable/enable an
 * account (disabled users cannot sign in and lose their sessions) and
 * list or revoke a user's sessions.
 */
export function createUserAccessRoutes(db: KovaDb) {
  const app = new Hono<{ Variables: AppVariables }>();

  async function findUser(id: string) {
    const [row] = await db
      .select({
        id: userTable.id,
        email: userTable.email,
        role: userTable.role,
        disabled: userTable.disabled,
      })
      .from(userTable)
      .where(eq(userTable.id, id))
      .limit(1);

    return row ?? null;
  }

  async function countOtherActiveAdmins(excludeId: string): Promise<number> {
    const [row] = await db
      .select({ total: count() })
      .from(userTable)
      .where(
        and(
          eq(userTable.role, "admin"),
          eq(userTable.disabled, false),
          ne(userTable.id, excludeId),
        ),
      );

    return row?.total ?? 0;
  }

  app.post("/:id/disable", requireAdmin(), async (c) => {
    const actor = c.get("user")!;
    const target = await findUser(c.req.param("id"));

    if (!target) {
      return c.json({ error: "User not found", code: "NOT_FOUND" }, 404);
    }

    if (target.id === actor.id) {
      return c.json(
        { error: "You cannot disable your own account", code: "CANNOT_DISABLE_SELF" },
        409,
      );
    }

    if (target.role === "admin" && (await countOtherActiveAdmins(target.id)) === 0) {
      return c.json(
        { error: "Cannot disable the last active Admin account.", code: "LAST_ADMIN_PROTECTED" },
        409,
      );
    }

    await db
      .update(userTable)
      .set({ disabled: true, updatedAt: new Date() })
      .where(eq(userTable.id, target.id));

    const revoked = await db
      .delete(sessionTable)
      .where(eq(sessionTable.userId, target.id))
      .returning({ id: sessionTable.id });

    await recordActivity(db, {
      category: "user",
      action: "user.disable",
      actorType: "user",
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      ipAddress: c.get("clientIp"),
      metadata: {
        target_user_id: target.id,
        target_email: target.email,
        revoked_sessions: revoked.length,
      },
    });

    return c.json({ ok: true, revokedSessions: revoked.length });
  });

  app.post("/:id/enable", requireAdmin(), async (c) => {
    const actor = c.get("user")!;
    const target = await findUser(c.req.param("id"));

    if (!target) {
      return c.json({ error: "User not found", code: "NOT_FOUND" }, 404);
    }

    await db
      .update(userTable)
      .set({ disabled: false, updatedAt: new Date() })
      .where(eq(userTable.id, target.id));

    await recordActivity(db, {
      category: "user",
      action: "user.enable",
      actorType: "user",
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      ipAddress: c.get("clientIp"),
      metadata: { target_user_id: target.id, target_email: target.email },
    });

    return c.json({ ok: true });
  });

  app.get("/:id/sessions", requireAdmin(), async (c) => {
    const target = await findUser(c.req.param("id"));

    if (!target) {
      return c.json({ error: "User not found", code: "NOT_FOUND" }, 404);
    }

    const currentSessionId = c.get("session")?.id ?? null;

    const rows = await db
      .select({
        id: sessionTable.id,
        createdAt: sessionTable.createdAt,
        updatedAt: sessionTable.updatedAt,
        expiresAt: sessionTable.expiresAt,
        ipAddress: sessionTable.ipAddress,
        userAgent: sessionTable.userAgent,
      })
      .from(sessionTable)
      .where(eq(sessionTable.userId, target.id))
      .orderBy(desc(sessionTable.updatedAt));

    return c.json({
      sessions: rows.map((row) => ({ ...row, isCurrent: row.id === currentSessionId })),
    });
  });

  // Revoke one session (:sessionId) or every session ("all") for a user
  app.delete("/:id/sessions/:sessionId", requireAdmin(), async (c) => {
    const actor = c.get("user")!;
    const target = await findUser(c.req.param("id"));
    const sessionId = c.req.param("sessionId");

    if (!target) {
      return c.json({ error: "User not found", code: "NOT_FOUND" }, 404);
    }

    const scope =
      sessionId === "all"
        ? eq(sessionTable.userId, target.id)
        : and(eq(sessionTable.userId, target.id), eq(sessionTable.id, sessionId));

    const revoked = await db.delete(sessionTable).where(scope).returning({ id: sessionTable.id });

    if (revoked.length > 0) {
      await recordActivity(db, {
        category: "auth",
        action: "auth.session_revoke",
        actorType: "user",
        actorId: actor.id,
        actorName: actor.name,
        actorEmail: actor.email,
        ipAddress: c.get("clientIp"),
        metadata: {
          target_user_id: target.id,
          target_email: target.email,
          session_id: sessionId === "all" ? null : sessionId,
          revoked_sessions: revoked.length,
        },
      });
    }

    return c.json({ ok: true, revoked: revoked.length });
  });

  return app;
}
