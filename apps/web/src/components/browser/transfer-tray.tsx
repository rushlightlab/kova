import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pause,
  Play,
  RotateCw,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { HintTooltip } from "@/components/ui/tooltip";
import type { ConflictChoice } from "@/hooks/use-uploads";
import { formatBytes, type UploadTaskState } from "@/lib/uploader";
import { cn } from "@/lib/utils";

const AUTO_DISMISS_MS = 4000;

export interface TrayStats {
  total: number;
  completed: number;
  failed: number;
  active: number;
  /** Waiting on a Keep both / Replace / Skip decision. */
  waiting: number;
  totalBytes: number;
  loadedBytes: number;
  pct: number;
}

/** Totals for the tray header. Cancelled uploads are not shown or counted. */
export function computeTrayStats(uploads: readonly UploadTaskState[]): TrayStats {
  let completed = 0;
  let failed = 0;
  let active = 0;
  let waiting = 0;
  let totalBytes = 0;
  let loadedBytes = 0;
  let total = 0;

  for (const u of uploads) {
    if (u.status === "cancelled") continue;

    total++;
    totalBytes += u.size;

    if (u.status === "completed") {
      completed++;
      loadedBytes += u.size;
    } else if (u.status === "error") {
      failed++;
    } else if (u.conflict) {
      waiting++;
    } else {
      active++;
      loadedBytes += Math.min(u.loaded, u.size);
    }
  }

  const pct =
    totalBytes > 0
      ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
      : total > 0 && active === 0
        ? 100
        : 0;

  return { total, completed, failed, active, waiting, totalBytes, loadedBytes, pct };
}

function statusRank(u: UploadTaskState): number {
  if (u.conflict) return 0;

  if (u.status === "error") return 1;

  if (u.status === "uploading" || u.status === "paused") return 2;

  return u.status === "queued" ? 3 : 4;
}

const MODE_LABELS: Record<UploadTaskState["mode"], string> = {
  single: "single PUT",
  multipart: "multipart",
  proxy: "via Kova",
};

/**
 * Bottom-right stack for the uploads and background-jobs trays. Phones pin it to
 * the viewport above the upload button; from `md` up it sits in the corner of the
 * nearest positioned ancestor (the browser list pane), so a docked inspector beside
 * the list is never covered.
 */
export function TrayStack({ children }: { children: React.ReactNode }) {
  return (
    <div className="pointer-events-none fixed right-4 bottom-20 left-4 z-40 flex flex-col gap-2 sm:left-auto sm:w-96 md:absolute md:bottom-4 md:max-w-[calc(100%-2rem)]">
      {children}
    </div>
  );
}

export interface TransferTrayProps {
  uploads: UploadTaskState[];
  isPaused: (taskId: string) => boolean;
  onTogglePause: (taskId: string) => void;
  onCancel: (taskId: string) => void;
  onRetry: (taskId: string) => void;
  onResolveConflict: (taskId: string, choice: ConflictChoice, applyToAll: boolean) => void;
  onClearFinished: () => void;
  /** Replacing an existing file needs edit access; null when allowed. */
  replaceDeniedReason?: string | null;
}

export function TransferTray({
  uploads,
  isPaused,
  onTogglePause,
  onCancel,
  onRetry,
  onResolveConflict,
  onClearFinished,
  replaceDeniedReason = null,
}: TransferTrayProps) {
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  const [hovered, setHovered] = useState(false);
  const [applyToAll, setApplyToAll] = useState(false);
  const visible = useMemo(() => uploads.filter((u) => u.status !== "cancelled"), [uploads]);
  const stats = useMemo(() => computeTrayStats(visible), [visible]);

  const expanded =
    visible.length === 0 ? false : stats.waiting > 0 || (expandedOverride ?? visible.length <= 3);

  // Auto-dismiss cleanly after cooldown when all transfers succeed (pauses while hovered)
  const allSucceeded =
    stats.total > 0 && stats.active === 0 && stats.failed === 0 && stats.waiting === 0;

  useEffect(() => {
    if (!allSucceeded || hovered) return;

    const timer = window.setTimeout(onClearFinished, AUTO_DISMISS_MS);

    return () => window.clearTimeout(timer);
  }, [allSucceeded, hovered, onClearFinished]);

  if (visible.length === 0) return null;

  const sorted = [...visible].sort((a, b) => statusRank(a) - statusRank(b));

  const headline =
    stats.active > 0
      ? stats.total === 1
        ? `Uploading ${visible[0]!.filename}`
        : `Uploading ${stats.completed} of ${stats.total} files`
      : stats.waiting > 0
        ? `${stats.waiting} file${stats.waiting === 1 ? "" : "s"} already exist${stats.waiting === 1 ? "s" : ""}`
        : stats.failed > 0
          ? `${stats.completed} uploaded · ${stats.failed} failed`
          : stats.total === 1
            ? `Uploaded ${visible[0]!.filename}`
            : `Uploaded ${stats.completed} files`;

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      role="region"
      aria-label="Uploads"
      className="pointer-events-auto w-full overflow-hidden rounded-xl border border-border bg-card shadow-xl"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {stats.active > 0 ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
          ) : stats.failed > 0 || stats.waiting > 0 ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
          )}
          <div className="min-w-0">
            <div className="truncate font-mono text-xs font-medium text-foreground">{headline}</div>
            <div className="font-mono text-[10px] text-muted-foreground" aria-live="polite">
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
          {stats.active === 0 && stats.waiting === 0 && (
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

      {expanded && (
        <div className="max-h-64 divide-y divide-border/50 overflow-y-auto border-t border-border/60">
          {sorted.map((u) =>
            u.conflict ? (
              <ConflictRow
                key={u.id}
                upload={u}
                showApplyToAll={stats.waiting > 1}
                replaceDeniedReason={replaceDeniedReason}
                applyToAll={applyToAll}
                onApplyToAllChange={setApplyToAll}
                onResolve={(choice) => onResolveConflict(u.id, choice, applyToAll)}
              />
            ) : (
              <TransferRow
                key={u.id}
                upload={u}
                paused={isPaused(u.id)}
                onTogglePause={() => onTogglePause(u.id)}
                onCancel={() => onCancel(u.id)}
                onRetry={() => onRetry(u.id)}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}

function RowIconButton({
  label,
  onClick,
  destructive = false,
  children,
}: {
  label: string;
  onClick: () => void;
  destructive?: boolean;
  children: React.ReactNode;
}) {
  return (
    <HintTooltip content={label}>
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        className={cn(
          "rounded p-0.5 text-muted-foreground hover:bg-muted",
          destructive ? "hover:text-destructive" : "hover:text-foreground",
        )}
      >
        {children}
      </button>
    </HintTooltip>
  );
}

function TransferRow({
  upload: u,
  paused,
  onTogglePause,
  onCancel,
  onRetry,
}: {
  upload: UploadTaskState;
  paused: boolean;
  onTogglePause: () => void;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const pct =
    u.size > 0
      ? Math.min(100, Math.round((u.loaded / u.size) * 100))
      : u.status === "completed"
        ? 100
        : 0;

  const inFlight = u.status === "uploading" || u.status === "paused";

  const statusLabel =
    u.status === "error"
      ? "Failed"
      : u.status === "completed"
        ? "Done"
        : u.status === "queued"
          ? "Queued"
          : paused
            ? `Paused · ${pct}%`
            : `${pct}%`;

  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1.5 font-mono text-[10.5px]">
      <div className="min-w-0 flex-1">
        <HintTooltip content={u.filename}>
          <div className="truncate text-foreground">{u.filename}</div>
        </HintTooltip>
        {u.status === "error" && u.error ? (
          <div className="truncate text-[10px] text-destructive">{u.error}</div>
        ) : (
          inFlight && <div className="text-[10px] text-muted-foreground">{MODE_LABELS[u.mode]}</div>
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
          {statusLabel}
        </span>
        {u.status === "error" && (
          <Button variant="outline" size="xs" className="h-5 px-1.5 text-[10px]" onClick={onRetry}>
            <RotateCw className="h-2.5 w-2.5" />
            <span>Retry</span>
          </Button>
        )}
        {inFlight && u.mode === "multipart" && (
          <RowIconButton label={paused ? "Resume" : "Pause"} onClick={onTogglePause}>
            {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
          </RowIconButton>
        )}
        {u.status !== "completed" && (
          <RowIconButton
            label={inFlight ? "Cancel upload" : "Remove from list"}
            onClick={onCancel}
            destructive
          >
            <X className="h-3 w-3" />
          </RowIconButton>
        )}
      </div>
    </div>
  );
}

function ConflictRow({
  upload: u,
  showApplyToAll,
  replaceDeniedReason,
  applyToAll,
  onApplyToAllChange,
  onResolve,
}: {
  upload: UploadTaskState;
  showApplyToAll: boolean;
  replaceDeniedReason: string | null;
  applyToAll: boolean;
  onApplyToAllChange: (value: boolean) => void;
  onResolve: (choice: ConflictChoice) => void;
}) {
  const applyId = `apply-all-${u.id}`;

  return (
    <div
      className="space-y-1.5 bg-amber-500/5 px-3 py-2 font-mono text-[10.5px]"
      role="group"
      aria-label={`${u.filename} already exists`}
    >
      <div className="truncate text-foreground">
        <span className="font-medium">{u.filename}</span>
        <span className="text-muted-foreground"> already exists</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="outline" size="xs" onClick={() => onResolve("keep-both")}>
          Keep both
        </Button>
        <HintTooltip content={replaceDeniedReason} wrapDisabled={Boolean(replaceDeniedReason)}>
          <Button
            variant="outline"
            size="xs"
            disabled={Boolean(replaceDeniedReason)}
            onClick={() => onResolve("replace")}
          >
            Replace
          </Button>
        </HintTooltip>
        <Button variant="ghost" size="xs" onClick={() => onResolve("skip")}>
          Skip
        </Button>
        {showApplyToAll && (
          <div className="ml-auto flex items-center gap-1.5">
            <Checkbox
              id={applyId}
              checked={applyToAll}
              onCheckedChange={(v) => onApplyToAllChange(Boolean(v))}
            />
            <Label htmlFor={applyId} className="text-[10px] font-normal text-muted-foreground">
              Apply to all
            </Label>
          </div>
        )}
      </div>
    </div>
  );
}
