import { and, desc, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { changePasswordSchema, setupAdminSchema } from "@kova/shared";
import { recordActivity } from "../audit/writer";
import type { KovaDb } from "../db/client";
import {
  appSettings,
  passkey as passkeyTable,
  session as sessionTable,
  user as userTable,
} from "../db/schema";
import { isOidcEnabled, type KovaEnv } from "../env";
import { getUserCount } from "../auth/bootstrap";
import type { KovaAuth } from "../auth/index";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { withClientIpHeader } from "../security/ip";
import { MAX_PROXY_PART_BYTES } from "./multipart";

const SETUP_SENTINEL_KEY = "instance.initialized";

export function createAuthExtraRoutes(db: KovaDb, auth: KovaAuth, env: KovaEnv) {
  const app = new Hono<{ Variables: AppVariables }>();
  let setupInFlight = false;

  // First-run setup check: true only when zero users exist
  app.get("/setup-status", async (c) => {
    const total = await getUserCount(db);

    return c.json({ needsSetup: total === 0 });
  });

  // Tells /login which auth providers are enabled (hides OIDC button when unset)
  app.get("/providers", (c) => {
    const oidcEnabled = isOidcEnabled(env);

    return c.json({
      oidc: {
        enabled: oidcEnabled,
        name: env.KOVA_OIDC_NAME,
        providerId: "oidc",
      },
      passkey: {
        enabled: true,
      },
    });
  });

  // First-run single-Admin bootstrap (serialized & DB-sentinel guarded against races)
  app.post("/setup", async (c) => {
    if (setupInFlight) {
      return c.json(
        {
          error: "Instance initialization is already in progress.",
          code: "ALREADY_INITIALIZED",
        },
        409,
      );
    }

    setupInFlight = true;

    try {
      const total = await getUserCount(db);

      if (total > 0) {
        return c.json(
          {
            error: "Instance is already initialized. Please sign in.",
            code: "ALREADY_INITIALIZED",
          },
          409,
        );
      }

      const body = await c.req.json().catch(() => null);
      const parsed = setupAdminSchema.safeParse(body);

      if (!parsed.success) {
        return c.json(
          {
            error: "Validation failed",
            code: "VALIDATION_ERROR",
            issues: parsed.error.issues,
          },
          400,
        );
      }

      const now = Date.now();

      const claimed = await db
        .insert(appSettings)
        .values({
          key: SETUP_SENTINEL_KEY,
          valueJson: JSON.stringify({ startedAt: now }),
          updatedBy: null,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ key: appSettings.key });

      if (claimed.length === 0) {
        return c.json(
          {
            error: "Instance is already initialized. Please sign in.",
            code: "ALREADY_INITIALIZED",
          },
          409,
        );
      }

      let signUpResponse: Response;

      try {
        signUpResponse = await auth.api.signUpEmail({
          headers: withClientIpHeader(c.req.raw.headers, c.get("clientIp")),
          body: {
            name: parsed.data.name,
            email: parsed.data.email,
            password: parsed.data.password,
          },
          asResponse: true,
        });
      } catch (err) {
        await db.delete(appSettings).where(eq(appSettings.key, SETUP_SENTINEL_KEY));
        throw err;
      }

      if (!signUpResponse.ok) {
        await db.delete(appSettings).where(eq(appSettings.key, SETUP_SENTINEL_KEY));
        let message = "Failed to create Admin account";

        try {
          const errParsed = z
            .object({
              message: z.string().optional(),
              error: z.string().optional(),
            })
            .safeParse(await signUpResponse.json());

          if (errParsed.success) {
            message = errParsed.data.message ?? errParsed.data.error ?? message;
          }
        } catch {
          // Fallback to default message
        }

        return c.json({ error: message, code: "SETUP_FAILED" }, 400);
      }

      const payloadParsed = z
        .object({
          user: z
            .object({
              id: z.string(),
              email: z.string(),
              name: z.string(),
            })
            .optional(),
        })
        .safeParse(await signUpResponse.json());

      const payload = payloadParsed.success ? payloadParsed.data : {};

      if (!payload.user?.id) {
        await db.delete(appSettings).where(eq(appSettings.key, SETUP_SENTINEL_KEY));

        return c.json({ error: "Failed to create Admin account", code: "SETUP_FAILED" }, 500);
      }

      await db
        .update(userTable)
        .set({
          role: "admin",
          emailVerified: true,
          mustChangePassword: false,
          updatedAt: new Date(),
        })
        .where(eq(userTable.id, payload.user.id));

      await db
        .update(appSettings)
        .set({
          valueJson: JSON.stringify({ adminId: payload.user.id, completedAt: Date.now() }),
          updatedBy: payload.user.id,
          updatedAt: Date.now(),
        })
        .where(eq(appSettings.key, SETUP_SENTINEL_KEY));

      // Forward Better Auth's Set-Cookie header so the new Admin is signed in immediately
      const setCookie = signUpResponse.headers.get("set-cookie");

      if (setCookie) {
        c.header("Set-Cookie", setCookie);
      }

      return c.json(
        {
          user: { ...payload.user, role: "admin", mustChangePassword: false },
        },
        201,
      );
    } finally {
      setupInFlight = false;
    }
  });

  // Authenticated self-service & forced password change
  app.post("/change-password", requireAuth({ allowMustChangePassword: true }), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = changePasswordSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: "Password does not meet security requirements",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    try {
      await auth.api.changePassword({
        // The replacement session (revokeOtherSessions) records the resolved client IP
        headers: withClientIpHeader(c.req.raw.headers, c.get("clientIp")),
        body: {
          currentPassword: parsed.data.currentPassword,
          newPassword: parsed.data.newPassword,
          revokeOtherSessions: parsed.data.revokeOtherSessions,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Current password is incorrect";

      await recordActivity(db, {
        category: "auth",
        action: "auth.password_change",
        status: "failed",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        ipAddress: c.get("clientIp"),
        metadata: { reason: "invalid_current_password" },
      });

      return c.json({ error: message, code: "INVALID_CURRENT_PASSWORD" }, 400);
    }

    if (currentUser.mustChangePassword) {
      await db
        .update(userTable)
        .set({ mustChangePassword: false, updatedAt: new Date() })
        .where(eq(userTable.id, currentUser.id));
    }

    // Revoke enrolled passkeys on forced temporary-password change (or when explicitly requested)
    if (currentUser.mustChangePassword || parsed.data.revokePasskeys) {
      await db.delete(passkeyTable).where(eq(passkeyTable.userId, currentUser.id));
    }

    await recordActivity(db, {
      category: "auth",
      action: "auth.password_change",
      actorType: "user",
      actorId: currentUser.id,
      actorName: currentUser.name,
      actorEmail: currentUser.email,
      ipAddress: c.get("clientIp"),
      metadata: {
        forced: currentUser.mustChangePassword,
        revoked_other_sessions: parsed.data.revokeOtherSessions,
        revoked_passkeys: currentUser.mustChangePassword || parsed.data.revokePasskeys,
      },
    });

    return c.json({ ok: true, mustChangePassword: false });
  });

  // List current user's registered passkeys
  app.get("/passkeys", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;

    const rows = await db
      .select({
        id: passkeyTable.id,
        name: passkeyTable.name,
        deviceType: passkeyTable.deviceType,
        createdAt: passkeyTable.createdAt,
      })
      .from(passkeyTable)
      .where(eq(passkeyTable.userId, currentUser.id));

    return c.json({ passkeys: rows });
  });

  // Remove a registered passkey owned by the current user
  app.delete("/passkeys/:passkeyId", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const passkeyId = c.req.param("passkeyId");

    await db
      .delete(passkeyTable)
      .where(and(eq(passkeyTable.id, passkeyId), eq(passkeyTable.userId, currentUser.id)));

    return c.json({ ok: true });
  });

  // List current user's active sessions
  app.get("/sessions", requireAuth({ allowMustChangePassword: true }), async (c) => {
    const currentUser = c.get("user")!;
    const currentSession = c.get("session")!;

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
      .where(eq(sessionTable.userId, currentUser.id))
      .orderBy(desc(sessionTable.updatedAt));

    return c.json({
      sessions: rows.map((row) => ({
        ...row,
        isCurrent: row.id === currentSession.id,
      })),
    });
  });

  // Sign out every other session of the current user (keeps the one making the request)
  app.post("/sessions/revoke-others", requireAuth({ allowMustChangePassword: true }), async (c) => {
    const currentUser = c.get("user")!;
    const currentSession = c.get("session")!;

    const removed = await db
      .delete(sessionTable)
      .where(and(eq(sessionTable.userId, currentUser.id), ne(sessionTable.id, currentSession.id)))
      .returning({ id: sessionTable.id });

    if (removed.length > 0) {
      await recordActivity(db, {
        category: "auth",
        action: "auth.session_revoke",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        ipAddress: c.get("clientIp"),
        metadata: { revoked_sessions: removed.length, own_session: true, other_sessions: true },
      });
    }

    return c.json({ ok: true, revoked: removed.length });
  });

  // Revoke a specific session belonging to the current user
  app.delete("/sessions/:sessionId", requireAuth({ allowMustChangePassword: true }), async (c) => {
    const currentUser = c.get("user")!;
    const sessionId = c.req.param("sessionId");

    const removed = await db
      .delete(sessionTable)
      .where(and(eq(sessionTable.id, sessionId), eq(sessionTable.userId, currentUser.id)))
      .returning({ id: sessionTable.id });

    if (removed.length > 0) {
      await recordActivity(db, {
        category: "auth",
        action: "auth.session_revoke",
        actorType: "user",
        actorId: currentUser.id,
        actorName: currentUser.name,
        actorEmail: currentUser.email,
        ipAddress: c.get("clientIp"),
        metadata: { session_id: sessionId, own_session: true },
      });
    }

    return c.json({ ok: true });
  });

  // Current user summary (safe for frontend bootstrap)
  app.get("/me", requireAuth({ allowMustChangePassword: true }), (c) => {
    return c.json({
      user: c.get("user"),
      // Client upload tuning (KOVA_MAX_UPLOAD_CONCURRENCY; proxied multipart part cap)
      uploads: {
        maxConcurrency: env.KOVA_MAX_UPLOAD_CONCURRENCY,
        proxyPartMaxBytes: MAX_PROXY_PART_BYTES,
      },
    });
  });

  return app;
}
