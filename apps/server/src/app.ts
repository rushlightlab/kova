import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { serveStatic } from "hono/bun";
import { compress } from "hono/compress";
import { buildTrustedOrigins, type KovaAuth } from "./auth/index";
import { createSessionMiddleware, type AppVariables } from "./auth/middleware";
import { StorageCache } from "./cache/storage-cache";
import { createSecretCrypto, type SecretCrypto } from "./crypto/aes";
import type { DatabaseHandle } from "./db/client";
import type { KovaEnv } from "./env";
import { handleGlobalError, normalizeBetterAuthResponse } from "./http/errors";
import { etagMatches } from "./http/etag";
import { createActivityRoutes, createActivitySettingsRoutes } from "./routes/activity";
import { createAuthExtraRoutes } from "./routes/auth-extra";
import { ActivityWebhookDispatcher } from "./audit/webhook";
import { setActivityListener } from "./audit/writer";
import { createBookmarksRoutes } from "./routes/bookmarks";
import { createBucketsRoutes } from "./routes/buckets";
import { createConnectionsRoutes } from "./routes/connections";
import { createHealthRoute } from "./routes/health";
import { createJobsRoutes } from "./routes/jobs";
import { createBackupJobHandler } from "./jobs/backup-job";
import { createReindexJobHandler } from "./jobs/reindex-job";
import { createBulkRenameJobHandler } from "./jobs/bulk-rename-job";
import { createCrossCopyJobHandler } from "./jobs/cross-copy-job";
import { createPrefixDeleteJobHandler } from "./jobs/prefix-delete-job";
import { createPrefixMoveJobHandler } from "./jobs/prefix-move-job";
import { createSystemRoutes } from "./routes/system";
import {
  createMetricsRoute,
  createRequestObservability,
  type AccessLogSink,
} from "./observability/http";
import { metrics } from "./observability/metrics";
import { JobRunner } from "./jobs/runner";
import { createMultipartRoutes } from "./routes/multipart";
import { createObjectsRoutes } from "./routes/objects";
import { createObjectJobsRoutes } from "./routes/object-jobs";
import { createPermissionsRoutes } from "./routes/permissions";
import { createSearchRoutes } from "./routes/search";
import { createPublicSharesRoutes, createSharesRoutes } from "./routes/shares";
import { createUserAccessRoutes } from "./routes/user-access";
import { createUsersRoutes } from "./routes/users";
import { createVersionsRoutes } from "./routes/versions";
import { createZipLinkRoutes } from "./routes/zip-links";
import { inlineScriptHashes, securityHeadersMiddleware } from "./security/headers";
import { createClientIpResolver, withClientIpHeader } from "./security/ip";
import { createAccountLockout, readSignInEmail } from "./security/account-lockout";
import { createRateLimiter } from "./security/rate-limit";
import { createEndpointGuard } from "./security/ssrf";
import { S3ClientPool } from "./storage/client-pool";
import { ActiveZipLimiter } from "./storage/zip-download";

export interface CreateAppOptions {
  env: KovaEnv;
  dbHandle: DatabaseHandle;
  auth: KovaAuth;
  crypto?: SecretCrypto;
  clientPool?: S3ClientPool;
  storageCache?: StorageCache;
  startedAtMs?: number;
  staticDir?: string;
  activityWebhook?: ActivityWebhookDispatcher;
  jobRunner?: JobRunner;
  /** Reports `draining` from /api/health once graceful shutdown starts. */
  isDraining?: () => boolean;
  accessLogSink?: AccessLogSink;
}

const CSRF_MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const SIMPLE_CONTENT_TYPE_PREFIXES = [
  "text/plain",
  "application/x-www-form-urlencoded",
  "multipart/form-data",
];

function buildAllowedOrigins(env: KovaEnv): Set<string> {
  return new Set(buildTrustedOrigins(env));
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
  const isHttps = new URL(env.KOVA_BASE_URL).protocol === "https:";
  const allowedOrigins = buildAllowedOrigins(env);

  const ipResolver = createClientIpResolver(env.KOVA_TRUSTED_PROXIES, {
    clientIpHeader: env.KOVA_CLIENT_IP_HEADER,
  });

  const crypto =
    options.crypto ?? createSecretCrypto(env.KOVA_ENCRYPTION_KEY, env.KOVA_ENCRYPTION_KEY_PREVIOUS);

  const clientPool =
    options.clientPool ??
    new S3ClientPool(
      crypto,
      undefined,
      createEndpointGuard({ allowPrivateEndpoints: env.KOVA_ALLOW_PRIVATE_ENDPOINTS }),
    );

  const storageCache = options.storageCache ?? new StorageCache();

  const activityWebhook =
    options.activityWebhook ??
    new ActivityWebhookDispatcher({
      db: dbHandle.db,
      allowPrivateEndpoints: env.KOVA_ALLOW_PRIVATE_ENDPOINTS,
    });

  setActivityListener(dbHandle.db, (row) => activityWebhook.handleActivity(row));

  const jobRunner = options.jobRunner ?? new JobRunner(dbHandle.db);
  jobRunner.register(createReindexJobHandler({ dbHandle, clientPool, cache: storageCache }));
  jobRunner.register(createBackupJobHandler({ dbHandle, env, clientPool }));

  const objectJobDeps = { db: dbHandle.db, clientPool, cache: storageCache };
  jobRunner.register(createPrefixDeleteJobHandler(objectJobDeps));
  jobRunner.register(createPrefixMoveJobHandler(objectJobDeps));
  jobRunner.register(createBulkRenameJobHandler(objectJobDeps));
  jobRunner.register(createCrossCopyJobHandler(objectJobDeps));

  const app = new Hono<{ Variables: AppVariables }>();
  const staticDir = options.staticDir ?? resolve(import.meta.dir, "../../web/dist");
  const servedIndexPath = join(staticDir, "index.html");

  // Hash the SPA's inline scripts (theme bootstrap) so CSP needs no 'unsafe-inline'
  const scriptHashes = existsSync(servedIndexPath)
    ? inlineScriptHashes(readFileSync(servedIndexPath, "utf8"))
    : [];

  // Global error handler — consistent JSON errors, zero stack-trace leaks
  app.onError(handleGlobalError);

  // Request id, Prometheus request metrics & structured JSON access log
  metrics.setGauge("kova_jobs_active", "Background jobs currently running.", () =>
    jobRunner.activeCount(),
  );
  metrics.setGauge("kova_jobs_queued", "Background jobs waiting to run.", () =>
    jobRunner.queuedCount(),
  );
  metrics.setGauge(
    "kova_webhook_queue_depth",
    "Activity webhook events waiting to send.",
    () => activityWebhook.stats().queueDepth,
  );
  metrics.setGauge(
    "kova_webhook_events_sent_total",
    "Activity webhook events delivered.",
    () => activityWebhook.stats().sent,
    "counter",
  );
  metrics.setGauge(
    "kova_webhook_events_dropped_total",
    "Activity webhook events dropped after retries or queue overflow.",
    () => activityWebhook.stats().dropped,
    "counter",
  );
  metrics.setGauge("kova_uptime_seconds", "Seconds since the server started.", () =>
    Math.floor((Date.now() - startedAtMs) / 1000),
  );
  app.use(
    "*",
    createRequestObservability({
      metrics,
      accessLog: env.KOVA_ACCESS_LOG ?? env.NODE_ENV !== "test",
      sink: options.accessLogSink,
    }),
  );

  // Global security headers, response compression & resolved client IP
  const responseCompressor = compress();
  app.use("*", securityHeadersMiddleware(isProd, isHttps, scriptHashes));
  app.use("*", async (c, next) => {
    const reqPath = c.req.path;

    const skipCompression =
      reqPath.startsWith("/api/system/backups/") ||
      reqPath === "/api/objects/proxy" ||
      reqPath === "/api/objects/zip" ||
      reqPath.startsWith("/api/objects/zip-link/") ||
      (reqPath.startsWith("/api/public/shares/") && reqPath.endsWith("/download")) ||
      (reqPath.startsWith("/api/public/shares/") && reqPath.endsWith("/zip")) ||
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
  app.route("/api/health", createHealthRoute(dbHandle, startedAtMs, options.isDraining));

  // Route-level body size caps on unauthenticated & small JSON endpoints
  app.use("/api/auth/*", sizeLimitMiddleware(64 * 1024));
  app.use("/api/public/*", sizeLimitMiddleware(64 * 1024));
  app.use("/api/objects/zip", sizeLimitMiddleware(256 * 1024));
  app.use("/api/objects/zip-link", sizeLimitMiddleware(256 * 1024));
  app.use("/api/objects/presign-get-batch", sizeLimitMiddleware(128 * 1024));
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
      reqPath === "/api/multipart/proxy-part" ||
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

  // Per-user limits on expensive endpoints (after the session so limits follow the account)
  if (env.NODE_ENV !== "test") {
    const heavyLimiter = (keyPrefix: string, max: number, windowMs = 60_000) =>
      createRateLimiter({
        windowMs,
        max,
        keyPrefix,
        ipResolver,
        keyFn: (c) => c.get("user")?.id,
      });

    app.use("/api/buckets/:connectionId/:bucket/reindex", heavyLimiter("reindex", 5, 10 * 60_000));
    app.use("/api/objects/zip", heavyLimiter("zip", 20));
    app.use("/api/objects/zip-link", heavyLimiter("zip-link", 20));
    app.use("/api/objects/presign-get-batch", heavyLimiter("presign-batch", 240));
    app.use("/api/objects/recursive", heavyLimiter("list-recursive", 240));
    app.use("/api/object-jobs/*", heavyLimiter("object-jobs", 60));
    app.use("/api/search", heavyLimiter("search", 120));
    app.use("/api/activity/export", heavyLimiter("activity-export", 10));
  }

  // Failed password sign-ins per account (complements the per-IP auth limiter)
  const signInLockout = createAccountLockout({ maxFailures: 10, windowMs: 15 * 60_000 });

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
    const headers = withClientIpHeader(c.req.raw.headers, c.get("clientIp"));

    const isPasswordSignIn =
      c.req.method === "POST" && normalizedPath === "/api/auth/sign-in/email";

    const signInEmail = isPasswordSignIn ? await readSignInEmail(c.req.raw) : null;

    if (signInEmail) {
      const retryAfterSec = signInLockout.retryAfterSec(signInEmail);

      if (retryAfterSec !== null) {
        c.header("Retry-After", String(retryAfterSec));

        return c.json(
          {
            error: "Too many failed sign-in attempts for this account. Try again later.",
            code: "RATE_LIMITED",
            retryAfterSec,
          },
          429,
        );
      }
    }

    const res = await auth.handler(new Request(c.req.raw, { headers }));

    if (signInEmail) {
      if (res.status === 401) signInLockout.recordFailure(signInEmail);
      else if (res.ok) signInLockout.reset(signInEmail);
    }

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
      jobRunner,
    }),
  );
  const activeZipLimiter = new ActiveZipLimiter();

  app.route(
    "/api/objects",
    createObjectsRoutes({
      db: dbHandle.db,
      clientPool,
      cache: storageCache,
      zipLimits: {
        maxFiles: env.KOVA_ZIP_MAX_FILES,
        maxBytes: env.KOVA_ZIP_MAX_BYTES,
      },
      activeZipLimiter,
    }),
  );
  app.route(
    "/api/objects/zip-link",
    createZipLinkRoutes({
      db: dbHandle.db,
      clientPool,
      limits: {
        maxFiles: env.KOVA_ZIP_MAX_FILES,
        maxBytes: env.KOVA_ZIP_MAX_BYTES,
      },
      activeLimiter: activeZipLimiter,
    }),
  );
  app.route(
    "/api/versions",
    createVersionsRoutes({ db: dbHandle.db, clientPool, cache: storageCache }),
  );
  app.route("/api/object-jobs", createObjectJobsRoutes({ db: dbHandle.db, clientPool, jobRunner }));
  app.route(
    "/api/multipart",
    createMultipartRoutes({
      db: dbHandle.db,
      clientPool,
      cache: storageCache,
    }),
  );
  app.route("/api/bookmarks", createBookmarksRoutes(dbHandle.db));
  app.route("/api/permissions", createPermissionsRoutes(dbHandle.db));
  app.route("/api/search", createSearchRoutes(dbHandle.db, storageCache));
  app.route("/api/users", createUsersRoutes(dbHandle.db, auth, dbHandle));
  app.route("/api/users", createUserAccessRoutes(dbHandle.db));
  app.route("/api/shares", createSharesRoutes({ db: dbHandle.db, env, clientPool, crypto }));
  app.route(
    "/api/public/shares",
    createPublicSharesRoutes({ db: dbHandle.db, env, clientPool, crypto }),
  );
  app.route("/api/activity", createActivityRoutes(dbHandle.db));
  app.route("/api/jobs", createJobsRoutes(jobRunner));
  app.route("/api/metrics", createMetricsRoute({ metrics, token: env.KOVA_METRICS_TOKEN }));
  app.route(
    "/api/system",
    createSystemRoutes({ dbHandle, env, jobRunner, clientPool, cache: storageCache }),
  );
  app.route(
    "/api/settings/activity",
    createActivitySettingsRoutes(dbHandle.db, {
      webhook: activityWebhook,
      allowPrivateEndpoints: env.KOVA_ALLOW_PRIVATE_ENDPOINTS,
    }),
  );

  // Fallback 404 for unknown API routes
  app.all("/api/*", (c) => {
    return c.json({ error: "Not found", code: "NOT_FOUND" }, 404);
  });

  // Serve prebuilt Vite SPA in single-container production mode

  if (existsSync(staticDir)) {
    const indexPath = join(staticDir, "index.html");
    const cachedIndexRaw = existsSync(indexPath) ? readFileSync(indexPath) : null;

    const indexVariants = cachedIndexRaw
      ? {
          raw: cachedIndexRaw,
          br: brotliCompressSync(cachedIndexRaw, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
          }),
          gz: gzipSync(cachedIndexRaw),
          etag: `"${createHash("sha256").update(cachedIndexRaw).digest("hex").slice(0, 16)}"`,
        }
      : null;

    interface PrecompressedAsset {
      contentType: string;
      rawSize: number;
      br: Buffer;
      gz: Buffer;
    }

    const MAX_PRECOMPRESS_BYTES = 2 * 1024 * 1024;
    const MAX_PRECOMPRESS_ENTRIES = 256;

    const COMPRESSIBLE_CONTENT_TYPES = new Map<string, string>([
      [".js", "application/javascript; charset=utf-8"],
      [".mjs", "application/javascript; charset=utf-8"],
      [".css", "text/css; charset=utf-8"],
      [".svg", "image/svg+xml"],
      [".json", "application/json; charset=utf-8"],
      [".txt", "text/plain; charset=utf-8"],
      [".html", "text/html; charset=utf-8"],
      [".xml", "application/xml; charset=utf-8"],
      [".wasm", "application/wasm"],
    ]);

    const precompressedAssets = new Map<string, PrecompressedAsset>();
    const assetsRootPrefix = resolve(staticDir, "assets") + sep;

    const negotiateEncoding = (acceptEncoding: string | undefined): "br" | "gzip" | null => {
      if (!acceptEncoding) return null;

      let supportsBr = false;
      let supportsGzip = false;

      for (const rawPart of acceptEncoding.split(",")) {
        const segments = rawPart.trim().split(";");
        const name = segments[0]?.trim().toLowerCase();

        if (!name) continue;

        let q = 1;

        for (let i = 1; i < segments.length; i++) {
          const param = segments[i]?.trim().toLowerCase();

          if (param?.startsWith("q=")) {
            const parsed = Number.parseFloat(param.slice(2));

            if (!Number.isNaN(parsed)) q = parsed;
          }
        }

        if (q <= 0) continue;

        if (name === "br") supportsBr = true;
        else if (name === "gzip") supportsGzip = true;
      }

      if (supportsBr) return "br";

      if (supportsGzip) return "gzip";

      return null;
    };

    const getPrecompressedAsset = (reqPath: string): PrecompressedAsset | null => {
      let decodedPath: string;

      try {
        decodedPath = decodeURIComponent(reqPath);
      } catch {
        return null;
      }

      if (!decodedPath.startsWith("/assets/")) return null;

      const filePath = resolve(staticDir, decodedPath.slice(1));

      if (!filePath.startsWith(assetsRootPrefix)) return null;

      const contentType = COMPRESSIBLE_CONTENT_TYPES.get(extname(filePath).toLowerCase());

      if (!contentType) return null;

      const cached = precompressedAssets.get(filePath);

      if (cached) {
        precompressedAssets.delete(filePath);
        precompressedAssets.set(filePath, cached);

        return cached;
      }

      if (!existsSync(filePath)) return null;

      const stat = statSync(filePath);

      if (!stat.isFile() || stat.size > MAX_PRECOMPRESS_BYTES) return null;

      const raw = readFileSync(filePath);

      const entry: PrecompressedAsset = {
        contentType,
        rawSize: raw.byteLength,
        br: brotliCompressSync(raw, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
        }),
        gz: gzipSync(raw),
      };

      if (precompressedAssets.size >= MAX_PRECOMPRESS_ENTRIES) {
        const oldestKey = precompressedAssets.keys().next().value;

        if (oldestKey !== undefined) {
          precompressedAssets.delete(oldestKey);
        }
      }

      precompressedAssets.set(filePath, entry);

      return entry;
    };

    app.use("/assets/*", async (c, next) => {
      if (c.req.method === "GET" || c.req.method === "HEAD") {
        const encoding = negotiateEncoding(c.req.header("accept-encoding"));

        if (encoding) {
          const asset = getPrecompressedAsset(c.req.path);

          if (asset) {
            const payload = encoding === "br" ? asset.br : asset.gz;

            const headers = new Headers({
              "Cache-Control": "public, max-age=31536000, immutable",
              "Content-Encoding": encoding,
              "Content-Length": String(payload.byteLength),
              "Content-Type": asset.contentType,
              Vary: "Accept-Encoding",
            });

            return new Response(c.req.method === "HEAD" ? null : payload, {
              status: 200,
              headers,
            });
          }
        }
      }

      await next();

      if (c.res.status === 200) {
        c.res.headers.set("Cache-Control", "public, max-age=31536000, immutable");
      }
    });

    const serveIndex = (c: Context) => {
      if (indexVariants) {
        const commonHeaders = {
          "Cache-Control": "no-cache, must-revalidate",
          ETag: indexVariants.etag,
          Vary: "Accept-Encoding",
        };

        if (etagMatches(c.req.header("if-none-match"), indexVariants.etag)) {
          return new Response(null, { status: 304, headers: commonHeaders });
        }

        const encoding = negotiateEncoding(c.req.header("accept-encoding"));

        const payload =
          encoding === "br"
            ? indexVariants.br
            : encoding === "gzip"
              ? indexVariants.gz
              : indexVariants.raw;

        const headers = new Headers({
          ...commonHeaders,
          "Content-Length": String(payload.byteLength),
          "Content-Type": "text/html; charset=UTF-8",
        });

        if (encoding) {
          headers.set("Content-Encoding", encoding);
        }

        return new Response(c.req.method === "HEAD" ? null : payload, {
          status: 200,
          headers,
        });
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
