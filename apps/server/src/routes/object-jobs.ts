import { Hono, type Context } from "hono";
import { z } from "zod";
import { isSafeObjectKey } from "@kova/shared";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { loadScopeEvaluator, type ScopeTarget } from "../auth/rbac-check";
import type { KovaDb } from "../db/client";
import { BULK_RENAME_JOB_TYPE, bulkRenameParamsSchema } from "../jobs/bulk-rename-job";
import {
  CROSS_COPY_JOB_TYPE,
  copyDestinationKey,
  crossCopyParamsSchema,
  planCrossCopy,
} from "../jobs/cross-copy-job";
import { loadJobConnection, scanPrefix, type ConnectionRow } from "../jobs/object-job-support";
import { PREFIX_DELETE_JOB_TYPE, prefixDeleteParamsSchema } from "../jobs/prefix-delete-job";
import { PREFIX_MOVE_JOB_TYPE, prefixMoveParamsSchema } from "../jobs/prefix-move-job";
import { JobConflictError, type JobJsonObject, type JobRunner } from "../jobs/runner";
import type { S3ClientPool } from "../storage/client-pool";
import { normalizeS3Error } from "../storage/errors";

/** Objects the delete/move confirmation counts before showing "≥ N". */
export const PREVIEW_MAX_OBJECTS = 10_000;

/** Files a folder can contribute to a bulk rename. */
export const LIST_MAX_OBJECTS = 5_000;

/** Source objects a copy dry run compares with the destination. */
export const COPY_PLAN_MAX_OBJECTS = 10_000;

const folderPrefix = z
  .string()
  .min(1)
  .refine((p) => p.endsWith("/") && isSafeObjectKey(p), "Invalid folder prefix");

const prefixesRequestSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  prefixes: z.array(folderPrefix).min(1).max(100),
});

type AppContext = Context<{ Variables: AppVariables }>;

function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Invalid request";
}

/**
 * Starts and previews long-running object operations (folder delete/move,
 * bulk rename, copy between connections). Every job is checked here with the
 * batch scope evaluator, then again by the job against the keys it expands to.
 */
export function createObjectJobsRoutes(deps: {
  db: KovaDb;
  clientPool: S3ClientPool;
  jobRunner: JobRunner;
}) {
  const { db, clientPool, jobRunner } = deps;
  const app = new Hono<{ Variables: AppVariables }>();

  async function readBody<T>(c: AppContext, schema: z.ZodType<T>) {
    const body = await c.req.json().catch(() => null);

    return schema.safeParse(body);
  }

  async function connectionOrNull(connectionId: string): Promise<ConnectionRow | null> {
    try {
      return await loadJobConnection(db, connectionId);
    } catch {
      return null;
    }
  }

  /** Every target must be allowed; returns the first denied one, or null. */
  async function firstDenied(c: AppContext, targets: ScopeTarget[]): Promise<ScopeTarget | null> {
    const scope = await loadScopeEvaluator(db, c.get("user")!);

    return targets.find((target) => !scope.can(target)) ?? null;
  }

  function forbidden(c: AppContext, denied: ScopeTarget) {
    const what = denied.permission.replace("objects:", "");
    const where = denied.key ? `${denied.bucket}/${denied.key}` : (denied.bucket ?? "this bucket");

    return c.json({ error: `You don't have ${what} access to ${where}`, code: "FORBIDDEN" }, 403);
  }

  async function enqueue(c: AppContext, type: string, params: JobJsonObject) {
    const user = c.get("user")!;

    try {
      const job = await jobRunner.enqueue({
        type,
        params,
        actor: { id: user.id, name: user.name, email: user.email, ipAddress: c.get("clientIp") },
      });

      return c.json({ job }, 202);
    } catch (err) {
      if (err instanceof JobConflictError) {
        const existing = await jobRunner.get(err.existingJobId);

        return c.json(
          { error: "The same operation is already running", code: err.code, job: existing },
          409,
        );
      }

      throw err;
    }
  }

  // Object count + bytes under folders for the delete/move confirmation (capped scan)
  app.post("/preview", requireAuth(), async (c) => {
    const parsed = await readBody(c, prefixesRequestSchema);

    if (!parsed.success)
      return c.json({ error: firstIssue(parsed.error), code: "VALIDATION_ERROR" }, 400);

    const { connectionId, bucket, prefixes } = parsed.data;

    const denied = await firstDenied(
      c,
      prefixes.map((key) => ({ connectionId, bucket, key, permission: "objects:read" as const })),
    );

    if (denied) return forbidden(c, denied);

    const conn = await connectionOrNull(connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    const client = clientPool.getClient(conn);
    let objects = 0;
    let bytes = 0;
    let truncated = false;

    try {
      for (const prefix of prefixes) {
        const remaining = PREVIEW_MAX_OBJECTS - objects;

        if (remaining <= 0) {
          truncated = true;
          break;
        }

        const scan = await scanPrefix(client, bucket, prefix, { maxObjects: remaining });

        objects += scan.objects;
        bytes += scan.bytes;

        if (scan.truncated) {
          truncated = true;
          break;
        }
      }
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }

    return c.json({ objects, bytes, truncated, limit: PREVIEW_MAX_OBJECTS });
  });

  // Every file under folders (capped), for bulk renaming a folder's contents
  app.post("/list", requireAuth(), async (c) => {
    const parsed = await readBody(c, prefixesRequestSchema);

    if (!parsed.success)
      return c.json({ error: firstIssue(parsed.error), code: "VALIDATION_ERROR" }, 400);

    const { connectionId, bucket, prefixes } = parsed.data;

    const denied = await firstDenied(
      c,
      prefixes.map((key) => ({ connectionId, bucket, key, permission: "objects:read" as const })),
    );

    if (denied) return forbidden(c, denied);

    const conn = await connectionOrNull(connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    const client = clientPool.getClient(conn);
    const objects: Array<{ key: string; size: number; lastModified: string | null }> = [];
    let truncated = false;

    try {
      for (const prefix of prefixes) {
        const scan = await scanPrefix(client, bucket, prefix, {
          maxObjects: LIST_MAX_OBJECTS - objects.length,
          collect: true,
        });

        for (const obj of scan.items) {
          objects.push({
            key: obj.key,
            size: obj.size,
            lastModified: obj.lastModified ? new Date(obj.lastModified).toISOString() : null,
          });
        }

        if (scan.truncated) {
          truncated = true;
          break;
        }
      }
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }

    return c.json({ objects, truncated, limit: LIST_MAX_OBJECTS });
  });

  // Recursive folder delete (plus loose files from the same selection) as a job
  app.post("/delete", requireAuth(), async (c) => {
    const parsed = await readBody(c, prefixDeleteParamsSchema);

    if (!parsed.success)
      return c.json({ error: firstIssue(parsed.error), code: "VALIDATION_ERROR" }, 400);

    const params = parsed.data;
    const { connectionId, bucket } = params;

    const denied = await firstDenied(
      c,
      [...params.prefixes, ...params.keys].map((key) => ({
        connectionId,
        bucket,
        key,
        permission: "objects:delete" as const,
      })),
    );

    if (denied) return forbidden(c, denied);

    if (!(await connectionOrNull(connectionId))) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    return enqueue(c, PREFIX_DELETE_JOB_TYPE, params);
  });

  // Recursive folder rename/move, also to another bucket of the same connection
  app.post("/move", requireAuth(), async (c) => {
    const parsed = await readBody(c, prefixMoveParamsSchema);

    if (!parsed.success)
      return c.json({ error: firstIssue(parsed.error), code: "VALIDATION_ERROR" }, 400);

    const params = parsed.data;
    const { connectionId, sourceBucket, destBucket } = params;
    const targets: ScopeTarget[] = [];

    for (const move of params.moves) {
      targets.push(
        { connectionId, bucket: sourceBucket, key: move.from, permission: "objects:read" },
        { connectionId, bucket: sourceBucket, key: move.from, permission: "objects:delete" },
        { connectionId, bucket: destBucket, key: move.to, permission: "objects:upload" },
      );

      if (params.onConflict === "overwrite") {
        targets.push({
          connectionId,
          bucket: destBucket,
          key: move.to,
          permission: "objects:edit",
        });
      }
    }

    const denied = await firstDenied(c, targets);

    if (denied) return forbidden(c, denied);

    if (!(await connectionOrNull(connectionId))) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    return enqueue(c, PREFIX_MOVE_JOB_TYPE, params);
  });

  // Bulk rename of explicit source → destination pairs
  app.post("/rename", requireAuth(), async (c) => {
    const parsed = await readBody(c, bulkRenameParamsSchema);

    if (!parsed.success)
      return c.json({ error: firstIssue(parsed.error), code: "VALIDATION_ERROR" }, 400);

    const params = parsed.data;
    const { connectionId, bucket } = params;
    const targets: ScopeTarget[] = [];

    for (const item of params.items) {
      targets.push(
        { connectionId, bucket, key: item.sourceKey, permission: "objects:read" },
        { connectionId, bucket, key: item.sourceKey, permission: "objects:delete" },
        { connectionId, bucket, key: item.destKey, permission: "objects:upload" },
      );

      if (params.onConflict === "overwrite") {
        targets.push({ connectionId, bucket, key: item.destKey, permission: "objects:edit" });
      }
    }

    const denied = await firstDenied(c, targets);

    if (denied) return forbidden(c, denied);

    if (!(await connectionOrNull(connectionId))) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    return enqueue(c, BULK_RENAME_JOB_TYPE, params);
  });

  function copyTargets(params: z.infer<typeof crossCopyParamsSchema>): ScopeTarget[] {
    const targets: ScopeTarget[] = [];

    for (const key of [...params.keys, ...params.prefixes]) {
      targets.push({
        connectionId: params.sourceConnectionId,
        bucket: params.sourceBucket,
        key,
        permission: "objects:read",
      });
    }

    for (const sourceKey of [...params.keys, ...params.prefixes]) {
      const key = copyDestinationKey(params, sourceKey);

      targets.push({
        connectionId: params.destConnectionId,
        bucket: params.destBucket,
        key,
        permission: "objects:upload",
      });

      if (params.mode !== "skip-existing") {
        targets.push({
          connectionId: params.destConnectionId,
          bucket: params.destBucket,
          key,
          permission: "objects:edit",
        });
      }
    }

    return targets;
  }

  async function copyConnections(params: z.infer<typeof crossCopyParamsSchema>) {
    const source = await connectionOrNull(params.sourceConnectionId);
    const dest = await connectionOrNull(params.destConnectionId);

    return source && dest ? { source, dest } : null;
  }

  // Dry run: how many objects/bytes a copy would copy, overwrite or skip
  app.post("/copy/plan", requireAuth(), async (c) => {
    const parsed = await readBody(c, crossCopyParamsSchema);

    if (!parsed.success)
      return c.json({ error: firstIssue(parsed.error), code: "VALIDATION_ERROR" }, 400);

    const params = parsed.data;
    const denied = await firstDenied(c, copyTargets(params));

    if (denied) return forbidden(c, denied);

    const conns = await copyConnections(params);

    if (!conns) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    try {
      const plan = await planCrossCopy(
        { source: clientPool.getClient(conns.source), dest: clientPool.getClient(conns.dest) },
        params,
        COPY_PLAN_MAX_OBJECTS,
      );

      return c.json({ plan, limit: COPY_PLAN_MAX_OBJECTS });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  // Copy objects/folders to another bucket or connection as a job
  app.post("/copy", requireAuth(), async (c) => {
    const parsed = await readBody(c, crossCopyParamsSchema);

    if (!parsed.success)
      return c.json({ error: firstIssue(parsed.error), code: "VALIDATION_ERROR" }, 400);

    const params = parsed.data;
    const denied = await firstDenied(c, copyTargets(params));

    if (denied) return forbidden(c, denied);

    if (!(await copyConnections(params))) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    return enqueue(c, CROSS_COPY_JOB_TYPE, params);
  });

  return app;
}
