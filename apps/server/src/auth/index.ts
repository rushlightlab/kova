import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { genericOAuth } from "better-auth/plugins";
import { PASSWORD_MIN_LENGTH } from "@kova/shared";
import { createAuthAuditHooks } from "../audit/auth-hooks";
import type { KovaDb } from "../db/client";
import * as schema from "../db/schema";
import { isOidcEnabled, type KovaEnv } from "../env";
import { CLIENT_IP_HEADER } from "../security/ip";
import { resolveAuthSecret } from "./secrets";

export function buildTrustedOrigins(env: KovaEnv): string[] {
  const origins = new Set<string>([new URL(env.KOVA_BASE_URL).origin]);

  if (env.NODE_ENV !== "production") {
    origins.add("http://localhost:5173");
    origins.add("http://127.0.0.1:5173");
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:3000");
    origins.add(`http://localhost:${env.KOVA_PORT}`);
    origins.add(`http://127.0.0.1:${env.KOVA_PORT}`);
  }

  return Array.from(origins);
}

export function createAuth(db: KovaDb, env: KovaEnv) {
  const baseUrl = new URL(env.KOVA_BASE_URL);
  const isHttps = baseUrl.protocol === "https:";
  const trustedOrigins = buildTrustedOrigins(env);

  const plugins = [
    passkey({
      rpID: baseUrl.hostname,
      rpName: "Kova",
      origin: trustedOrigins,
    }),
    ...(isOidcEnabled(env)
      ? [
          genericOAuth({
            config: [
              {
                providerId: "oidc",
                discoveryUrl: `${env.KOVA_OIDC_ISSUER!.replace(/\/+$/, "")}/.well-known/openid-configuration`,
                clientId: env.KOVA_OIDC_CLIENT_ID!,
                clientSecret: env.KOVA_OIDC_CLIENT_SECRET!,
                scopes: ["openid", "profile", "email"],
                disableImplicitSignUp: !env.KOVA_OIDC_AUTO_PROVISION,
              },
            ],
          }),
        ]
      : []),
  ];

  return betterAuth({
    secret: resolveAuthSecret(env),
    baseURL: env.KOVA_BASE_URL,
    basePath: "/api/auth",
    trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema,
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: 128,
      autoSignIn: true,
    },
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "member",
          input: false,
        },
        mustChangePassword: {
          type: "boolean",
          required: false,
          defaultValue: false,
          input: false,
        },
        disabled: {
          type: "boolean",
          required: false,
          defaultValue: false,
          input: false,
        },
      },
    },
    account: {
      encryptOAuthTokens: true,
      // Pre-provisioned users sign in with OIDC when the IdP asserts email_verified for the
      // same address (the OIDC provider is not "trusted", so Better Auth requires that claim,
      // and the local user must be verified, which Admin-created users are).
      // KOVA_OIDC_ALLOW_IMPLICIT_LINKING=false requires linking from Profile instead.
      accountLinking: {
        enabled: true,
        disableImplicitLinking: !env.KOVA_OIDC_ALLOW_IMPLICIT_LINKING,
        requireLocalEmailVerified: true,
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
    },
    rateLimit: {
      enabled: env.NODE_ENV === "production",
    },
    advanced: {
      useSecureCookies: isHttps,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: isHttps,
      },
      ipAddress: {
        ipAddressHeaders: [CLIENT_IP_HEADER],
      },
    },
    plugins,
    hooks: createAuthAuditHooks(db),
    databaseHooks: {
      session: {
        create: {
          // Disabled accounts cannot start a session by any method (password, passkey, OIDC)
          before: async (newSession, context) => {
            const [owner] = await db
              .select({ disabled: schema.user.disabled })
              .from(schema.user)
              .where(eq(schema.user.id, newSession.userId))
              .limit(1);

            if (owner?.disabled) {
              throw new APIError("FORBIDDEN", {
                message: "This account is disabled. Contact your Kova administrator.",
                code: "ACCOUNT_DISABLED",
              });
            }

            // Better Auth stores IPv6 addresses masked to their /64 (its rate-limit key), so
            // `::1` became all zeros; store the full address Kova resolved instead.
            const headers = context?.headers ?? context?.request?.headers;
            const clientIp = headers?.get(CLIENT_IP_HEADER);

            if (clientIp) return { data: { ...newSession, ipAddress: clientIp } };
          },
        },
      },
    },
  });
}

export type KovaAuth = ReturnType<typeof createAuth>;
