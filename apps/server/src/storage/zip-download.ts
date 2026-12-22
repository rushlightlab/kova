import { HeadObjectCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { isSafeObjectKey, sanitizeDispositionFilename } from "@kova/shared";
import type { ScopeEvaluator } from "../auth/rbac-check";
import { createZipStream } from "./zip-stream";

/** Explicit file keys accepted in one ZIP request. */
export const ZIP_MAX_KEYS = 500;

/** Folder prefixes (or the whole bucket, `""`) accepted in one ZIP request. */
export const ZIP_MAX_PREFIXES = 100;

/** Default cap on files in one authenticated ZIP; override with `KOVA_ZIP_MAX_FILES`. */
export const DEFAULT_ZIP_MAX_FILES = 100_000;

/** Default cap on bytes in one authenticated ZIP (0 = no cap); override with `KOVA_ZIP_MAX_BYTES`. */
export const DEFAULT_ZIP_MAX_BYTES = 0;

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
    filename: z.string().default("kova-download.zip"),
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

export function zipSelectionKind(selection: ZipSelection): ZipSelectionKind {
  if (selection.prefixes.includes("")) return "bucket";

  if (selection.prefixes.length > 0) {
    return selection.keys.length > 0 ? "selection" : "folders";
  }

  return "files";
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

export type ZipResolution =
  | { ok: true; keys: string[]; files: number; bytes: number }
  | { ok: false; denial: ZipDenial };

interface ResolveZipOptions {
  scope: ScopeEvaluator;
  connectionId: string;
  limits?: ZipLimits;
  signal?: AbortSignal;
}

/**
 * Expands a selection (explicit files plus recursive folder prefixes, where
 * `""` is the whole bucket) into the ordered list of object keys to stream.
 * Every expanded key is checked against the caller's read scope and the
 * configured file/byte limits before any link is issued.
 */
export async function resolveZipEntries(
  client: S3Client,
  bucket: string,
  input: ZipSelection,
  options: ResolveZipOptions,
): Promise<ZipResolution> {
  const limits = options.limits ?? DEFAULT_ZIP_LIMITS;
  const selection = normalizeZipSelection(input.keys, input.prefixes);
  const request = { connectionId: options.connectionId, bucket };
  const selectionDenial = checkZipSelection(options.scope, request, selection);

  if (selectionDenial) return { ok: false, denial: selectionDenial };

  const keys: string[] = [];
  const seen = new Set<string>();
  let bytes = 0;

  const addKey = (key: string): ZipDenial | null => {
    if (seen.has(key)) return null;

    seen.add(key);
    keys.push(key);

    return limitDenial(keys.length, bytes, limits);
  };

  for (const key of selection.keys) {
    const denial = addKey(key);

    if (denial) return { ok: false, denial };
  }

  // Explicit files need a HEAD only when a byte cap is configured; folder
  // listings already carry each object's size.
  if (limits.maxBytes > 0 && selection.keys.length > 0) {
    for (let i = 0; i < selection.keys.length; i += 8) {
      const batch = selection.keys.slice(i, i + 8);

      const heads = await Promise.all(
        batch.map((key) =>
          client
            .send(new HeadObjectCommand({ Bucket: bucket, Key: key }), {
              abortSignal: options.signal,
            })
            .catch(() => ({ ContentLength: 0 })),
        ),
      );

      for (const head of heads) {
        bytes += head.ContentLength ?? 0;
      }

      const denial = limitDenial(keys.length, bytes, limits);

      if (denial) return { ok: false, denial };
    }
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

        // Skip S3 console folder markers ("folder/") and anything outside the prefix.
        if (!key || key.endsWith("/") || !key.startsWith(prefix) || seen.has(key)) continue;

        if (!options.scope.can({ ...request, key, permission: "objects:read" })) {
          return {
            ok: false,
            denial: { status: 403, error: `Access denied for ${key}`, code: "FORBIDDEN" },
          };
        }

        bytes += obj.Size ?? 0;

        const denial = addKey(key);

        if (denial) return { ok: false, denial };
      }

      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);
  }

  if (keys.length === 0) {
    const onlyBucket =
      selection.keys.length === 0 &&
      selection.prefixes.length === 1 &&
      selection.prefixes[0] === "";

    const onlyFolders = selection.keys.length === 0 && selection.prefixes.length > 0;

    const emptyFolderMessage =
      selection.prefixes.length > 1
        ? "The selected folders have no files"
        : "The selected folder has no files";

    return {
      ok: false,
      denial: {
        status: 404,
        error: onlyBucket
          ? "This bucket is empty"
          : onlyFolders
            ? emptyFolderMessage
            : "There are no files to download",
        code: "EMPTY_ZIP",
      },
    };
  }

  return { ok: true, keys, files: keys.length, bytes };
}

/** Streams the keys as a ZIP attachment (S3 -> fflate -> HTTP, with backpressure). */
export function zipAttachmentResponse(
  client: S3Client,
  bucket: string,
  keys: readonly string[],
  filename: string,
): Response {
  const safeFilename = sanitizeDispositionFilename(filename.replace(/[^A-Za-z0-9._-]/g, "_"));

  const stream = createZipStream({
    client,
    bucket,
    entries: keys.map((key) => ({ key, name: key })),
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${safeFilename}"`,
      "Cache-Control": "no-store",
    },
  });
}
