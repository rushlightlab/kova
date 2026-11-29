import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { z } from "zod";
import { isSafeObjectKey } from "@kova/shared";
import type { ScopeEvaluator } from "../auth/rbac-check";
import { recordActivity } from "../audit/writer";
import type { StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import { upsertObjectIndexEntries } from "../search/indexer";
import type { S3ClientPool } from "../storage/client-pool";
import {
  DELETE_BATCH_SIZE,
  copyWithinConnection,
  errorMessage,
  FailureLog,
  forEachWithConcurrency,
  headOrNull,
  jobActorFields,
  listObjectPages,
  loadActorScope,
  loadJobConnection,
  scanPrefix,
} from "./object-job-support";
import type { JobHandler, JobJsonObject } from "./runner";

export const CROSS_COPY_JOB_TYPE = "cross-copy";

export const COPY_MODES = ["skip-existing", "overwrite", "newer-or-different"] as const;

export type CopyMode = (typeof COPY_MODES)[number];

const MIN_PART_BYTES = 8 * 1024 * 1024;
const MAX_PARTS = 9_000;

const safeKey = z.string().min(1).refine(isSafeObjectKey, "Invalid object key");

const optionalFolder = z
  .string()
  .refine((p) => p === "" || (p.endsWith("/") && isSafeObjectKey(p)), "Invalid folder path");

export const crossCopyParamsSchema = z
  .object({
    sourceConnectionId: z.string().min(1),
    sourceBucket: z.string().min(1),
    /** Folder the selection lives in; paths below it are kept under `destPrefix`. */
    sourceBase: optionalFolder.default(""),
    keys: z
      .array(safeKey)
      .max(DELETE_BATCH_SIZE * 10)
      .default([]),
    prefixes: z
      .array(safeKey.refine((p) => p.endsWith("/"), "Folder prefixes end with /"))
      .max(100)
      .default([]),
    destConnectionId: z.string().min(1),
    destBucket: z.string().min(1),
    destPrefix: optionalFolder.default(""),
    mode: z.enum(COPY_MODES).default("skip-existing"),
    estimatedTotal: z.number().int().min(0).nullable().default(null),
  })
  .superRefine((params, ctx) => {
    const message = invalidCopyReason(params);

    if (message) ctx.addIssue({ code: "custom", message });
  });

export type CrossCopyJobParams = z.infer<typeof crossCopyParamsSchema>;

export interface CopyTarget {
  sourceConnectionId: string;
  sourceBucket: string;
  sourceBase: string;
  keys: readonly string[];
  prefixes: readonly string[];
  destConnectionId: string;
  destBucket: string;
  destPrefix: string;
}

/** Destination key for a source key (or folder prefix) under the copy target. */
export function copyDestinationKey(target: CopyTarget, sourceKey: string): string {
  return target.destPrefix + sourceKey.slice(target.sourceBase.length);
}

/** Why a copy can't run (empty, outside the base folder, onto or into itself), or null. */
export function invalidCopyReason(target: CopyTarget): string | null {
  if (target.keys.length === 0 && target.prefixes.length === 0) return "Nothing to copy";

  for (const key of [...target.keys, ...target.prefixes]) {
    if (!key.startsWith(target.sourceBase)) return `${key} is outside ${target.sourceBase}`;
  }

  const samePlace =
    target.sourceConnectionId === target.destConnectionId &&
    target.sourceBucket === target.destBucket;

  if (!samePlace) return null;

  if (target.destPrefix === target.sourceBase) return "Choose a different destination folder";

  for (const prefix of target.prefixes) {
    if (copyDestinationKey(target, prefix).startsWith(prefix)) {
      return `Can't copy ${prefix} into itself`;
    }
  }

  return null;
}

export type CopyDecision = "copy" | "overwrite" | "skip";

/** What the copy does with one object, given the destination object (if any). */
export function decideCopy(
  mode: CopyMode,
  source: { size: number; lastModified: number | null },
  existing: { size: number | null; lastModified: number | null } | null,
): CopyDecision {
  if (!existing) return "copy";

  if (mode === "skip-existing") return "skip";

  if (
    mode === "newer-or-different" &&
    existing.size === source.size &&
    (source.lastModified ?? 0) <= (existing.lastModified ?? 0)
  ) {
    return "skip";
  }

  return "overwrite";
}

interface CopyEntry {
  key: string;
  size: number | null;
  lastModified: number | null;
}

interface CopiedObject {
  key: string;
  size: number;
  etag: string | null;
  lastModified: number | undefined;
}

/** Streams one object from the source client into a (multipart) upload on the destination. */
async function streamCopy(
  source: { client: S3Client; bucket: string; key: string },
  dest: { client: S3Client; bucket: string; key: string },
  signal: AbortSignal,
  onBytes: (loaded: number) => void,
): Promise<void> {
  const obj = await source.client.send(
    new GetObjectCommand({ Bucket: source.bucket, Key: source.key }),
    { abortSignal: signal },
  );

  if (!obj.Body) throw new Error("The source returned an empty body");

  const size = obj.ContentLength ?? 0;

  const upload = new Upload({
    client: dest.client,
    queueSize: 2,
    partSize: Math.max(MIN_PART_BYTES, Math.ceil(size / MAX_PARTS)),
    leavePartsOnError: false,
    params: {
      Bucket: dest.bucket,
      Key: dest.key,
      Body: obj.Body.transformToWebStream(),
      ContentType: obj.ContentType,
      CacheControl: obj.CacheControl,
      ContentDisposition: obj.ContentDisposition,
      ContentEncoding: obj.ContentEncoding,
      ContentLanguage: obj.ContentLanguage,
      Metadata: obj.Metadata,
    },
  });

  upload.on("httpUploadProgress", (p) => onBytes(p.loaded ?? 0));

  const onAbort = () => {
    void upload.abort().catch(() => undefined);
  };

  signal.addEventListener("abort", onAbort, { once: true });

  try {
    await upload.done();
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Copies objects or folders to another bucket, on the same or another
 * connection. Same-connection copies use server-side `CopyObject`; across
 * connections each object streams from `GetObject` into a multipart upload
 * (never buffered whole), keeping Content-Type, Cache-Control,
 * Content-Disposition and user metadata.
 */
export function createCrossCopyJobHandler(deps: {
  db: KovaDb;
  clientPool: S3ClientPool;
  cache: StorageCache;
}): JobHandler<CrossCopyJobParams> {
  const { db, clientPool, cache } = deps;

  return {
    type: CROSS_COPY_JOB_TYPE,
    paramsSchema: crossCopyParamsSchema,
    lockKey: (params) =>
      `copy:${params.destConnectionId}:${params.destBucket}:${params.destPrefix}`,
    run: async ({ jobId, params, actor, signal, reportProgress }) => {
      const sourceConn = await loadJobConnection(db, params.sourceConnectionId);
      const destConn = await loadJobConnection(db, params.destConnectionId);
      const scope: ScopeEvaluator = await loadActorScope(db, actor);
      const sourceClient = clientPool.getClient(sourceConn);
      const destClient = clientPool.getClient(destConn);
      const sameConnection = sourceConn.id === destConn.id;
      const failures = new FailureLog();
      const inFlight = new Map<string, number>();
      let copied = 0;
      let skipped = 0;
      let bytesCopied = 0;
      let bytesSkipped = 0;
      let outcome: "completed" | "cancelled" | "failed" = "completed";

      const detail = (): JobJsonObject => {
        let pending = 0;

        for (const loaded of inFlight.values()) pending += loaded;

        return {
          copied,
          skipped,
          bytesCopied,
          bytesSkipped,
          bytesTransferred: bytesCopied + pending,
          ...failures.toJson(),
        };
      };

      const progress = () => {
        const processed = copied + skipped + failures.count;

        const total =
          params.estimatedTotal === null ? null : Math.max(params.estimatedTotal, processed);

        reportProgress(processed, total, detail());
      };

      const canAt = (
        connectionId: string,
        bucket: string,
        key: string,
        permission: "objects:read" | "objects:upload" | "objects:edit",
      ) => scope.can({ connectionId, bucket, key, permission });

      const copyEntry = async (entry: CopyEntry, copiedBatch: CopiedObject[]) => {
        const destKey = copyDestinationKey(params, entry.key);

        if (
          !canAt(sourceConn.id, params.sourceBucket, entry.key, "objects:read") ||
          !canAt(destConn.id, params.destBucket, destKey, "objects:upload")
        ) {
          failures.add(entry.key, "Permission denied");

          return;
        }

        const canEdit = canAt(destConn.id, params.destBucket, destKey, "objects:edit");

        try {
          let size = entry.size;
          let lastModified = entry.lastModified;

          if (size === null) {
            const head = await headOrNull(sourceClient, params.sourceBucket, entry.key, signal);

            if (!head) {
              failures.add(entry.key, "The file no longer exists");

              return;
            }

            size = head.ContentLength ?? 0;
            lastModified = head.LastModified?.getTime() ?? null;
          }

          if (!(params.mode === "overwrite" && canEdit)) {
            const existing = await headOrNull(destClient, params.destBucket, destKey, signal);

            const decision = decideCopy(
              params.mode,
              { size, lastModified },
              existing
                ? {
                    size: existing.ContentLength ?? null,
                    lastModified: existing.LastModified?.getTime() ?? null,
                  }
                : null,
            );

            if (decision === "skip") {
              skipped++;
              bytesSkipped += size;

              return;
            }

            if (decision === "overwrite" && !canEdit) {
              failures.add(entry.key, "Replacing an existing file needs edit permission");

              return;
            }
          }

          if (sameConnection) {
            await copyWithinConnection(
              sourceClient,
              { bucket: params.sourceBucket, key: entry.key, size },
              { bucket: params.destBucket, key: destKey },
              signal,
            );
          } else {
            inFlight.set(entry.key, 0);

            await streamCopy(
              { client: sourceClient, bucket: params.sourceBucket, key: entry.key },
              { client: destClient, bucket: params.destBucket, key: destKey },
              signal,
              (loaded) => {
                inFlight.set(entry.key, loaded);
                progress();
              },
            );
          }

          const head = await headOrNull(destClient, params.destBucket, destKey, signal);

          if (!head || (head.ContentLength !== undefined && head.ContentLength !== size)) {
            failures.add(entry.key, "The copy could not be verified");

            return;
          }

          copied++;
          bytesCopied += size;
          copiedBatch.push({
            key: destKey,
            size,
            etag: head.ETag ?? null,
            lastModified: head.LastModified?.getTime(),
          });
        } catch (err) {
          if (!signal.aborted) failures.add(entry.key, errorMessage(err));
        } finally {
          inFlight.delete(entry.key);
          progress();
        }
      };

      const copyBatch = async (entries: CopyEntry[]) => {
        const copiedBatch: CopiedObject[] = [];

        await forEachWithConcurrency(entries, sameConnection ? 8 : 4, signal, (entry) =>
          copyEntry(entry, copiedBatch),
        );

        await upsertObjectIndexEntries(db, destConn.id, params.destBucket, copiedBatch);
        cache.invalidateBucketObjects(destConn.id, params.destBucket);
      };

      progress();

      try {
        for (let i = 0; i < params.keys.length; i += DELETE_BATCH_SIZE) {
          signal.throwIfAborted();

          await copyBatch(
            params.keys
              .slice(i, i + DELETE_BATCH_SIZE)
              .map((key) => ({ key, size: null, lastModified: null })),
          );
        }

        for (const prefix of params.prefixes) {
          for await (const page of listObjectPages(
            sourceClient,
            params.sourceBucket,
            prefix,
            signal,
          )) {
            signal.throwIfAborted();
            await copyBatch(page);
          }
        }

        signal.throwIfAborted();
      } catch (err) {
        outcome = signal.aborted ? "cancelled" : "failed";

        throw err;
      } finally {
        cache.invalidateBucketObjects(destConn.id, params.destBucket);

        await recordActivity(db, {
          category: "object",
          action: "object.copy",
          status: outcome === "failed" || (failures.count > 0 && copied === 0) ? "failed" : "ok",
          ...jobActorFields(actor),
          connectionId: sourceConn.id,
          connectionName: sourceConn.name,
          bucket: params.sourceBucket,
          key: params.prefixes[0] ?? params.keys[0] ?? null,
          metadata: {
            job_id: jobId,
            outcome,
            mode: params.mode,
            dest_connection_id: destConn.id,
            dest_connection_name: destConn.name,
            dest_bucket: params.destBucket,
            dest_prefix: params.destPrefix,
            copied_count: copied,
            skipped_count: skipped,
            failed_count: failures.count,
            bytes_copied: bytesCopied,
            failed_keys: failures.items.slice(0, 20).map((f) => f.key),
          },
        });
      }

      return detail();
    },
  };
}

export interface CopyPlanTotals {
  objects: number;
  bytes: number;
}

export interface CopyPlan {
  copy: CopyPlanTotals;
  /** Subset of `copy` that replaces an existing destination object. */
  overwrite: CopyPlanTotals;
  skip: CopyPlanTotals;
  scanned: number;
  /** True when the source had more objects than the dry run looks at. */
  truncated: boolean;
}

/**
 * Dry run for a copy: scans up to `maxObjects` source objects and compares them
 * with the destination (one listing per folder, HEAD for loose files).
 */
export async function planCrossCopy(
  clients: { source: S3Client; dest: S3Client },
  params: CrossCopyJobParams,
  maxObjects: number,
): Promise<CopyPlan> {
  const plan: CopyPlan = {
    copy: { objects: 0, bytes: 0 },
    overwrite: { objects: 0, bytes: 0 },
    skip: { objects: 0, bytes: 0 },
    scanned: 0,
    truncated: false,
  };

  const tally = (
    source: { size: number; lastModified: number | null },
    existing: { size: number | null; lastModified: number | null } | null,
  ) => {
    const decision = decideCopy(params.mode, source, existing);
    const totals = decision === "skip" ? plan.skip : plan.copy;

    totals.objects++;
    totals.bytes += source.size;

    if (decision === "overwrite") {
      plan.overwrite.objects++;
      plan.overwrite.bytes += source.size;
    }

    plan.scanned++;
  };

  const looseKeys = params.keys.slice(0, maxObjects);

  if (looseKeys.length < params.keys.length) plan.truncated = true;

  await forEachWithConcurrency(looseKeys, 8, undefined, async (key) => {
    const head = await headOrNull(clients.source, params.sourceBucket, key);

    if (!head) return;

    const existing = await headOrNull(
      clients.dest,
      params.destBucket,
      copyDestinationKey(params, key),
    );

    tally(
      { size: head.ContentLength ?? 0, lastModified: head.LastModified?.getTime() ?? null },
      existing
        ? {
            size: existing.ContentLength ?? null,
            lastModified: existing.LastModified?.getTime() ?? null,
          }
        : null,
    );
  });

  for (const prefix of params.prefixes) {
    const remaining = maxObjects - plan.scanned;

    if (remaining <= 0) {
      plan.truncated = true;
      break;
    }

    const source = await scanPrefix(clients.source, params.sourceBucket, prefix, {
      maxObjects: remaining,
      collect: true,
    });

    const destRoot = copyDestinationKey(params, prefix);

    const dest = await scanPrefix(clients.dest, params.destBucket, destRoot, {
      maxObjects: remaining * 2,
      collect: true,
    });

    const destByKey = new Map(dest.items.map((obj) => [obj.key, obj]));

    for (const obj of source.items) {
      const existing = destByKey.get(copyDestinationKey(params, obj.key)) ?? null;

      tally(obj, existing);
    }

    if (source.truncated || dest.truncated) plan.truncated = true;
  }

  return plan;
}
