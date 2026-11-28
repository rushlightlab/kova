import { z } from "zod";
import { recordActivity } from "../audit/writer";
import type { DatabaseHandle } from "../db/client";
import type { KovaEnv } from "../env";
import {
  copyBackupToBucket,
  createDatabaseBackup,
  getBackupSettings,
  pruneBackups,
  resolveBackupLocation,
} from "../ops/backups";
import type { S3ClientPool } from "../storage/client-pool";
import type { JobHandler, JobJsonObject } from "./runner";

export const BACKUP_JOB_TYPE = "system.backup";

const backupParamsSchema = z.object({
  trigger: z.enum(["manual", "scheduled"]).default("manual"),
});

export type BackupJobParams = z.infer<typeof backupParamsSchema>;

/**
 * SQLite `VACUUM INTO` backup, retention pruning and the optional copy to
 * a connection/bucket/prefix. Only one backup job runs at a time.
 */
export function createBackupJobHandler(deps: {
  dbHandle: DatabaseHandle;
  env: KovaEnv;
  clientPool: S3ClientPool;
}): JobHandler<BackupJobParams> {
  const { dbHandle, env, clientPool } = deps;
  const db = dbHandle.db;

  return {
    type: BACKUP_JOB_TYPE,
    paramsSchema: backupParamsSchema,
    lockKey: () => BACKUP_JOB_TYPE,
    run: async ({ params, actor, signal, reportProgress }) => {
      const location = resolveBackupLocation(env, dbHandle.driver);

      if (!location.supported || !location.directory) {
        throw new Error(location.reason ?? "Backups are not supported for this database");
      }

      const settings = await getBackupSettings(db);
      const steps = settings.copyTarget ? 3 : 2;
      reportProgress(0, steps);

      const backup = await createDatabaseBackup(dbHandle, location.directory);
      reportProgress(1, steps);

      const pruned = pruneBackups(location.directory, settings.retentionCount);
      reportProgress(2, steps);

      let copiedTo: string | null = null;
      let copyError: string | null = null;

      if (settings.copyTarget) {
        signal.throwIfAborted();

        try {
          const copied = await copyBackupToBucket(
            db,
            clientPool,
            backup,
            settings.copyTarget,
            signal,
          );

          copiedTo = `${copied.connectionName}/${settings.copyTarget.bucket}/${copied.key}`;
        } catch (err) {
          copyError = err instanceof Error ? err.message : String(err);
        }

        reportProgress(3, steps);
      }

      await recordActivity(db, {
        category: "connection",
        action: "system.backup",
        status: copyError ? "failed" : "ok",
        actorType: actor ? "user" : "system",
        actorId: actor?.id ?? null,
        actorName: actor?.name ?? "Kova",
        actorEmail: actor?.email ?? null,
        ipAddress: actor?.ipAddress ?? null,
        metadata: {
          trigger: params.trigger,
          file: backup.name,
          size: backup.size,
          pruned: pruned.length,
          copied_to: copiedTo,
          copy_error: copyError,
        },
      });

      const result: JobJsonObject = {
        name: backup.name,
        size: backup.size,
        pruned,
        copiedTo,
        copyError,
      };

      return result;
    },
  };
}
