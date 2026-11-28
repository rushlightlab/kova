import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { serveStatic } from "hono/bun";
import { compress } from "hono/compress";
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

const CSRF_MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const SIMPLE_CONTENT_TYPE_PREFIXES = [
  "text/plain",
  "application/x-www-form-urlencoded",
  "multipart/form-data",
];

function buildAllowedOrigins(env: KovaEnv): Set<string> {
  const origins = new Set<string>([new URL(env.KOVA_BASE_URL).origin]);

  if (env.NODE_ENV !== "production") {
    origins.add("http://localhost:5173");
    origins.add("http://127.0.0.1:5173");
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:3000");
  }

  return origins;
}

function sizeLimitMiddleware(maxSize: number) {
  return bodyLimit({
    maxSize,
    onError: (c) => c.json({ error: "Request body too large", code: "PAYLOAD_TOO_LARGE" }, 413),
  });
}

export function createApp(options: CreateAppOptions) {
  const { env, dbHandle, auth } = options;
  const startedAtMs = options.startedAtMs ?? Date.now();
  const isProd = env.NODE_ENV === "production";
  const allowedOrigins = buildAllowedOrigins(env);

  const ipResolver = createClientIpResolver(env.KOVA_TRUSTED_PROXIES, {
    clientIpHeader: env.KOVA_CLIENT_IP_HEADER,
  });

  const crypto =
    options.crypto ?? createSecretCrypto(env.KOVA_ENCRYPTION_KEY, env.KOVA_ENCRYPTION_KEY_PREVIOUS);

  const clientPool = options.clientPool ?? new S3ClientPool(crypto);
  const storageCache = options.storageCache ?? new StorageCache();

  const app = new Hono<{ Variables: AppVariables }>();

  // Global error handler — consistent JSON errors, zero stack-trace leaks
  app.onError(handleGlobalError);

  // Global security headers, response compression & resolved client IP
  const responseCompressor = compress();
  app.use("*", securityHeadersMiddleware(isProd));
  app.use("*", async (c, next) => {
    const reqPath = c.req.path;

    const skipCompression =
      reqPath === "/api/objects/proxy" ||
      reqPath === "/api/objects/zip" ||
      (reqPath.startsWith("/api/public/shares/") && reqPath.endsWith("/download")) ||
      (reqPath.startsWith("/api/connections/") && reqPath.endsWith("/icon"));

    if (skipCompression) {
      return next();
    }

    return responseCompressor(c, next);
  });
  app.use("*", async (c, next) => {
    // SAFETY: Bun/Node HTTP adapters optionally attach remoteAddress on c.env.
    const peerIp = (c.env as { remoteAddress?: string } | undefined)?.remoteAddress;
    c.set("clientIp", ipResolver.resolve(c.req.raw.headers, peerIp));
    await next();
  });

  // Unauthenticated readiness probe for Docker HEALTHCHECK & reverse proxies
  app.route("/api/health", createHealthRoute(dbHandle, startedAtMs));

  // Route-level body size caps on unauthenticated & small JSON endpoints
  app.use("/api/auth/*", sizeLimitMiddleware(64 * 1024));
  app.use("/api/public/*", sizeLimitMiddleware(64 * 1024));
  app.use("/api/objects/zip", sizeLimitMiddleware(256 * 1024));
  app.use("/api/multipart/abort", sizeLimitMiddleware(256 * 1024));
  app.use("/api/objects/content", sizeLimitMiddleware(10 * 1024 * 1024));
  app.use("/api/connections/*/icon", sizeLimitMiddleware(128 * 1024));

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

  // CSRF defense-in-depth on authenticated API mutations (same-site & cross-origin protection)
  app.use("/api/*", async (c, next) => {
    if (!CSRF_MUTATING_METHODS.has(c.req.method)) {
      return next();
    }

    const reqPath = c.req.path;

    if (reqPath.startsWith("/api/public/")) {
      return next();
    }

    const origin = c.req.header("origin");

    if (origin && !allowedOrigins.has(origin)) {
      return c.json(
        {
          error: "Request blocked by origin security check.",
          code: "INVALID_ORIGIN",
          hint: "Ensure KOVA_BASE_URL matches the address in your browser.",
        },
        403,
      );
    }

    const fetchSite = c.req.header("sec-fetch-site")?.toLowerCase();

    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return c.json(
        {
          error: "Cross-site state-changing requests are blocked.",
          code: "INVALID_ORIGIN",
        },
        403,
      );
    }

    const isNonJsonRoute =
      reqPath === "/api/objects/proxy" ||
      reqPath === "/api/multipart/abort" ||
      reqPath.startsWith("/api/auth/") ||
      /^\/api\/connections\/[^/]+\/icon$/.test(reqPath);

    if (!isNonJsonRoute) {
      const contentType = c.req.header("content-type")?.toLowerCase().trim() ?? "";

      if (
        contentType &&
        SIMPLE_CONTENT_TYPE_PREFIXES.some((prefix) => contentType.startsWith(prefix))
      ) {
        return c.json(
          {
            error: "Unsupported Content-Type; application/json is required.",
            code: "UNSUPPORTED_MEDIA_TYPE",
          },
          415,
        );
      }
    }

    return next();
  });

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

  // Custom Kova auth endpoints (setup-status, providers, setup, change-password, sessions, passkeys, me)
  app.route("/api/auth", createAuthExtraRoutes(dbHandle.db, auth, env));

  // Better Auth handler (sign-in, sign-out, passkeys, OIDC callbacks, etc.)
  app.on(["POST", "GET"], "/api/auth/*", async (c) => {
    const normalizedPath = c.req.path.replace(/\/+/g, "/");
    const sessionUser = c.get("user");

    // Block passkey registration, social linking, and profile changes during temporary-password sessions
    if (sessionUser?.mustChangePassword) {
      const allowedDuringReset =
        normalizedPath === "/api/auth/sign-out" ||
        normalizedPath === "/api/auth/get-session" ||
        normalizedPath.startsWith("/api/auth/sign-in/");

      if (!allowedDuringReset) {
        return c.json(
          {
            error: "Password update required before continuing",
            code: "MUST_CHANGE_PASSWORD",
          },
          403,
        );
      }
    }

    // Overwrite trusted internal IP header so Better Auth always sees Kova's resolved client IP
    const headers = new Headers(c.req.raw.headers);
    headers.delete("x-kova-client-ip");
    const clientIp = c.get("clientIp");

    if (clientIp && clientIp !== "unknown") {
      headers.set("x-kova-client-ip", clientIp);
    }

    const res = await auth.handler(new Request(c.req.raw, { headers }));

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
      dbHandle,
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
  app.route("/api/search", createSearchRoutes(dbHandle.db, storageCache));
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
    const indexPath = join(staticDir, "index.html");
    const cachedIndexHtml = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : null;

    app.use("/assets/*", async (c, next) => {
      await next();

      if (c.res.status === 200) {
        c.res.headers.set("Cache-Control", "public, max-age=31536000, immutable");
      }
    });

    const serveIndex = (c: Context) => {
      if (cachedIndexHtml !== null) {
        c.header("Cache-Control", "no-cache, must-revalidate");

        return c.html(cachedIndexHtml);
      }

      return c.text("Kova frontend not built yet.", 404);
    };

    app.get("/", serveIndex);
    app.get("/index.html", serveIndex);
    app.use("/*", serveStatic({ root: staticDir }));
    app.get("*", serveIndex);
  }

  return app;
}
