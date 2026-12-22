import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FolderDown,
  Loader2,
  Pause,
  Play,
  RotateCw,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import type { FolderDownloadJob } from "@/hooks/use-folder-downloads";
import { formatBytes } from "@/lib/uploader";
import { cn } from "@/lib/utils";

export interface DownloadTrayProps {
  jobs: readonly FolderDownloadJob[];
  onTogglePause: (id: string) => void;
  onCancel: (id: string) => void;
  onRetryFailed: (id: string) => void;
  onDismiss: (id: string) => void;
  onClearFinished: () => void;
}

function isJobActive(job: FolderDownloadJob): boolean {
  return job.status === "scanning" || job.status === "downloading" || job.status === "paused";
}

function jobPercent(job: FolderDownloadJob): number | null {
  if (job.status === "scanning") return null;

  if (job.totalBytes > 0) {
    return Math.min(100, Math.round((job.loadedBytes / job.totalBytes) * 100));
  }

  if (job.totalFiles > 0) {
    const done = job.completedFiles + job.skippedFiles + job.failedFiles;

    return Math.min(100, Math.round((done / job.totalFiles) * 100));
  }

  return null;
}

/**
 * Live progress tray for direct-to-folder browser downloads (File System Access API),
 * matching the styling of `TransferTray` and `JobsTray` inside `<TrayStack>`.
 */
export function DownloadTray({
  jobs,
  onTogglePause,
  onCancel,
  onRetryFailed,
  onDismiss,
  onClearFinished,
}: DownloadTrayProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (jobs.length === 0) return null;

  const activeCount = jobs.filter(isJobActive).length;
  const failedCount = jobs.filter((j) => j.status === "failed" || j.failedFiles > 0).length;

  const headline =
    activeCount > 0
      ? activeCount === 1
        ? `Syncing ${jobs.find(isJobActive)!.label}`
        : `Syncing ${activeCount} folders`
      : failedCount > 0
        ? `${jobs.length === 1 ? "Sync" : `${jobs.length} syncs`} finished · ${failedCount} with problems`
        : `${jobs.length === 1 ? jobs[0]!.label : `${jobs.length} syncs`} synced`;

  return (
    <div
      role="region"
      aria-label="Folder downloads"
      className="pointer-events-auto w-full overflow-hidden rounded-xl border border-border bg-card shadow-xl"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {activeCount > 0 ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
          ) : failedCount > 0 ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
          )}
          <div
            className="truncate font-mono text-xs font-medium text-foreground"
            aria-live="polite"
          >
            {headline}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <HintTooltip content={collapsed ? "Show downloads" : "Collapse list"}>
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              aria-label={collapsed ? "Show downloads" : "Collapse downloads"}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {collapsed ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </HintTooltip>
          {activeCount === 0 && (
            <HintTooltip content="Clear finished downloads">
              <button
                type="button"
                onClick={onClearFinished}
                aria-label="Clear finished downloads"
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </HintTooltip>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="max-h-72 divide-y divide-border/50 overflow-y-auto border-t border-border/60">
          {jobs.map((job) => (
            <DownloadJobRow
              key={job.id}
              job={job}
              onTogglePause={() => onTogglePause(job.id)}
              onCancel={() => onCancel(job.id)}
              onRetryFailed={() => onRetryFailed(job.id)}
              onDismiss={() => onDismiss(job.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const STATUS_LABELS: Record<FolderDownloadJob["status"], string> = {
  scanning: "Scanning…",
  downloading: "Syncing",
  paused: "Paused",
  completed: "Done",
  cancelled: "Cancelled",
  failed: "Failed",
};

function DownloadJobRow({
  job,
  onTogglePause,
  onCancel,
  onRetryFailed,
  onDismiss,
}: {
  job: FolderDownloadJob;
  onTogglePause: () => void;
  onCancel: () => void;
  onRetryFailed: () => void;
  onDismiss: () => void;
}) {
  const [showFailures, setShowFailures] = useState(false);
  const active = isJobActive(job);
  const pct = jobPercent(job);
  const processed = job.completedFiles + job.skippedFiles;
  const hasProblems = job.status === "failed" || job.failedFiles > 0;

  const summaryParts: string[] = [];

  if (job.status === "scanning") {
    summaryParts.push(`Found ${job.totalFiles.toLocaleString()} files`);
  } else {
    summaryParts.push(`${processed.toLocaleString()} / ${job.totalFiles.toLocaleString()} files`);

    if (job.skippedFiles > 0) {
      summaryParts.push(`${job.skippedFiles.toLocaleString()} skipped`);
    }

    if (job.failedFiles > 0) {
      summaryParts.push(`${job.failedFiles.toLocaleString()} failed`);
    }

    if (job.totalBytes > 0) {
      summaryParts.push(`${formatBytes(job.loadedBytes)} / ${formatBytes(job.totalBytes)}`);
    }
  }

  if (job.viaProxy) {
    summaryParts.push("via Kova");
  }

  return (
    <div
      className="space-y-1.5 px-3 py-2 font-mono text-[10.5px]"
      role="group"
      aria-label={`Sync ${job.label}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <FolderDown className="h-3.5 w-3.5 shrink-0 text-primary" />
          <div className="min-w-0">
            <div className="truncate text-xs text-foreground">{job.label}</div>
            <div className="truncate text-[10px] text-muted-foreground">→ {job.targetName}</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span
            className={cn(
              "text-[10px]",
              job.status === "failed"
                ? "text-destructive"
                : job.status === "completed"
                  ? hasProblems
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-emerald-600 dark:text-emerald-400"
                  : "text-muted-foreground",
            )}
          >
            {STATUS_LABELS[job.status]}
            {pct !== null && job.status === "downloading" ? ` · ${pct}%` : ""}
          </span>
          {(job.status === "downloading" || job.status === "paused") && (
            <HintTooltip content={job.status === "paused" ? "Resume" : "Pause"}>
              <button
                type="button"
                onClick={onTogglePause}
                aria-label={job.status === "paused" ? "Resume download" : "Pause download"}
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {job.status === "paused" ? (
                  <Play className="h-3 w-3" />
                ) : (
                  <Pause className="h-3 w-3" />
                )}
              </button>
            </HintTooltip>
          )}
          {active ? (
            <HintTooltip content="Cancel download">
              <button
                type="button"
                onClick={onCancel}
                aria-label={`Cancel ${job.label}`}
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive"
              >
                <X className="h-3 w-3" />
              </button>
            </HintTooltip>
          ) : (
            <>
              {job.failedFiles > 0 && (
                <Button
                  variant="outline"
                  size="xs"
                  className="h-5 px-1.5 text-[10px]"
                  onClick={onRetryFailed}
                >
                  <RotateCw className="h-2.5 w-2.5" />
                  <span>Retry</span>
                </Button>
              )}
              <HintTooltip content="Dismiss">
                <button
                  type="button"
                  onClick={onDismiss}
                  aria-label={`Dismiss ${job.label}`}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              </HintTooltip>
            </>
          )}
        </div>
      </div>

      {active && (
        <div
          role="progressbar"
          aria-label={`${job.label} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
          className="h-1 w-full overflow-hidden rounded-full bg-secondary"
        >
          <div
            className={cn(
              "h-full rounded-full bg-primary transition-[width] duration-300",
              pct === null && "w-1/3 animate-pulse",
            )}
            style={pct === null ? undefined : { width: `${pct}%` }}
          />
        </div>
      )}

      <div className="text-[10px] text-muted-foreground">{summaryParts.join(" · ")}</div>

      {job.status === "failed" && job.error && (
        <div className="text-[10px] break-words text-destructive">{job.error}</div>
      )}

      {job.failures.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowFailures(!showFailures)}
            className="text-[10px] text-destructive underline-offset-2 hover:underline"
          >
            {showFailures
              ? "Hide failed items"
              : `Show failed items (${job.failedFiles.toLocaleString()})`}
          </button>
          {showFailures && (
            <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto rounded-md bg-destructive/5 p-1.5">
              {job.failures.map((failure) => (
                <li key={failure.key} className="break-all text-[10px]">
                  <span className="text-foreground">{failure.key}</span>
                  <span className="text-muted-foreground"> · {failure.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
