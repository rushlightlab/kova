import type { MiddlewareHandler } from "hono";
import type { AccountRole } from "@kova/shared";
import type { KovaAuth } from "./index";

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: AccountRole;
  mustChangePassword: boolean;
}

export interface AuthSession {
  id: string;
  token: string;
  userId: string;
  expiresAt: Date;
}

export interface AppVariables {
  user: AuthUser | null;
  session: AuthSession | null;
  clientIp: string;
}

export function createSessionMiddleware(auth: KovaAuth): MiddlewareHandler<{
  Variables: AppVariables;
}> {
  return async (c, next) => {
    const result = await auth.api.getSession({
      headers: c.req.raw.headers,
    });

    // SAFETY: Better Auth additionalFields attaches role, mustChangePassword and disabled to session users.
    const rawUser = result?.user as
      | (NonNullable<typeof result>["user"] & {
          role?: string;
          mustChangePassword?: boolean;
          disabled?: boolean;
        })
      | undefined;

    if (rawUser && result?.session && !rawUser.disabled) {
      c.set("user", {
        id: rawUser.id,
        name: rawUser.name,
        email: rawUser.email,
        role: rawUser.role === "admin" ? "admin" : "member",
        mustChangePassword: Boolean(rawUser.mustChangePassword),
      });
      c.set("session", {
        id: result.session.id,
        token: result.session.token,
        userId: result.session.userId,
        expiresAt: new Date(result.session.expiresAt),
      });
    } else {
      c.set("user", null);
      c.set("session", null);
    }

    await next();
  };
}

export function requireAuth(options?: {
  allowMustChangePassword?: boolean;
}): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const currentUser = c.get("user");

    if (!currentUser) {
      return c.json({ error: "Authentication required", code: "UNAUTHORIZED" }, 401);
    }

    if (currentUser.mustChangePassword && !options?.allowMustChangePassword) {
      return c.json(
        {
          error: "Password update required before continuing",
          code: "MUST_CHANGE_PASSWORD",
        },
        403,
      );
    }

    await next();
  };
}

export function requireAdmin(): MiddlewareHandler<{
  Variables: AppVariables;
}> {
  return async (c, next) => {
    const currentUser = c.get("user");

    if (!currentUser) {
      return c.json({ error: "Authentication required", code: "UNAUTHORIZED" }, 401);
    }

    if (currentUser.mustChangePassword) {
      return c.json(
        {
          error: "Password update required before continuing",
          code: "MUST_CHANGE_PASSWORD",
        },
        403,
      );
    }

    if (currentUser.role !== "admin") {
      return c.json({ error: "Administrator access required", code: "FORBIDDEN" }, 403);
    }

    await next();
  };
}
