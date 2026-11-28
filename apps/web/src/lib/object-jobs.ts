import {
  parseObjectJobParams,
  parseObjectJobResult,
  type ObjectJobResult,
} from "@kova/shared/object-jobs";
import { isJobFinished, type JobDto } from "@/lib/api";
import { formatBytes } from "@/lib/uploader";

export interface ObjectJobView {
  title: string;
  /** Where the job works, e.g. `media/photos/` or `media/a/ → archive/a/`. */
  target: string;
  /** One-line running or final tally. */
  summary: string;
  /** 0–100 when the total is known, otherwise null (indeterminate bar). */
  percent: number | null;
  result: ObjectJobResult;
  finished: boolean;
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}

interface JobHeading {
  title: string;
  target: string;
}

function describeTarget(job: JobDto): JobHeading {
  const params = parseObjectJobParams(job.params);

  switch (job.type) {
    case "prefix-delete": {
      const { prefixes, bucket } = params;

      return {
        title:
          prefixes.length === 1 ? "Delete folder" : `Delete ${plural(prefixes.length, "folder")}`,
        target: prefixes.length === 1 ? `${bucket}/${prefixes[0]}` : bucket,
      };
    }

    case "prefix-move": {
      const move = params.moves[0];
      const count = params.moves.length;

      return {
        title: count === 1 ? "Move folder" : `Move ${plural(count, "folder")}`,
        target: move
          ? `${params.sourceBucket}/${move.from} → ${params.destBucket}/${move.to}`
          : `${params.sourceBucket} → ${params.destBucket}`,
      };
    }

    case "bulk-rename":
      return { title: `Rename ${plural(params.items.length, "file")}`, target: params.bucket };
    case "cross-copy":
      return {
        title: "Copy",
        target: `${params.sourceBucket} → ${params.destBucket}/${params.destPrefix}`,
      };
    default:
      return { title: job.type, target: "" };
  }
}

function describeTally(job: JobDto, result: ObjectJobResult): string {
  const parts: string[] = [];

  switch (job.type) {
    case "prefix-delete":
      parts.push(`${result.deleted.toLocaleString()} deleted`);
      break;
    case "prefix-move":
      parts.push(`${result.moved.toLocaleString()} moved`);
      break;
    case "bulk-rename":
      parts.push(`${result.renamed.toLocaleString()} renamed`);
      break;
    case "cross-copy":
      parts.push(
        `${result.copied.toLocaleString()} copied (${formatBytes(result.bytesTransferred)})`,
      );
      break;
  }

  if (result.skipped > 0) parts.push(`${result.skipped.toLocaleString()} skipped`);

  parts.push(`${result.failed.toLocaleString()} failed`);

  return parts.join(" · ");
}

/** Title, target, tally and progress for one object job in the jobs tray. */
export function describeObjectJob(job: JobDto): ObjectJobView {
  const result = parseObjectJobResult(job.result);
  const { title, target } = describeTarget(job);
  const finished = isJobFinished(job);
  const total = job.progressTotal;

  const percent =
    finished && job.status === "succeeded"
      ? 100
      : total && total > 0
        ? Math.min(100, Math.round((job.progressCurrent / total) * 100))
        : null;

  let summary = describeTally(job, result);

  if (job.status === "queued") summary = "Waiting to start";
  else if (job.status === "running" && total) {
    summary = `${job.progressCurrent.toLocaleString()} of ${total.toLocaleString()} · ${summary}`;
  }

  return { title, target, summary, percent, result, finished };
}

export interface PreviewCountText {
  /** Short count for buttons, e.g. `1,284` or `10,000+`. */
  count: string;
  detail: string;
}

/** "1,284 objects (3.2 GB)" or "at least 10,000 objects" for a folder preview. */
export function describePreviewCount(
  preview: { objects: number; bytes: number; truncated: boolean },
  extraFiles = 0,
): PreviewCountText {
  const objects = preview.objects + extraFiles;
  const noun = objects === 1 ? "object" : "objects";

  if (preview.truncated) {
    return {
      count: `${objects.toLocaleString()}+`,
      detail: `at least ${objects.toLocaleString()} ${noun}`,
    };
  }

  return {
    count: objects.toLocaleString(),
    detail: `${objects.toLocaleString()} ${noun} (${formatBytes(preview.bytes)})`,
  };
}

/** Normalizes a typed folder path to `a/b/`; returns an error message instead when invalid. */
export function parseFolderPathInput(raw: string): { prefix: string } | { error: string } {
  const trimmed = raw.trim().replace(/\/+$/, "");

  if (!trimmed) return { error: "Folder path cannot be empty." };

  if (trimmed.startsWith("/")) return { error: 'Folder path cannot start with "/".' };

  if (trimmed.includes("\\")) return { error: 'Folder path cannot contain "\\".' };

  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);

    if (code <= 0x1f || code === 0x7f)
      return { error: "Folder path cannot contain control characters." };
  }

  const segments = trimmed.split("/");

  if (segments.some((seg) => seg === ""))
    return { error: "Folder path cannot contain empty segments." };

  if (segments.some((seg) => seg === "." || seg === "..")) {
    return { error: 'Folder path cannot contain "." or ".." segments.' };
  }

  return { prefix: `${trimmed}/` };
}
