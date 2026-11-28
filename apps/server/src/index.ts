import { createApp } from "./app";
import { pruneExpiredActivityLogs } from "./audit/policy";
import { seedAdminFromEnvIfNeeded } from "./auth/bootstrap";
import { createAuth } from "./auth/index";
import { StorageCache } from "./cache/storage-cache";
import { createSecretCrypto } from "./crypto/aes";
import { createDatabase } from "./db/client";
import { runAutoMigrations } from "./db/migrate";
import { getEnv } from "./env";
import { JobRunner } from "./jobs/runner";
import { createMaintenanceScheduler } from "./ops/scheduler";
import { S3ClientPool } from "./storage/client-pool";

async function main() {
  const startedAtMs = Date.now();
  const env = getEnv();
  const dbHandle = createDatabase(env);

  await runAutoMigrations(dbHandle);

  const crypto = createSecretCrypto(env.KOVA_ENCRYPTION_KEY, env.KOVA_ENCRYPTION_KEY_PREVIOUS);
  const clientPool = new S3ClientPool(crypto);
  const storageCache = new StorageCache();

  const auth = createAuth(dbHandle.db, env);
  const seeded = await seedAdminFromEnvIfNeeded(dbHandle.db, auth, env);

  if (seeded) {
    console.log(`[kova] Bootstrapped initial Admin account (${env.KOVA_ADMIN_EMAIL})`);
  }

  const jobRunner = new JobRunner(dbHandle.db);
  const interruptedJobs = await jobRunner.recoverInterrupted();

  if (interruptedJobs > 0) {
    console.warn(`[kova] Marked ${interruptedJobs} interrupted background job(s) as failed`);
  }

  const app = createApp({
    env,
    dbHandle,
    auth,
    crypto,
    clientPool,
    storageCache,
    startedAtMs,
    jobRunner,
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

  // Scheduled SQLite backups and expired share purge
  const maintenance = createMaintenanceScheduler({ dbHandle, env, jobRunner });
  maintenance.start();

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
    maintenance.stop();
    console.log(`[kova] Received ${signal}, shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      console.error("[kova] Shutdown drain timeout exceeded, forcing exit.");
      process.exit(1);
    }, 10_000);

    forceTimer.unref();

    try {
      server.stop(false);
      await jobRunner.stop();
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
