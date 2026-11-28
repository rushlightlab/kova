import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { eq } from "drizzle-orm";
import { backupSettingsSchema, type BackupSettings } from "@kova/shared";
import type { DatabaseHandle, KovaDb } from "../db/client";
import { appSettings, connections } from "../db/schema";
import type { KovaEnv } from "../env";
import type { S3ClientPool } from "../storage/client-pool";

export const BACKUP_SETTINGS_KEY = "backup.settings";
export const BACKUP_LAST_SCHEDULED_KEY = "backup.last_scheduled_slot";

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  schedule: "daily",
  hourUtc: 3,
  retentionCount: 7,
  copyTarget: null,
};

const BACKUP_FILE_PATTERN = /^kova-\d{4}-\d{2}-\d{2}\.db$/;

export interface BackupFile {
  name: string;
  size: number;
  createdAt: number;
}

export interface BackupLocation {
  supported: boolean;
  directory: string | null;
  reason: string | null;
}

export function isBackupFileName(name: string): boolean {
  return BACKUP_FILE_PATTERN.test(name);
}

export function backupFileName(at: Date): string {
  return `kova-${at.toISOString().slice(0, 10)}.db`;
}

/**
 * Backups use `VACUUM INTO`, which needs a local SQLite file. The directory
 * defaults to `<db dir>/backups` (e.g. `/data/backups` in the container).
 */
export function resolveBackupLocation(
  env: KovaEnv,
  driver: DatabaseHandle["driver"],
): BackupLocation {
  if (driver !== "bun-sqlite") {
    return {
      supported: false,
      directory: null,
      reason:
        "Built-in backups need a local SQLite database; use your libSQL/Turso provider's backups.",
    };
  }

  if (env.KOVA_DB_PATH === ":memory:" && !env.KOVA_BACKUP_DIR) {
    return {
      supported: false,
      directory: null,
      reason: "In-memory databases cannot be backed up.",
    };
  }

  const directory = env.KOVA_BACKUP_DIR
    ? resolve(env.KOVA_BACKUP_DIR)
    : join(dirname(resolve(env.KOVA_DB_PATH)), "backups");

  return { supported: true, directory, reason: null };
}

export async function getBackupSettings(db: KovaDb): Promise<BackupSettings> {
  const [row] = await db
    .select({ valueJson: appSettings.valueJson })
    .from(appSettings)
    .where(eq(appSettings.key, BACKUP_SETTINGS_KEY))
    .limit(1);

  if (!row) return DEFAULT_BACKUP_SETTINGS;

  const parsed = backupSettingsSchema.safeParse(JSON.parse(row.valueJson));

  return parsed.success ? parsed.data : DEFAULT_BACKUP_SETTINGS;
}

export async function writeAppSetting(
  db: KovaDb,
  key: string,
  valueJson: string,
  updatedBy: string | null,
): Promise<void> {
  const now = Date.now();

  await db
    .insert(appSettings)
    .values({ key, valueJson, updatedBy, updatedAt: now })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { valueJson, updatedBy, updatedAt: now },
    });
}

export function listBackups(directory: string): BackupFile[] {
  if (!existsSync(directory)) return [];

  const files: BackupFile[] = [];

  for (const name of readdirSync(directory)) {
    if (!isBackupFileName(name)) continue;

    const stat = statSync(join(directory, name));

    if (stat.isFile()) files.push({ name, size: stat.size, createdAt: stat.mtimeMs });
  }

  return files.sort((a, b) => b.name.localeCompare(a.name));
}

/** Deletes the oldest backups beyond `keep`; returns the removed file names. */
export function pruneBackups(directory: string, keep: number): string[] {
  const removed: string[] = [];

  for (const file of listBackups(directory).slice(Math.max(keep, 1))) {
    rmSync(join(directory, file.name), { force: true });
    removed.push(file.name);
  }

  return removed;
}

/**
 * Writes a consistent snapshot with `VACUUM INTO` to a temp file, then
 * renames it to `kova-YYYY-MM-DD.db` (a second backup on the same day
 * replaces the first).
 */
export async function createDatabaseBackup(
  dbHandle: DatabaseHandle,
  directory: string,
  at: Date = new Date(),
): Promise<BackupFile & { path: string }> {
  mkdirSync(directory, { recursive: true });

  const name = backupFileName(at);
  const finalPath = join(directory, name);
  const tempPath = `${finalPath}.tmp`;

  rmSync(tempPath, { force: true });

  try {
    await dbHandle.execRaw(`VACUUM INTO '${tempPath.replace(/'/g, "''")}';`);
    renameSync(tempPath, finalPath);
  } catch (err) {
    rmSync(tempPath, { force: true });
    throw err;
  }

  const stat = statSync(finalPath);

  return { name, path: finalPath, size: stat.size, createdAt: stat.mtimeMs };
}

/** Uploads a backup file to `<bucket>/<prefix><name>` on a saved connection. */
export async function copyBackupToBucket(
  db: KovaDb,
  clientPool: S3ClientPool,
  backup: { name: string; path: string; size: number },
  target: NonNullable<BackupSettings["copyTarget"]>,
  signal?: AbortSignal,
): Promise<{ connectionName: string; key: string }> {
  const [conn] = await db
    .select()
    .from(connections)
    .where(eq(connections.id, target.connectionId))
    .limit(1);

  if (!conn) throw new Error("Backup copy target connection no longer exists");

  const key = `${target.prefix}${backup.name}`;
  const body = createReadStream(backup.path);

  try {
    await clientPool.getClient(conn).send(
      new PutObjectCommand({
        Bucket: target.bucket,
        Key: key,
        Body: body,
        ContentLength: backup.size,
        ContentType: "application/vnd.sqlite3",
      }),
      { abortSignal: signal },
    );
  } finally {
    body.destroy();
  }

  return { connectionName: conn.name, key };
}
