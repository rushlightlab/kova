import { createApp } from "./app";
import { pruneExpiredActivityLogs } from "./audit/policy";
import { seedAdminFromEnvIfNeeded } from "./auth/bootstrap";
import { hashLegacyShareTokens } from "./auth/share-tokens";
import { createAuth } from "./auth/index";
import { StorageCache } from "./cache/storage-cache";
import { createSecretCrypto } from "./crypto/aes";
import { createDatabase } from "./db/client";
import { runAutoMigrations } from "./db/migrate";
import { getEnv } from "./env";
import { createEndpointGuard } from "./security/ssrf";
import { S3ClientPool } from "./storage/client-pool";

async function main() {
  const startedAtMs = Date.now();
  const env = getEnv();
  const dbHandle = createDatabase(env);

  await runAutoMigrations(dbHandle);

  const crypto = createSecretCrypto(env.KOVA_ENCRYPTION_KEY, env.KOVA_ENCRYPTION_KEY_PREVIOUS);
  const hashedShareTokens = await hashLegacyShareTokens(dbHandle.db, crypto);

  if (hashedShareTokens > 0) {
    console.log(`[kova] Hashed ${hashedShareTokens} legacy share token(s) at rest`);
  }

  const clientPool = new S3ClientPool(
    crypto,
    undefined,
    createEndpointGuard({ allowPrivateEndpoints: env.KOVA_ALLOW_PRIVATE_ENDPOINTS }),
  );

  const storageCache = new StorageCache();

  const auth = createAuth(dbHandle.db, env);
  const seeded = await seedAdminFromEnvIfNeeded(dbHandle.db, auth, env);

  if (seeded) {
    console.log(`[kova] Bootstrapped initial Admin account (${env.KOVA_ADMIN_EMAIL})`);
  }

  const app = createApp({
    env,
    dbHandle,
    auth,
    crypto,
    clientPool,
    storageCache,
    startedAtMs,
  });

  // Prune expired audit log rows on startup and every 6 hours
  void pruneExpiredActivityLogs(dbHandle.db).catch((err) => {
    console.error("[kova] Initial audit log prune failed:", err);
  });

  const pruneTimer = setInterval(() => {
    void pruneExpiredActivityLogs(dbHandle.db).catch((err) => {
      console.error("[kova] Periodic audit log prune failed:", err);
    });
  }, 6 * 3600_000);

  pruneTimer.unref();

  const server = Bun.serve({
    port: env.KOVA_PORT,
    idleTimeout: 120,
    maxRequestBodySize: 128 * 1024 * 1024,
    fetch(req, srv) {
      const peer = srv.requestIP(req);

      return app.fetch(req, { remoteAddress: peer?.address });
    },
  });

  console.log(
    `[kova] Server listening on http://localhost:${server.port} (db: ${dbHandle.driver})`,
  );

  // Graceful shutdown: stop accepting requests, drain, WAL checkpoint & close SQLite
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(pruneTimer);
    console.log(`[kova] Received ${signal}, shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      console.error("[kova] Shutdown drain timeout exceeded, forcing exit.");
      process.exit(1);
    }, 10_000);

    forceTimer.unref();

    try {
      server.stop(false);
      clientPool.destroyAll();
      storageCache.clear();
      await dbHandle.close();
      console.log("[kova] Clean shutdown complete.");
      process.exit(0);
    } catch (err) {
      console.error("[kova] Error during shutdown:", err);
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[kova] Fatal startup error:", err);
  process.exit(1);
});
