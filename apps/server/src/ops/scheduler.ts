import type { BackupSettings } from "@kova/shared";
import { eq } from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
import { appSettings } from "../db/schema";
import type { KovaEnv } from "../env";
import { BACKUP_JOB_TYPE } from "../jobs/backup-job";
import { JobConflictError, type JobRunner } from "../jobs/runner";
import {
  BACKUP_LAST_SCHEDULED_KEY,
  getBackupSettings,
  resolveBackupLocation,
  writeAppSetting,
} from "./backups";
import { purgeExpiredShares } from "./maintenance";

const DAY_MS = 24 * 3600_000;

/**
 * Most recent scheduled backup time at or before `now` (UTC). Daily backups
 * run every day at `hourUtc`; weekly backups run on Sundays at `hourUtc`.
 */
export function latestBackupSlot(settings: BackupSettings, now: number): number | null {
  if (settings.schedule === "off") return null;

  const at = new Date(now);
  let slot = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), settings.hourUtc);

  if (slot > now) slot -= DAY_MS;

  if (settings.schedule === "weekly") {
    slot -= new Date(slot).getUTCDay() * DAY_MS;
  }

  return slot;
}

export function nextBackupSlot(settings: BackupSettings, now: number): number | null {
  const latest = latestBackupSlot(settings, now);

  if (latest === null) return null;

  return latest + (settings.schedule === "weekly" ? 7 * DAY_MS : DAY_MS);
}

export interface MaintenanceSchedulerDeps {
  dbHandle: DatabaseHandle;
  env: KovaEnv;
  jobRunner: JobRunner;
  intervalMs?: number;
  sharePurgeIntervalMs?: number;
}

export interface MaintenanceScheduler {
  tick: (now?: number) => Promise<void>;
  start: () => void;
  stop: () => void;
}

/**
 * Minute-level maintenance loop: enqueues the scheduled SQLite backup when its
 * slot passes (catching up once after downtime) and purges expired share links.
 */
export function createMaintenanceScheduler(deps: MaintenanceSchedulerDeps): MaintenanceScheduler {
  const { dbHandle, env, jobRunner } = deps;
  const db = dbHandle.db;
  const sharePurgeIntervalMs = deps.sharePurgeIntervalMs ?? 3600_000;
  let lastSharePurgeAt = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;

  async function maybeBackup(now: number): Promise<void> {
    if (!resolveBackupLocation(env, dbHandle.driver).supported) return;

    const settings = await getBackupSettings(db);
    const slot = latestBackupSlot(settings, now);

    if (slot === null) return;

    const [row] = await db
      .select({ valueJson: appSettings.valueJson })
      .from(appSettings)
      .where(eq(appSettings.key, BACKUP_LAST_SCHEDULED_KEY))
      .limit(1);

    const lastSlot = row ? Number(JSON.parse(row.valueJson)) : 0;

    if (slot <= lastSlot) return;

    await writeAppSetting(db, BACKUP_LAST_SCHEDULED_KEY, JSON.stringify(slot), null);

    try {
      await jobRunner.enqueue({
        type: BACKUP_JOB_TYPE,
        params: { trigger: "scheduled" },
        actor: null,
      });
    } catch (err) {
      if (!(err instanceof JobConflictError)) throw err;
    }
  }

  async function tick(now = Date.now()): Promise<void> {
    if (ticking) return;

    ticking = true;

    try {
      await maybeBackup(now).catch((err) => {
        console.error("[kova] Scheduled backup check failed:", err);
      });

      if (now - lastSharePurgeAt >= sharePurgeIntervalMs) {
        lastSharePurgeAt = now;
        await purgeExpiredShares(db, null, now).catch((err) => {
          console.error("[kova] Expired share purge failed:", err);
        });
      }
    } finally {
      ticking = false;
    }
  }

  return {
    tick,
    start: () => {
      if (timer) return;

      void tick();
      timer = setInterval(() => void tick(), deps.intervalMs ?? 60_000);
      timer.unref();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
