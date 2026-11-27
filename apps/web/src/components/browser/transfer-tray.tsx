import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pause,
  Play,
  X,
} from "lucide-react";
import { HintTooltip } from "@/components/ui/tooltip";
import { formatBytes, type UploadTaskState } from "@/lib/uploader";
import { cn } from "@/lib/utils";

const AUTO_DISMISS_MS = 4000;

export function TransferTray({
  uploads,
  isPaused,
  onTogglePause,
  onCancel,
  onClearFinished,
}: {
  uploads: UploadTaskState[];
  isPaused: (taskId: string) => boolean;
  onTogglePause: (taskId: string) => void;
  onCancel: (taskId: string) => void;
  onClearFinished: () => void;
}) {
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  const [hovered, setHovered] = useState(false);

  const visible = useMemo(() => uploads.filter((u) => u.status !== "cancelled"), [uploads]);
  const expanded = visible.length === 0 ? false : (expandedOverride ?? visible.length <= 3);

  const stats = useMemo(() => {
    let completed = 0;
    let failed = 0;
    let active = 0;
    let totalBytes = 0;
    let loadedBytes = 0;

    for (const u of visible) {
      totalBytes += u.size;

      if (u.status === "completed") {
        completed++;
        loadedBytes += u.size;
      } else if (u.status === "error") {
        failed++;
      } else {
        active++;
        loadedBytes += Math.min(u.loaded, u.size);
      }
    }

    const total = visible.length;

    const pct =
      totalBytes > 0
        ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
        : total > 0 && active === 0
          ? 100
          : 0;

    return { total, completed, failed, active, totalBytes, loadedBytes, pct };
  }, [visible]);

  // Auto-dismiss cleanly after cooldown when all transfers succeed (pauses while hovered)
  const allSucceeded = stats.total > 0 && stats.active === 0 && stats.failed === 0;

  useEffect(() => {
    if (!allSucceeded || hovered) return;

    const timer = window.setTimeout(() => {
      onClearFinished();
    }, AUTO_DISMISS_MS);

    return () => window.clearTimeout(timer);
  }, [allSucceeded, hovered, onClearFinished]);

  if (visible.length === 0) return null;

  // Sort: errors first, then active/uploading, then queued, then completed
  const sorted = [...visible].sort((a, b) => {
    const rank = (s: UploadTaskState["status"]) =>
      s === "error" ? 0 : s === "uploading" ? 1 : s === "queued" ? 2 : 3;

    return rank(a.status) - rank(b.status);
  });

  const headline =
    stats.active > 0
      ? stats.total === 1
        ? `Uploading ${visible[0]!.filename}`
        : `Uploading ${stats.completed} of ${stats.total} files`
      : stats.failed > 0
        ? `${stats.completed} uploaded · ${stats.failed} failed`
        : stats.total === 1
          ? `Uploaded ${visible[0]!.filename}`
          : `Uploaded ${stats.completed} files`;

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="fixed right-4 bottom-4 z-40 w-80 overflow-hidden rounded-xl border border-border bg-card shadow-xl sm:w-96"
    >
      {/* Compact Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {stats.active > 0 ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
          ) : stats.failed > 0 ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
          )}
          <div className="min-w-0">
            <div className="truncate font-mono text-xs font-medium text-foreground">{headline}</div>
            <div className="font-mono text-[10px] text-muted-foreground">
              {stats.active > 0
                ? `${formatBytes(stats.loadedBytes)} / ${formatBytes(stats.totalBytes)} · ${stats.pct}%`
                : allSucceeded
                  ? hovered
                    ? "Auto-clear paused"
                    : `${formatBytes(stats.totalBytes)} · clearing shortly`
                  : `${formatBytes(stats.totalBytes)}`}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <HintTooltip content={expanded ? "Collapse list" : "Show files"}>
            <button
              type="button"
              onClick={() => setExpandedOverride(!expanded)}
              aria-label={expanded ? "Collapse list" : "Show files"}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {expanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
            </button>
          </HintTooltip>
          {stats.active === 0 && (
            <HintTooltip content="Dismiss">
              <button
                type="button"
                onClick={onClearFinished}
                aria-label="Dismiss"
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </HintTooltip>
          )}
        </div>
      </div>

      {/* Overall Progress Bar */}
      <div className="h-1 w-full bg-secondary">
        <div
          className={cn(
            "h-full transition-all duration-200",
            stats.failed > 0 && stats.active === 0
              ? "bg-destructive"
              : allSucceeded
                ? "bg-emerald-500"
                : "bg-primary",
          )}
          style={{ width: `${stats.pct}%` }}
        />
      </div>

      {/* Expandable File Details */}
      {expanded && (
        <div className="max-h-56 divide-y divide-border/50 overflow-y-auto border-t border-border/60">
          {sorted.map((u) => {
            const pct =
              u.size > 0
                ? Math.min(100, Math.round((u.loaded / u.size) * 100))
                : u.status === "completed"
                  ? 100
                  : 0;

            const paused = isPaused(u.id);

            return (
              <div
                key={u.id}
                className="flex items-center justify-between gap-2 px-3 py-1.5 font-mono text-[10.5px]"
              >
                <div className="min-w-0 flex-1">
                  <HintTooltip content={u.filename}>
                    <div className="truncate text-foreground">{u.filename}</div>
                  </HintTooltip>
                  {u.status === "error" && u.error && (
                    <div className="truncate text-[10px] text-destructive">{u.error}</div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={cn(
                      "text-[10px]",
                      u.status === "error"
                        ? "text-destructive"
                        : u.status === "completed"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-muted-foreground",
                    )}
                  >
                    {u.status === "error"
                      ? "Failed"
                      : u.status === "completed"
                        ? "Done"
                        : u.status === "queued"
                          ? "Queued"
                          : `${pct}%`}
                  </span>
                  {u.status === "uploading" && (
                    <>
                      <HintTooltip content={paused ? "Resume" : "Pause"}>
                        <button
                          type="button"
                          onClick={() => onTogglePause(u.id)}
                          aria-label={paused ? "Resume" : "Pause"}
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                        </button>
                      </HintTooltip>
                      <HintTooltip content="Cancel">
                        <button
                          type="button"
                          onClick={() => onCancel(u.id)}
                          aria-label="Cancel"
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </HintTooltip>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
