import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { backupSettingsSchema } from "@kova/shared";
import { recordActivity } from "../audit/writer";
import { requireAdmin, type AppVariables } from "../auth/middleware";
import type { StorageCache } from "../cache/storage-cache";
import type { DatabaseHandle } from "../db/client";
import { connections } from "../db/schema";
import type { KovaEnv } from "../env";
import { BACKUP_JOB_TYPE } from "../jobs/backup-job";
import { JobConflictError, type JobRunner } from "../jobs/runner";
import {
  BACKUP_SETTINGS_KEY,
  getBackupSettings,
  isBackupFileName,
  listBackups,
  resolveBackupLocation,
  writeAppSetting,
} from "../ops/backups";
import { countExpiredShares, purgeExpiredShares } from "../ops/maintenance";
import { nextBackupSlot } from "../ops/scheduler";
import {
  DEFAULT_MULTIPART_CLEANUP_HOURS,
  listBucketsForConnection,
  listIncompleteMultipartUploads,
} from "../storage/buckets";
import type { S3ClientPool } from "../storage/client-pool";
import { normalizeS3Error } from "../storage/errors";

const MAX_SCANNED_BUCKETS = 25;

export interface SystemRouteDeps {
  dbHandle: DatabaseHandle;
  env: KovaEnv;
  jobRunner: JobRunner;
  clientPool: S3ClientPool;
  cache: StorageCache;
}

interface MultipartBucketSummary {
  connectionId: string;
  connectionName: string;
  bucket: string;
  count: number;
  olderCount: number;
  totalSize: number;
  sizeComplete: boolean;
  error: string | null;
}

/**
 * Administration → System: database backups and storage cleanup (Admin only).
 */
export function createSystemRoutes(deps: SystemRouteDeps) {
  const { dbHandle, env, jobRunner, clientPool, cache } = deps;
  const db = dbHandle.db;
  const app = new Hono<{ Variables: AppVariables }>();

  app.use("*", requireAdmin());

  app.get("/backups", async (c) => {
    const location = resolveBackupLocation(env, dbHandle.driver);
    const settings = await getBackupSettings(db);
    const backups = location.directory ? listBackups(location.directory) : [];
    const [lastJob] = await jobRunner.list({ type: BACKUP_JOB_TYPE, limit: 1 });

    return c.json({
      supported: location.supported,
      reason: location.reason,
      directory: location.directory,
      settings,
      backups,
      latest: backups[0] ?? null,
      lastJob: lastJob ?? null,
      nextScheduledAt: location.supported ? nextBackupSlot(settings, Date.now()) : null,
    });
  });

  app.put("/backups/settings", async (c) => {
    const actor = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = backupSettingsSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        { error: "Invalid backup settings", code: "VALIDATION_ERROR", issues: parsed.error.issues },
        400,
      );
    }

    const settings = parsed.data;

    if (settings.copyTarget) {
      const [conn] = await db
        .select({ id: connections.id })
        .from(connections)
        .where(eq(connections.id, settings.copyTarget.connectionId))
        .limit(1);

      if (!conn) {
        return c.json({ error: "Backup target connection not found", code: "NOT_FOUND" }, 404);
      }
    }

    await writeAppSetting(db, BACKUP_SETTINGS_KEY, JSON.stringify(settings), actor.id);

    await recordActivity(db, {
      category: "connection",
      action: "settings.backups",
      actorType: "user",
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      ipAddress: c.get("clientIp"),
      connectionId: settings.copyTarget?.connectionId ?? null,
      bucket: settings.copyTarget?.bucket ?? null,
      metadata: {
        schedule: settings.schedule,
        hour_utc: settings.hourUtc,
        retention_count: settings.retentionCount,
        copy_enabled: Boolean(settings.copyTarget),
      },
    });

    return c.json({ settings });
  });

  // "Back up now" runs as a background job
  app.post("/backups", async (c) => {
    const actor = c.get("user")!;
    const location = resolveBackupLocation(env, dbHandle.driver);

    if (!location.supported) {
      return c.json({ error: location.reason, code: "BACKUPS_UNSUPPORTED" }, 409);
    }

    try {
      const job = await jobRunner.enqueue({
        type: BACKUP_JOB_TYPE,
        params: { trigger: "manual" },
        actor: { ...actor, ipAddress: c.get("clientIp") },
      });

      return c.json({ job }, 202);
    } catch (err) {
      if (err instanceof JobConflictError) {
        return c.json(
          {
            error: "A backup is already running",
            code: err.code,
            job: await jobRunner.get(err.existingJobId),
          },
          409,
        );
      }

      throw err;
    }
  });

  // Streams one backup file ("latest" or kova-YYYY-MM-DD.db)
  app.get("/backups/:name/download", async (c) => {
    const actor = c.get("user")!;
    const location = resolveBackupLocation(env, dbHandle.driver);
    const requested = c.req.param("name");

    if (!location.directory) {
      return c.json({ error: location.reason, code: "BACKUPS_UNSUPPORTED" }, 409);
    }

    const name = requested === "latest" ? listBackups(location.directory)[0]?.name : requested;

    if (!name || !isBackupFileName(name)) {
      return c.json({ error: "Backup not found", code: "NOT_FOUND" }, 404);
    }

    const path = join(location.directory, name);

    if (!existsSync(path)) {
      return c.json({ error: "Backup not found", code: "NOT_FOUND" }, 404);
    }

    await recordActivity(db, {
      category: "connection",
      action: "system.backup_download",
      actorType: "user",
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      ipAddress: c.get("clientIp"),
      metadata: { file: name },
    });

    return new Response(Bun.file(path).stream(), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.sqlite3",
        "Content-Length": String(statSync(path).size),
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  });

  app.get("/storage", async (c) => {
    return c.json({
      expiredShares: await countExpiredShares(db),
      multipartDefaultHours: DEFAULT_MULTIPART_CLEANUP_HOURS,
    });
  });

  app.post("/storage/shares/purge", async (c) => {
    const actor = c.get("user")!;
    const purged = await purgeExpiredShares(db, actor);

    return c.json({ purged });
  });

  // Unfinished multipart uploads across connections (first 25 buckets)
  app.get("/storage/multipart", async (c) => {
    const hoursRaw = Number.parseFloat(c.req.query("olderThanHours") ?? "");

    const olderThanHours =
      Number.isFinite(hoursRaw) && hoursRaw >= 0 ? hoursRaw : DEFAULT_MULTIPART_CLEANUP_HOURS;

    const rows = await db.select().from(connections);
    const buckets: MultipartBucketSummary[] = [];
    let truncated = false;

    for (const conn of rows) {
      if (buckets.length >= MAX_SCANNED_BUCKETS) {
        truncated = true;
        break;
      }

      let names: string[];

      try {
        names = (await listBucketsForConnection(conn, clientPool, cache)).map((b) => b.name);
      } catch (err) {
        buckets.push({
          connectionId: conn.id,
          connectionName: conn.name,
          bucket: "",
          count: 0,
          olderCount: 0,
          totalSize: 0,
          sizeComplete: true,
          error: normalizeS3Error(err).message,
        });
        continue;
      }

      for (const bucket of names) {
        if (buckets.length >= MAX_SCANNED_BUCKETS) {
          truncated = true;
          break;
        }

        try {
          const summary = await listIncompleteMultipartUploads(conn, clientPool, bucket, {
            olderThanHours,
            maxUploads: 500,
            sizeLimit: 20,
          });

          buckets.push({
            connectionId: conn.id,
            connectionName: conn.name,
            bucket,
            count: summary.count,
            olderCount: summary.olderCount,
            totalSize: summary.totalSize,
            sizeComplete: summary.sizeComplete,
            error: null,
          });
        } catch (err) {
          buckets.push({
            connectionId: conn.id,
            connectionName: conn.name,
            bucket,
            count: 0,
            olderCount: 0,
            totalSize: 0,
            sizeComplete: true,
            error: normalizeS3Error(err).message,
          });
        }
      }
    }

    return c.json({ olderThanHours, buckets, truncated });
  });

  return app;
}
