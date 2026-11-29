import {
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  AbortMultipartUploadCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  UploadPartCopyCommand,
  type HeadObjectCommandOutput,
  type S3Client,
  type _Object,
} from "@aws-sdk/client-s3";
import { eq } from "drizzle-orm";
import { loadScopeEvaluator, type ScopeEvaluator } from "../auth/rbac-check";
import type { ActivityEventInput } from "../audit/writer";
import type { KovaDb } from "../db/client";
import { connections, user as userTable } from "../db/schema";
import { deleteObjectIndexEntries, upsertObjectIndexEntries } from "../search/indexer";
import { retargetFileShares } from "../shares/retarget";
import { isNotFoundError, normalizeS3Error } from "../storage/errors";
import type { JobActor, JobJsonObject } from "./runner";

/** Failed keys kept in a job result; counts stay exact beyond this. */
export const MAX_REPORTED_FAILURES = 100;

/** S3 `DeleteObjects` accepts at most 1,000 keys per request. */
export const DELETE_BATCH_SIZE = 1000;

/** `CopyObject` is limited to 5 GiB; larger objects use multipart `UploadPartCopy`. */
const MAX_SINGLE_COPY_BYTES = 5 * 1024 * 1024 * 1024;
const MULTIPART_COPY_PART_BYTES = 512 * 1024 * 1024;

export type ConnectionRow = typeof connections.$inferSelect;

export interface ObjectFailure {
  key: string;
  message: string;
}

/** Collects per-key failures with an exact count and a capped list of examples. */
export class FailureLog {
  count = 0;
  readonly items: ObjectFailure[] = [];

  add(key: string, message: string): void {
    this.count++;

    if (this.items.length < MAX_REPORTED_FAILURES) this.items.push({ key, message });
  }

  toJson(): JobJsonObject {
    return {
      failed: this.count,
      failures: this.items.map((f) => ({ key: f.key, message: f.message })),
      failuresTruncated: this.count > this.items.length,
    };
  }
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary error formatter
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return normalizeS3Error(err).message;

  return String(err ?? "Unknown error");
}

export function parentPrefixOf(key: string): string {
  const trimmed = key.endsWith("/") ? key.slice(0, -1) : key;
  const idx = trimmed.lastIndexOf("/");

  return idx === -1 ? "" : trimmed.slice(0, idx + 1);
}

export function encodeCopySource(bucket: string, key: string): string {
  return `${encodeURIComponent(bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

export async function loadJobConnection(db: KovaDb, connectionId: string): Promise<ConnectionRow> {
  const [conn] = await db
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .limit(1);

  if (!conn) throw new Error("Connection no longer exists");

  return conn;
}

/**
 * The actor's scope rules, loaded once when the job starts so access revoked
 * after queueing still applies. System jobs (no actor) are unrestricted.
 */
export async function loadActorScope(
  db: KovaDb,
  actor: JobActor | null,
  connectionId?: string,
): Promise<ScopeEvaluator> {
  if (!actor) return loadScopeEvaluator(db, { id: "system", role: "admin" }, connectionId);

  const [row] = await db
    .select({ role: userTable.role, disabled: userTable.disabled })
    .from(userTable)
    .where(eq(userTable.id, actor.id))
    .limit(1);

  if (!row || row.disabled)
    throw new Error("The account that started this job is no longer active");

  return loadScopeEvaluator(db, { id: actor.id, role: row.role }, connectionId);
}

/** Audit actor fields for an event recorded on behalf of a job's actor. */
export function jobActorFields(
  actor: JobActor | null,
): Pick<ActivityEventInput, "actorType" | "actorId" | "actorName" | "actorEmail" | "ipAddress"> {
  return {
    actorType: actor ? "user" : "system",
    actorId: actor?.id ?? null,
    actorName: actor?.name ?? "Kova",
    actorEmail: actor?.email ?? null,
    ipAddress: actor?.ipAddress ?? null,
  };
}

export interface ListedObject {
  key: string;
  size: number;
  etag: string | null;
  lastModified: number | null;
}

function toListedObject(obj: _Object): ListedObject | null {
  if (!obj.Key) return null;

  return {
    key: obj.Key,
    size: obj.Size ?? 0,
    etag: obj.ETag ?? null,
    lastModified: obj.LastModified?.getTime() ?? null,
  };
}

/** Paginates `ListObjectsV2` (no delimiter) under `prefix`, one 1,000-key page at a time. */
export async function* listObjectPages(
  client: S3Client,
  bucket: string,
  prefix: string,
  signal?: AbortSignal,
): AsyncGenerator<ListedObject[]> {
  let token: string | undefined;

  do {
    signal?.throwIfAborted();

    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix || undefined,
        MaxKeys: 1000,
        ContinuationToken: token,
      }),
      { abortSignal: signal },
    );

    const page: ListedObject[] = [];

    for (const obj of res.Contents ?? []) {
      const listed = toListedObject(obj);

      if (listed) page.push(listed);
    }

    yield page;

    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
}

export interface PrefixScan {
  objects: number;
  bytes: number;
  /** True when the scan stopped at `maxObjects` before reaching the end. */
  truncated: boolean;
  items: ListedObject[];
}

/** Counts (and optionally collects) objects under a prefix, stopping after `maxObjects`. */
export async function scanPrefix(
  client: S3Client,
  bucket: string,
  prefix: string,
  options: { maxObjects: number; collect?: boolean; signal?: AbortSignal },
): Promise<PrefixScan> {
  const scan: PrefixScan = { objects: 0, bytes: 0, truncated: false, items: [] };

  for await (const page of listObjectPages(client, bucket, prefix, options.signal)) {
    for (const obj of page) {
      if (scan.objects >= options.maxObjects) {
        scan.truncated = true;

        return scan;
      }

      scan.objects++;
      scan.bytes += obj.size;

      if (options.collect) scan.items.push(obj);
    }
  }

  return scan;
}

/** Runs `fn` over `items` with at most `limit` in flight; stops starting new work once aborted. */
export async function forEachWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal | undefined,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;

  const worker = async () => {
    while (next < items.length && !signal?.aborted) {
      const item = items[next++]!;
      await fn(item);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export interface DeleteBatchResult {
  deleted: string[];
  failures: ObjectFailure[];
}

/** One `DeleteObjects` call; a failed request marks every key in the batch as failed. */
export async function deleteKeyBatch(
  client: S3Client,
  bucket: string,
  keys: readonly string[],
): Promise<DeleteBatchResult> {
  const result: DeleteBatchResult = { deleted: [], failures: [] };

  if (keys.length === 0) return result;

  try {
    const res = await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: false },
      }),
    );

    for (const d of res.Deleted ?? []) {
      if (d.Key) result.deleted.push(d.Key);
    }

    for (const e of res.Errors ?? []) {
      result.failures.push({
        key: e.Key ?? "unknown",
        message: e.Message ?? e.Code ?? "Delete failed",
      });
    }
  } catch (err) {
    const message = errorMessage(err);

    for (const key of keys) result.failures.push({ key, message });
  }

  return result;
}

/** HEAD that resolves `null` for a missing object and rethrows anything else. */
export async function headOrNull(
  client: S3Client,
  bucket: string,
  key: string,
  signal?: AbortSignal,
): Promise<HeadObjectCommandOutput | null> {
  try {
    return await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), {
      abortSignal: signal,
    });
  } catch (err) {
    if (isNotFoundError(err)) return null;

    throw err;
  }
}

async function multipartCopy(
  client: S3Client,
  source: { bucket: string; key: string; size: number },
  dest: { bucket: string; key: string },
  signal?: AbortSignal,
): Promise<void> {
  // Multipart copies don't carry metadata over, so read and re-apply it
  const head = await client.send(
    new HeadObjectCommand({ Bucket: source.bucket, Key: source.key }),
    { abortSignal: signal },
  );

  const created = await client.send(
    new CreateMultipartUploadCommand({
      Bucket: dest.bucket,
      Key: dest.key,
      ContentType: head.ContentType,
      CacheControl: head.CacheControl,
      ContentDisposition: head.ContentDisposition,
      ContentEncoding: head.ContentEncoding,
      ContentLanguage: head.ContentLanguage,
      Metadata: head.Metadata,
    }),
  );

  const uploadId = created.UploadId;

  if (!uploadId) throw new Error("Provider did not return a multipart upload id");

  try {
    const parts: Array<{ ETag: string | undefined; PartNumber: number }> = [];

    for (let start = 0, part = 1; start < source.size; start += MULTIPART_COPY_PART_BYTES, part++) {
      signal?.throwIfAborted();

      const end = Math.min(start + MULTIPART_COPY_PART_BYTES, source.size) - 1;

      const res = await client.send(
        new UploadPartCopyCommand({
          Bucket: dest.bucket,
          Key: dest.key,
          UploadId: uploadId,
          PartNumber: part,
          CopySource: encodeCopySource(source.bucket, source.key),
          CopySourceRange: `bytes=${start}-${end}`,
        }),
        { abortSignal: signal },
      );

      parts.push({ ETag: res.CopyPartResult?.ETag, PartNumber: part });
    }

    await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: dest.bucket,
        Key: dest.key,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts },
      }),
    );
  } catch (err) {
    await client
      .send(
        new AbortMultipartUploadCommand({ Bucket: dest.bucket, Key: dest.key, UploadId: uploadId }),
      )
      .catch(() => undefined);

    throw err;
  }
}

/**
 * Server-side copy inside one connection (any bucket it can reach). `CopyObject`
 * keeps Content-Type, Cache-Control, Content-Disposition and user metadata;
 * objects over 5 GiB are copied in parts with their metadata re-applied.
 */
export async function copyWithinConnection(
  client: S3Client,
  source: { bucket: string; key: string; size: number },
  dest: { bucket: string; key: string },
  signal?: AbortSignal,
): Promise<void> {
  if (source.size > MAX_SINGLE_COPY_BYTES) {
    await multipartCopy(client, source, dest, signal);

    return;
  }

  await client.send(
    new CopyObjectCommand({
      Bucket: dest.bucket,
      Key: dest.key,
      CopySource: encodeCopySource(source.bucket, source.key),
      MetadataDirective: "COPY",
    }),
    { abortSignal: signal },
  );
}

export type MoveConflictMode = "skip" | "overwrite" | "fail";

export interface MovePair {
  sourceKey: string;
  destKey: string;
  /** Known from a listing; `null` makes the move HEAD the source first. */
  size: number | null;
}

export interface MoveContext {
  db: KovaDb;
  client: S3Client;
  scope: ScopeEvaluator;
  connectionId: string;
  sourceBucket: string;
  destBucket: string;
  onConflict: MoveConflictMode;
  signal: AbortSignal;
  concurrency?: number;
}

export interface MoveTally {
  moved: number;
  skipped: number;
  bytes: number;
  /** Share links retargeted to follow moved files and folders. */
  updatedShares: number;
  failures: FailureLog;
}

export function createMoveTally(): MoveTally {
  return { moved: 0, skipped: 0, bytes: 0, updatedShares: 0, failures: new FailureLog() };
}

interface VerifiedCopy {
  sourceKey: string;
  destKey: string;
  size: number;
  etag: string | null;
  lastModified: number | undefined;
}

/**
 * Safe move of one batch (≤1,000 pairs): CopyObject → HeadObject verify for each
 * pair (bounded concurrency), then one `DeleteObjects` for the verified sources.
 * A source is only deleted once its copy is confirmed; skipped and failed pairs
 * leave the source untouched. Updates the search index for both sides and points
 * file share links of moved objects at their new keys.
 */
export async function moveObjectBatch(
  ctx: MoveContext,
  pairs: readonly MovePair[],
  tally: MoveTally,
): Promise<void> {
  const { client, scope, connectionId, sourceBucket, destBucket, signal } = ctx;
  const verified: VerifiedCopy[] = [];

  await forEachWithConcurrency(pairs, ctx.concurrency ?? 8, signal, async (pair) => {
    const { sourceKey, destKey } = pair;

    const sourceAllowed =
      scope.can({
        connectionId,
        bucket: sourceBucket,
        key: sourceKey,
        permission: "objects:read",
      }) &&
      scope.can({
        connectionId,
        bucket: sourceBucket,
        key: sourceKey,
        permission: "objects:delete",
      });

    if (
      !sourceAllowed ||
      !scope.can({ connectionId, bucket: destBucket, key: destKey, permission: "objects:upload" })
    ) {
      tally.failures.add(sourceKey, "Permission denied");

      return;
    }

    const canEditDest = scope.can({
      connectionId,
      bucket: destBucket,
      key: destKey,
      permission: "objects:edit",
    });

    try {
      if (!(ctx.onConflict === "overwrite" && canEditDest)) {
        const existing = await headOrNull(client, destBucket, destKey, signal);

        if (existing) {
          if (ctx.onConflict === "skip") {
            tally.skipped++;

            return;
          }

          tally.failures.add(
            sourceKey,
            ctx.onConflict === "overwrite"
              ? "Replacing an existing file needs edit permission"
              : `A file already exists at ${destKey}`,
          );

          return;
        }
      }

      let size = pair.size;

      if (size === null) {
        const sourceHead = await headOrNull(client, sourceBucket, sourceKey, signal);

        if (!sourceHead) {
          tally.failures.add(sourceKey, "The file no longer exists");

          return;
        }

        size = sourceHead.ContentLength ?? 0;
      }

      await copyWithinConnection(
        client,
        { bucket: sourceBucket, key: sourceKey, size },
        { bucket: destBucket, key: destKey },
        signal,
      );

      // Verify the destination before the source is deleted
      const head = await headOrNull(client, destBucket, destKey, signal);

      if (!head || (head.ContentLength !== undefined && head.ContentLength !== size)) {
        tally.failures.add(sourceKey, "The copy could not be verified, so the original was kept");

        return;
      }

      verified.push({
        sourceKey,
        destKey,
        size,
        etag: head.ETag ?? null,
        lastModified: head.LastModified?.getTime(),
      });
    } catch (err) {
      // An aborted job simply stops; unfinished pairs are not failures
      if (!signal.aborted) tally.failures.add(sourceKey, errorMessage(err));
    }
  });

  if (verified.length === 0) return;

  await upsertObjectIndexEntries(
    ctx.db,
    connectionId,
    destBucket,
    verified.map((v) => ({
      key: v.destKey,
      size: v.size,
      etag: v.etag,
      lastModified: v.lastModified,
    })),
  );

  const deletion = await deleteKeyBatch(
    client,
    sourceBucket,
    verified.map((v) => v.sourceKey),
  );

  const deletedSet = new Set(deletion.deleted);

  for (const failure of deletion.failures) {
    tally.failures.add(
      failure.key,
      `Copied, but the original could not be deleted: ${failure.message}`,
    );
  }

  const moved = verified.filter((v) => deletedSet.has(v.sourceKey));

  for (const v of moved) {
    tally.moved++;
    tally.bytes += v.size;
  }

  await deleteObjectIndexEntries(ctx.db, connectionId, sourceBucket, deletion.deleted);

  tally.updatedShares += await retargetFileShares(
    ctx.db,
    { connectionId, sourceBucket, destBucket },
    moved.map((v) => ({ from: v.sourceKey, to: v.destKey })),
  );
}
