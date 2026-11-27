import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { changePasswordSchema, setupAdminSchema } from "@kova/shared";
import type { KovaDb } from "../db/client";
import { session as sessionTable, user as userTable } from "../db/schema";
import { isOidcEnabled, type KovaEnv } from "../env";
import { getUserCount } from "../auth/bootstrap";
import type { KovaAuth } from "../auth/index";
import { requireAuth, type AppVariables } from "../auth/middleware";

export function createAuthExtraRoutes(db: KovaDb, auth: KovaAuth, env: KovaEnv) {
  const app = new Hono<{ Variables: AppVariables }>();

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

  // First-run single-Admin bootstrap
  app.post("/setup", async (c) => {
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

    const signUpResponse = await auth.api.signUpEmail({
      body: {
        name: parsed.data.name,
        email: parsed.data.email,
        password: parsed.data.password,
      },
      asResponse: true,
    });

    if (!signUpResponse.ok) {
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

    if (payload.user?.id) {
      await db
        .update(userTable)
        .set({
          role: "admin",
          emailVerified: true,
          mustChangePassword: false,
          updatedAt: new Date(),
        })
        .where(eq(userTable.id, payload.user.id));
    }

    // Forward Better Auth's Set-Cookie header so the new Admin is signed in immediately
    const setCookie = signUpResponse.headers.get("set-cookie");

    if (setCookie) {
      c.header("Set-Cookie", setCookie);
    }

    return c.json(
      {
        user: payload.user ? { ...payload.user, role: "admin", mustChangePassword: false } : null,
      },
      201,
    );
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
        headers: c.req.raw.headers,
        body: {
          currentPassword: parsed.data.currentPassword,
          newPassword: parsed.data.newPassword,
          revokeOtherSessions: parsed.data.revokeOtherSessions,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Current password is incorrect";

      return c.json({ error: message, code: "INVALID_CURRENT_PASSWORD" }, 400);
    }

    if (currentUser.mustChangePassword) {
      await db
        .update(userTable)
        .set({ mustChangePassword: false, updatedAt: new Date() })
        .where(eq(userTable.id, currentUser.id));
    }

    return c.json({ ok: true, mustChangePassword: false });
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

  // Revoke a specific session belonging to the current user
  app.delete("/sessions/:sessionId", requireAuth({ allowMustChangePassword: true }), async (c) => {
    const currentUser = c.get("user")!;
    const sessionId = c.req.param("sessionId");

    await db
      .delete(sessionTable)
      .where(and(eq(sessionTable.id, sessionId), eq(sessionTable.userId, currentUser.id)));

    return c.json({ ok: true });
  });

  // Current user summary (safe for frontend bootstrap)
  app.get("/me", requireAuth({ allowMustChangePassword: true }), (c) => {
    return c.json({ user: c.get("user") });
  });

  return app;
}
