import { eq } from "drizzle-orm";
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { z } from "zod";
import type { KovaDb } from "../db/client";
import { user as userTable } from "../db/schema";
import { CLIENT_IP_HEADER } from "../security/ip";
import { recordActivity, type ActivityEventInput } from "./writer";

export type SignInMethod = "password" | "passkey" | "oidc";

const emailBodySchema = z.object({ email: z.string().trim().min(1).max(255) });

/**
 * Maps Better Auth endpoint paths to the sign-in method they complete.
 */
export function signInMethodForPath(path: string | undefined): SignInMethod | null {
  if (!path) return null;

  if (path === "/sign-in/email") return "password";

  if (path === "/passkey/verify-authentication") return "passkey";

  if (path.startsWith("/oauth2/callback")) return "oidc";

  return null;
}

function requestMeta(headers: Headers | undefined) {
  const ip = headers?.get(CLIENT_IP_HEADER) ?? null;
  const userAgent = headers?.get("user-agent")?.slice(0, 256) ?? null;

  return { ip, userAgent };
}

async function recordSafely(db: KovaDb, event: ActivityEventInput): Promise<void> {
  try {
    await recordActivity(db, event);
  } catch (err) {
    console.error("[kova] Failed to record auth activity:", err);
  }
}

function describeFailure(returned: Error | null): string {
  if (!returned) return "sign_in_failed";

  if (isAPIError(returned)) {
    const code = returned.body?.code;

    return code ? String(code).toLowerCase() : returned.message || "sign_in_failed";
  }

  return returned.message || "sign_in_failed";
}

/**
 * Better Auth before/after hooks that append `auth.*` activity rows for
 * sign-in success and failure (password, passkey, OIDC) and sign-out.
 * Audit failures never break authentication.
 */
export function createAuthAuditHooks(db: KovaDb) {
  const before = createAuthMiddleware(async (ctx) => {
    if (ctx.path !== "/sign-out") return;

    const current = await getSessionFromCtx(ctx).catch(() => null);

    if (!current) return;

    const meta = requestMeta(ctx.headers);

    await recordSafely(db, {
      category: "auth",
      action: "auth.sign_out",
      actorType: "user",
      actorId: current.user.id,
      actorName: current.user.name,
      actorEmail: current.user.email,
      ipAddress: meta.ip,
      metadata: { user_agent: meta.userAgent },
    });
  });

  const after = createAuthMiddleware(async (ctx) => {
    const method = signInMethodForPath(ctx.path);

    if (!method) return;

    const meta = requestMeta(ctx.headers);
    const created = ctx.context.newSession;

    if (created) {
      await recordSafely(db, {
        category: "auth",
        action: "auth.sign_in",
        actorType: "user",
        actorId: created.user.id,
        actorName: created.user.name,
        actorEmail: created.user.email,
        ipAddress: meta.ip,
        metadata: { method, user_agent: meta.userAgent },
      });

      return;
    }

    const returned = ctx.context.returned;
    const failure = returned instanceof Error ? returned : null;

    if (method !== "oidc" && !failure) return;

    const parsedEmail = method === "password" ? emailBodySchema.safeParse(ctx.body) : null;
    const email = parsedEmail?.success ? parsedEmail.data.email.toLowerCase() : null;

    const [known] = email
      ? await db
          .select({ id: userTable.id, name: userTable.name, email: userTable.email })
          .from(userTable)
          .where(eq(userTable.email, email))
          .limit(1)
      : [];

    await recordSafely(db, {
      category: "auth",
      action: "auth.sign_in_failed",
      status: "failed",
      actorType: "user",
      actorId: known?.id ?? null,
      actorName: known?.name ?? email ?? "Unknown user",
      actorEmail: known?.email ?? email,
      ipAddress: meta.ip,
      metadata: {
        method,
        reason: describeFailure(failure),
        user_agent: meta.userAgent,
      },
    });
  });

  return { before, after };
}
