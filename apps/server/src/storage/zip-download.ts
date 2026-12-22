import { HeadObjectCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { isSafeObjectKey, sanitizeDispositionFilename } from "@kova/shared";
import type { ScopeEvaluator } from "../auth/rbac-check";
import { isNotFoundError } from "./errors";
import { createZipStream, type ZipStreamEntry } from "./zip-stream";

/** Explicit file keys accepted in one ZIP request. */
export const ZIP_MAX_KEYS = 2_000;

/** Folder prefixes (or the whole bucket, `""`) accepted in one ZIP request. */
export const ZIP_MAX_PREFIXES = 100;

/** Above this file cap (with no byte cap), pre-flight checks only the first page per prefix. */
export const PREFLIGHT_FULL_SCAN_MAX_FILES = 10_000;

/** Default cap on files in one authenticated ZIP; override with `KOVA_ZIP_MAX_FILES`. */
export const DEFAULT_ZIP_MAX_FILES = 100_000;

/** Default cap on bytes in one authenticated ZIP (0 = no cap); override with `KOVA_ZIP_MAX_BYTES`. */
export const DEFAULT_ZIP_MAX_BYTES = 0;

const PREFIX_LIST_CONCURRENCY = 4;

export interface ZipLimits {
  maxFiles: number;
  maxBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxFiles: DEFAULT_ZIP_MAX_FILES,
  maxBytes: DEFAULT_ZIP_MAX_BYTES,
};

/** A folder prefix is either the bucket root (`""`) or a safe, slash-terminated prefix. */
export function isZipFolderPrefix(prefix: string): boolean {
  return prefix === "" || (prefix.endsWith("/") && isSafeObjectKey(prefix));
}

const folderPrefixSchema = z
  .string()
  .refine(isZipFolderPrefix, "Folder prefixes must be safe keys ending with /");

/** Body of `POST /api/objects/zip` and `POST /api/objects/zip-link`. */
export const zipDownloadSchema = z
  .object({
    connectionId: z.string().min(1),
    bucket: z.string().min(1),
    keys: z.array(z.string().min(1)).max(ZIP_MAX_KEYS).default([]),
    prefixes: z.array(folderPrefixSchema).max(ZIP_MAX_PREFIXES).default([]),
    basePrefix: folderPrefixSchema.default(""),
    filename: z.string().max(255).default("kova-download.zip"),
  })
  .refine((body) => body.keys.length + body.prefixes.length > 0, {
    message: "Select at least one file or folder to download",
    path: ["keys"],
  });

export type ZipDownloadRequest = z.infer<typeof zipDownloadSchema>;

export interface ZipDenial {
  status: ContentfulStatusCode;
  error: string;
  code: string;
}

export interface ZipSelection {
  keys: string[];
  prefixes: string[];
}

/** What the user picked, recorded in the activity log. */
export type ZipSelectionKind = "files" | "folders" | "bucket" | "selection";

export interface ActiveZipLimiterOptions {
  maxPerUser?: number;
  maxGlobal?: number;
}

/** Limits concurrent active ZIP streams per user and across the whole server. */
export class ActiveZipLimiter {
  private readonly maxPerUser: number;
  private readonly maxGlobal: number;
  private readonly perUser = new Map<string, number>();
  private global = 0;

  constructor(options: ActiveZipLimiterOptions = {}) {
    this.maxPerUser = options.maxPerUser ?? 3;
    this.maxGlobal = options.maxGlobal ?? 12;
  }

  hasCapacity(userId: string): boolean {
    if (this.global >= this.maxGlobal) return false;

    return (this.perUser.get(userId) ?? 0) < this.maxPerUser;
  }

  acquire(userId: string): (() => void) | null {
    if (!this.hasCapacity(userId)) return null;

    this.global++;
    this.perUser.set(userId, (this.perUser.get(userId) ?? 0) + 1);

    let released = false;

    return () => {
      if (released) return;
      released = true;
      this.global = Math.max(0, this.global - 1);

      const next = (this.perUser.get(userId) ?? 1) - 1;

      if (next <= 0) {
        this.perUser.delete(userId);
      } else {
        this.perUser.set(userId, next);
      }
    };
  }
}

export function zipSelectionKind(selection: ZipSelection): ZipSelectionKind {
  if (selection.prefixes.includes("")) return "bucket";

  if (selection.prefixes.length > 0) {
    return selection.keys.length > 0 ? "selection" : "folders";
  }

  return "files";
}

/** Picks the activity-log key that best describes a ZIP selection without leaking an arbitrary first file. */
export function zipActivityKey(selection: ZipSelection): string | null {
  if (selection.prefixes.includes("")) return null;

  if (selection.prefixes.length === 1 && selection.keys.length === 0) {
    return selection.prefixes[0] ?? null;
  }

  if (selection.keys.length === 1 && selection.prefixes.length === 0) {
    return selection.keys[0] ?? null;
  }

  return selection.prefixes[0] ?? selection.keys[0] ?? null;
}

/** Strips `basePrefix` from `key` when present so single-folder ZIPs omit parent wrapper directories. */
export function relativeZipEntryName(key: string, basePrefix: string): string {
  if (basePrefix !== "" && key.startsWith(basePrefix)) {
    const stripped = key.slice(basePrefix.length);

    if (stripped.length > 0) return stripped;
  }

  return key;
}

function ensureZipExtension(name: string): string {
  if (!name) return "kova-download.zip";

  return name.toLowerCase().endsWith(".zip") ? name : `${name}.zip`;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Builds a safe Content-Disposition header with RFC 5987 UTF-8 filename support for Unicode names. */
export function buildZipContentDisposition(filename: string): string {
  const sanitized = ensureZipExtension(sanitizeDispositionFilename(filename));
  const rawAscii = sanitized.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[._]+/, "");
  const ascii = ensureZipExtension(rawAscii || "kova-download.zip");

  if (ascii === sanitized) {
    return `attachment; filename="${ascii}"`;
  }

  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(sanitized)}`;
}

/**
 * De-duplicates files and folders and drops anything already covered by a
 * selected folder, so a ZIP never holds the same object twice.
 */
export function normalizeZipSelection(
  keys: readonly string[],
  prefixes: readonly string[],
): ZipSelection {
  const uniquePrefixes = [...new Set(prefixes)].sort(
    (a, b) => a.length - b.length || a.localeCompare(b),
  );

  const keptPrefixes: string[] = [];

  for (const prefix of uniquePrefixes) {
    if (!keptPrefixes.some((root) => prefix === root || prefix.startsWith(root))) {
      keptPrefixes.push(prefix);
    }
  }

  const keptKeys = [...new Set(keys)].filter(
    (key) => !keptPrefixes.some((root) => key.startsWith(root)),
  );

  return { keys: keptKeys, prefixes: keptPrefixes };
}

/** Rejects unsafe keys and keys the user may not read; `null` when every key is allowed. */
export function checkZipKeys(
  scope: ScopeEvaluator,
  request: Pick<ZipDownloadRequest, "connectionId" | "bucket">,
  keys: readonly string[],
): ZipDenial | null {
  for (const key of keys) {
    if (!isSafeObjectKey(key)) {
      return { status: 400, error: `Invalid key: ${key}`, code: "INVALID_KEY" };
    }

    if (!scope.can({ ...request, key, permission: "objects:read" })) {
      return { status: 403, error: `Access denied for ${key}`, code: "FORBIDDEN" };
    }
  }

  return null;
}

/** Rejects invalid folder prefixes and folders the user may not read. */
export function checkZipPrefixes(
  scope: ScopeEvaluator,
  request: Pick<ZipDownloadRequest, "connectionId" | "bucket">,
  prefixes: readonly string[],
): ZipDenial | null {
  for (const prefix of prefixes) {
    if (!isZipFolderPrefix(prefix)) {
      return { status: 400, error: `Invalid folder: ${prefix}`, code: "INVALID_KEY" };
    }

    if (!scope.can({ ...request, key: prefix, permission: "objects:read" })) {
      return {
        status: 403,
        error: `Access denied for ${prefix || request.bucket}`,
        code: "FORBIDDEN",
      };
    }
  }

  return null;
}

/** Rejects unsafe or unreadable files and folders in one selection. */
export function checkZipSelection(
  scope: ScopeEvaluator,
  request: Pick<ZipDownloadRequest, "connectionId" | "bucket">,
  selection: ZipSelection,
): ZipDenial | null {
  return (
    checkZipKeys(scope, request, selection.keys) ??
    checkZipPrefixes(scope, request, selection.prefixes)
  );
}

function formatByteLimit(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }

  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(1);

  return `${rounded} ${units[unitIndex]}`;
}

function limitDenial(files: number, bytes: number, limits: ZipLimits): ZipDenial | null {
  if (files > limits.maxFiles) {
    return {
      status: 413,
      error: `Selected items exceed the ${limits.maxFiles.toLocaleString("en-US")}-file ZIP limit.`,
      code: "PAYLOAD_TOO_LARGE",
    };
  }

  if (limits.maxBytes > 0 && bytes > limits.maxBytes) {
    return {
      status: 413,
      error: `Selected items exceed the ${formatByteLimit(limits.maxBytes)} ZIP archive size limit.`,
      code: "PAYLOAD_TOO_LARGE",
    };
  }

  return null;
}

function emptyDenial(selection: ZipSelection): ZipDenial {
  const onlyBucket =
    selection.keys.length === 0 && selection.prefixes.length === 1 && selection.prefixes[0] === "";

  const onlyFolders = selection.keys.length === 0 && selection.prefixes.length > 0;

  const emptyFolderMessage =
    selection.prefixes.length > 1
      ? "The selected folders have no files"
      : "The selected folder has no files";

  return {
    status: 404,
    error: onlyBucket
      ? "This bucket is empty"
      : onlyFolders
        ? emptyFolderMessage
        : "There are no files to download",
    code: "EMPTY_ZIP",
  };
}

function canReadListedKey(
  scope: ScopeEvaluator,
  request: Pick<ZipDownloadRequest, "connectionId" | "bucket">,
  prefix: string,
  key: string,
): boolean {
  // Unusual real-world S3 keys (e.g. "logs//app.log") cannot pass isSafeObjectKey,
  // so verify scope against their already-authorized parent prefix; sanitizeZipEntryName
  // normalizes the archive path safely.
  const scopeKey = isSafeObjectKey(key) ? key : prefix;

  return scope.can({ ...request, key: scopeKey, permission: "objects:read" });
}

export type ZipPreflightResult =
  | { ok: true; selection: ZipSelection; files: number; bytes: number; truncated: boolean }
  | { ok: false; denial: ZipDenial };

export type ZipResolution =
  | { ok: true; keys: string[]; files: number; bytes: number }
  | { ok: false; denial: ZipDenial };

interface PrefixScanState {
  denial: ZipDenial | null;
  firstError: Error | null;
}

interface ResolveZipOptions {
  scope: ScopeEvaluator;
  connectionId: string;
  limits?: ZipLimits;
  signal?: AbortSignal;
}

interface IterateZipOptions {
  scope: ScopeEvaluator;
  connectionId: string;
  basePrefix?: string;
  limits?: ZipLimits;
  signal?: AbortSignal;
}

async function runWithConcurrency(
  count: number,
  concurrency: number,
  worker: (index: number) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), count);

  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < count) {
      const idx = nextIndex;
      nextIndex++;
      await worker(idx);
    }
  });

  await Promise.all(workers);
}

/**
 * Normalizes and validates a ZIP selection against scope and limits.
 *
 * When a byte cap is configured or `limits.maxFiles <= PREFLIGHT_FULL_SCAN_MAX_FILES`,
 * folders are fully listed up front so exact 413 denials happen before streaming.
 * Otherwise, only the first page per prefix is probed for fast TTFB and zero proxy
 * timeout risk, and the stream paginates lazily during download.
 */
export async function preflightZipSelection(
  client: S3Client,
  bucket: string,
  input: ZipSelection,
  options: ResolveZipOptions,
): Promise<ZipPreflightResult> {
  const limits = options.limits ?? DEFAULT_ZIP_LIMITS;
  const selection = normalizeZipSelection(input.keys, input.prefixes);
  const request = { connectionId: options.connectionId, bucket };
  const selectionDenial = checkZipSelection(options.scope, request, selection);

  if (selectionDenial) return { ok: false, denial: selectionDenial };

  const seenKeys = new Set<string>(selection.keys);
  const existingExplicitKeys: string[] = [];
  let files = 0;
  let bytes = 0;
  let truncated = false;

  if (limits.maxBytes > 0 && selection.keys.length > 0) {
    for (let i = 0; i < selection.keys.length; i += 8) {
      options.signal?.throwIfAborted();

      const batch = selection.keys.slice(i, i + 8);

      const heads = await Promise.all(
        batch.map(async (key) => {
          try {
            const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), {
              abortSignal: options.signal,
            });

            return { key, missing: false, size: head.ContentLength ?? 0 };
          } catch (err) {
            if (options.signal?.aborted) throw err;

            if (isNotFoundError(err)) {
              return { key, missing: true, size: 0 };
            }

            throw err;
          }
        }),
      );

      for (const head of heads) {
        if (head.missing) continue;

        existingExplicitKeys.push(head.key);
        files++;
        bytes += head.size;
      }

      const denial = limitDenial(files, bytes, limits);

      if (denial) return { ok: false, denial };
    }
  } else {
    for (const key of selection.keys) {
      existingExplicitKeys.push(key);
      files++;
    }

    const denial = limitDenial(files, bytes, limits);

    if (denial) return { ok: false, denial };
  }

  const effectiveSelection: ZipSelection = {
    keys: existingExplicitKeys,
    prefixes: selection.prefixes,
  };

  if (effectiveSelection.prefixes.length > 0) {
    const fullScan = limits.maxFiles <= PREFLIGHT_FULL_SCAN_MAX_FILES || limits.maxBytes > 0;
    const localAbort = new AbortController();

    const forwardAbort = () => localAbort.abort(options.signal?.reason);

    options.signal?.addEventListener("abort", forwardAbort, { once: true });

    const state: PrefixScanState = {
      denial: null,
      firstError: null,
    };

    const recordDenial = (next: ZipDenial) => {
      if (!state.denial) {
        state.denial = next;
        localAbort.abort();
      }
    };

    try {
      await runWithConcurrency(
        effectiveSelection.prefixes.length,
        PREFIX_LIST_CONCURRENCY,
        async (index) => {
          const prefix = effectiveSelection.prefixes[index]!;
          let continuationToken: string | undefined;

          try {
            do {
              if (localAbort.signal.aborted) return;

              options.signal?.throwIfAborted();

              const page = await client.send(
                new ListObjectsV2Command({
                  Bucket: bucket,
                  Prefix: prefix || undefined,
                  MaxKeys: 1000,
                  ContinuationToken: continuationToken,
                }),
                { abortSignal: localAbort.signal },
              );

              for (const obj of page.Contents ?? []) {
                const key = obj.Key;

                if (!key || key.endsWith("/") || !key.startsWith(prefix) || seenKeys.has(key)) {
                  continue;
                }

                if (!canReadListedKey(options.scope, request, prefix, key)) {
                  recordDenial({
                    status: 403,
                    error: `Access denied for ${key}`,
                    code: "FORBIDDEN",
                  });

                  return;
                }

                seenKeys.add(key);
                files++;
                bytes += obj.Size ?? 0;

                const overLimit = limitDenial(files, bytes, limits);

                if (overLimit) {
                  recordDenial(overLimit);

                  return;
                }
              }

              if (page.IsTruncated) {
                if (fullScan) {
                  continuationToken = page.NextContinuationToken;
                } else {
                  truncated = true;
                  continuationToken = undefined;
                }
              } else {
                continuationToken = undefined;
              }
            } while (continuationToken);
          } catch (err) {
            if (state.denial) return;

            if (!state.firstError) {
              state.firstError = err instanceof Error ? err : new Error(String(err));
              localAbort.abort();
            }
          }
        },
      );
    } finally {
      options.signal?.removeEventListener("abort", forwardAbort);
    }

    if (state.denial) return { ok: false, denial: state.denial };

    if (state.firstError) throw state.firstError;
  }

  if (files === 0) {
    return { ok: false, denial: emptyDenial(selection) };
  }

  return { ok: true, selection: effectiveSelection, files, bytes, truncated };
}

/**
 * Expands a selection (explicit files plus recursive folder prefixes, where
 * `""` is the whole bucket) into the ordered list of object keys.
 */
export async function resolveZipEntries(
  client: S3Client,
  bucket: string,
  input: ZipSelection,
  options: ResolveZipOptions,
): Promise<ZipResolution> {
  const preflight = await preflightZipSelection(client, bucket, input, options);

  if (!preflight.ok) return preflight;

  const keys: string[] = [];

  for await (const entry of iterateZipEntries(client, bucket, preflight.selection, options)) {
    keys.push(entry.key);
  }

  return { ok: true, keys, files: keys.length, bytes: preflight.bytes };
}

/**
 * Lazily yields ZIP stream entries for explicit keys and recursive folder prefixes,
 * checking per-object read scope and enforcing configured file/byte limits as pages load.
 */
export async function* iterateZipEntries(
  client: S3Client,
  bucket: string,
  selection: ZipSelection,
  options: IterateZipOptions,
): AsyncGenerator<ZipStreamEntry> {
  const limits = options.limits ?? DEFAULT_ZIP_LIMITS;
  const basePrefix = options.basePrefix ?? "";
  const request = { connectionId: options.connectionId, bucket };
  const seen = new Set<string>();
  let files = 0;
  let bytes = 0;

  for (const key of selection.keys) {
    if (seen.has(key)) continue;

    if (!options.scope.can({ ...request, key, permission: "objects:read" })) {
      throw new Error(`Access denied for ${key}`);
    }

    seen.add(key);
    files++;

    const denial = limitDenial(files, bytes, limits);

    if (denial) throw new Error(denial.error);

    yield { key, name: relativeZipEntryName(key, basePrefix) };
  }

  for (const prefix of selection.prefixes) {
    let continuationToken: string | undefined;

    do {
      options.signal?.throwIfAborted();

      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix || undefined,
          MaxKeys: 1000,
          ContinuationToken: continuationToken,
        }),
        { abortSignal: options.signal },
      );

      for (const obj of page.Contents ?? []) {
        const key = obj.Key;

        if (!key || key.endsWith("/") || !key.startsWith(prefix) || seen.has(key)) continue;

        if (!canReadListedKey(options.scope, request, prefix, key)) {
          throw new Error(`Access denied for ${key}`);
        }

        seen.add(key);
        files++;
        bytes += obj.Size ?? 0;

        const denial = limitDenial(files, bytes, limits);

        if (denial) throw new Error(denial.error);

        yield {
          key,
          name: relativeZipEntryName(key, basePrefix),
          size: obj.Size,
          lastModified: obj.LastModified,
        };
      }

      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);
  }
}

export interface ZipAttachmentOptions {
  prefetchConcurrency?: number;
  onSkip?: (key: string, reason: string) => void;
  onFinish?: () => void;
}

/** Streams the entries as a ZIP64 attachment (S3 -> ZIP64 Store -> HTTP, with backpressure). */
export function zipAttachmentResponse(
  client: S3Client,
  bucket: string,
  entries: Iterable<ZipStreamEntry> | AsyncIterable<ZipStreamEntry>,
  filename: string,
  options: ZipAttachmentOptions = {},
): Response {
  const stream = createZipStream({
    client,
    bucket,
    entries,
    prefetchConcurrency: options.prefetchConcurrency,
    onSkip: options.onSkip,
    onFinish: options.onFinish,
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": buildZipContentDisposition(filename),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Accel-Buffering": "no",
    },
  });
}
