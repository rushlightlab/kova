import { z } from "zod";

/** Background job types for long-running object operations. */
export const OBJECT_JOB_TYPES = [
  "prefix-delete",
  "prefix-move",
  "bulk-rename",
  "cross-copy",
] as const;

export type ObjectJobType = (typeof OBJECT_JOB_TYPES)[number];

export function isObjectJobType(type: string): type is ObjectJobType {
  return OBJECT_JOB_TYPES.some((known) => known === type);
}

const count = z.number().int().min(0).catch(0);

/**
 * Result (and interim progress detail) of an object job. Every field is
 * optional so one schema reads all four job types and older rows.
 */
export const objectJobResultSchema = z.object({
  deleted: count,
  moved: count,
  renamed: count,
  copied: count,
  skipped: count,
  failed: count,
  bytes: count,
  bytesCopied: count,
  bytesTransferred: count,
  failures: z.array(z.object({ key: z.string(), message: z.string() })).catch([]),
  failuresTruncated: z.boolean().catch(false),
});

export type ObjectJobResult = z.infer<typeof objectJobResultSchema>;

const text = z.string().catch("");

/** The params fields the UI shows for any object job (missing ones read as empty). */
export const objectJobParamsSchema = z.object({
  bucket: text,
  sourceBucket: text,
  destBucket: text,
  destPrefix: text,
  prefixes: z.array(z.string()).catch([]),
  keys: z.array(z.string()).catch([]),
  items: z.array(z.object({ sourceKey: z.string(), destKey: z.string() })).catch([]),
  moves: z.array(z.object({ from: z.string(), to: z.string() })).catch([]),
});

export type ObjectJobParams = z.infer<typeof objectJobParamsSchema>;

export type JobJsonLike =
  | string
  | number
  | boolean
  | null
  | JobJsonLike[]
  | { [key: string]: JobJsonLike };

/** Parses a job's `result` JSON, falling back to zeros for anything missing. */
export function parseObjectJobResult(
  result: { [key: string]: JobJsonLike } | null,
): ObjectJobResult {
  return objectJobResultSchema.parse(result ?? {});
}

export function parseObjectJobParams(params: { [key: string]: JobJsonLike }): ObjectJobParams {
  return objectJobParamsSchema.parse(params);
}
