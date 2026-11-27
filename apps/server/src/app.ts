import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import type { KovaAuth } from "./auth/index";
import { createSessionMiddleware, type AppVariables } from "./auth/middleware";
import { StorageCache } from "./cache/storage-cache";
import { createSecretCrypto, type SecretCrypto } from "./crypto/aes";
import type { DatabaseHandle } from "./db/client";
import type { KovaEnv } from "./env";
import { handleGlobalError, normalizeBetterAuthResponse } from "./http/errors";
import { createActivityRoutes, createActivitySettingsRoutes } from "./routes/activity";
import { createAuthExtraRoutes } from "./routes/auth-extra";
import { createBookmarksRoutes } from "./routes/bookmarks";
import { createBucketsRoutes } from "./routes/buckets";
import { createConnectionsRoutes } from "./routes/connections";
import { createHealthRoute } from "./routes/health";
import { createMultipartRoutes } from "./routes/multipart";
import { createObjectsRoutes } from "./routes/objects";
import { createSearchRoutes } from "./routes/search";
import { createPublicSharesRoutes, createSharesRoutes } from "./routes/shares";
import { createUsersRoutes } from "./routes/users";
import { securityHeadersMiddleware } from "./security/headers";
import { createClientIpResolver } from "./security/ip";
import { createRateLimiter } from "./security/rate-limit";
import { S3ClientPool } from "./storage/client-pool";

export interface CreateAppOptions {
  env: KovaEnv;
  dbHandle: DatabaseHandle;
  auth: KovaAuth;
  crypto?: SecretCrypto;
  clientPool?: S3ClientPool;
  storageCache?: StorageCache;
  startedAtMs?: number;
  staticDir?: string;
}

export function createApp(options: CreateAppOptions) {
  const { env, dbHandle, auth } = options;
  const startedAtMs = options.startedAtMs ?? Date.now();
  const isProd = env.NODE_ENV === "production";
  const ipResolver = createClientIpResolver(env.KOVA_TRUSTED_PROXIES);

  const crypto =
    options.crypto ?? createSecretCrypto(env.KOVA_ENCRYPTION_KEY, env.KOVA_ENCRYPTION_KEY_PREVIOUS);

  const clientPool = options.clientPool ?? new S3ClientPool(crypto);
  const storageCache = options.storageCache ?? new StorageCache();

  const app = new Hono<{ Variables: AppVariables }>();

  // Global error handler — consistent JSON errors, zero stack-trace leaks
  app.onError(handleGlobalError);

  // Global security headers & resolved client IP
  app.use("*", securityHeadersMiddleware(isProd));
  app.use("*", async (c, next) => {
    // SAFETY: Bun/Node HTTP adapters optionally attach remoteAddress on c.env.
    const peerIp = (c.env as { remoteAddress?: string } | undefined)?.remoteAddress;
    c.set("clientIp", ipResolver.resolve(c.req.raw.headers, peerIp));
    await next();
  });

  // Unauthenticated readiness probe for Docker HEALTHCHECK & reverse proxies
  app.route("/api/health", createHealthRoute(dbHandle, startedAtMs));

  // Rate limiting on auth & public share endpoints
  if (env.NODE_ENV !== "test") {
    const authLimiter = createRateLimiter({
      windowMs: 60_000,
      max: 30,
      keyPrefix: "auth",
      ipResolver,
    });

    const publicLimiter = createRateLimiter({
      windowMs: 60_000,
      max: 60,
      keyPrefix: "public",
      ipResolver,
    });

    app.use("/api/auth/*", authLimiter);
    app.use("/api/public/*", publicLimiter);
  }

  // Attach Better Auth session on all API routes
  app.use("/api/*", createSessionMiddleware(auth));

  // Disable open self-registration on Better Auth's sign-up endpoint;
  // accounts are created via /api/auth/setup (when users===0) or by Admins.
  app.all("/api/auth/sign-up/*", (c) => {
    return c.json(
      {
        error: "Public sign-up is disabled. Contact your Kova administrator.",
        code: "SIGNUP_DISABLED",
      },
      403,
    );
  });

  // Custom Kova auth endpoints (setup-status, providers, setup, change-password, sessions, me)
  app.route("/api/auth", createAuthExtraRoutes(dbHandle.db, auth, env));

  // Better Auth handler (sign-in, sign-out, passkeys, OIDC callbacks, etc.)
  app.on(["POST", "GET"], "/api/auth/*", async (c) => {
    const res = await auth.handler(c.req.raw);

    return normalizeBetterAuthResponse(res);
  });

  // Storage connections, avatars, capability probing & buckets
  app.route(
    "/api/connections",
    createConnectionsRoutes({
      db: dbHandle.db,
      env,
      crypto,
      clientPool,
      cache: storageCache,
    }),
  );
  app.route(
    "/api/buckets",
    createBucketsRoutes({
      db: dbHandle.db,
      env,
      clientPool,
      cache: storageCache,
    }),
  );
  app.route(
    "/api/objects",
    createObjectsRoutes({
      db: dbHandle.db,
      clientPool,
      cache: storageCache,
    }),
  );
  app.route(
    "/api/multipart",
    createMultipartRoutes({
      db: dbHandle.db,
      clientPool,
      cache: storageCache,
    }),
  );
  app.route("/api/bookmarks", createBookmarksRoutes(dbHandle.db));
  app.route("/api/search", createSearchRoutes(dbHandle.db));
  app.route("/api/users", createUsersRoutes(dbHandle.db, auth));
  app.route("/api/shares", createSharesRoutes({ db: dbHandle.db, env, clientPool }));
  app.route("/api/public/shares", createPublicSharesRoutes({ db: dbHandle.db, env, clientPool }));
  app.route("/api/activity", createActivityRoutes(dbHandle.db));
  app.route("/api/settings/activity", createActivitySettingsRoutes(dbHandle.db));

  // Fallback 404 for unknown API routes
  app.all("/api/*", (c) => {
    return c.json({ error: "Not found", code: "NOT_FOUND" }, 404);
  });

  // Serve prebuilt Vite SPA in single-container production mode
  const staticDir = options.staticDir ?? resolve(import.meta.dir, "../../web/dist");

  if (existsSync(staticDir)) {
    app.use("/*", serveStatic({ root: staticDir }));
    app.get("*", async (c) => {
      const indexPath = join(staticDir, "index.html");

      if (existsSync(indexPath)) {
        const html = await Bun.file(indexPath).text();

        return c.html(html);
      }

      return c.text("Kova frontend not built yet.", 404);
    });
  }

  return app;
}
