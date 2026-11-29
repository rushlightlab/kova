import { z } from "zod";

/** Readable labels for the background job types, shared by the jobs table filter and search. */
export const JOB_TYPE_LABELS = {
  "bucket.reindex": "Reindex",
  "system.backup": "Backup",
  "prefix-delete": "Folder delete",
  "prefix-move": "Folder move",
  "bulk-rename": "Bulk rename",
  "cross-copy": "Copy",
} as const;

export type KnownJobType = keyof typeof JOB_TYPE_LABELS;

const JOB_TYPE_LABEL_MAP = new Map<string, string>(Object.entries(JOB_TYPE_LABELS));

/** "Folder delete" for `prefix-delete`; unknown types read as their words ("test sleep"). */
export function jobTypeLabel(type: string): string {
  return JOB_TYPE_LABEL_MAP.get(type) ?? type.replace(/[._-]+/g, " ").trim();
}

/** Columns `GET /api/jobs` can sort by when called with table params. */
export const JOB_SORT_KEYS = ["createdAt", "status", "type"] as const;

export type JobSortKey = (typeof JOB_SORT_KEYS)[number];

export function isJobSortKey(value: string): value is JobSortKey {
  return JOB_SORT_KEYS.some((key) => key === value);
}

const count = z.number().int().min(0).nullable().catch(null);

/** Result of a finished `bucket.reindex` job (null counts for older or partial rows). */
export const reindexJobResultSchema = z.object({ indexedCount: count, removedCount: count });

/** Result of a finished `system.backup` job. */
export const backupJobResultSchema = z.object({
  name: z.string().nullable().catch(null),
  size: count,
  copiedTo: z.string().nullable().catch(null),
  copyError: z.string().nullable().catch(null),
});
