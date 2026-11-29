import { useState } from "react";
import { AlertTriangle, Ban, CheckCircle2, ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import type { JobDto } from "@/lib/api";
import { describeObjectJob, type ObjectJobView } from "@/lib/object-jobs";
import { cn } from "@/lib/utils";

export interface JobsTrayProps {
  jobs: readonly JobDto[];
  onCancel: (id: string) => void;
  onDismiss: (id: string) => void;
  onClearFinished: () => void;
}

/**
 * Live progress for the folder delete/move, bulk rename and copy jobs the
 * user started, with cancel and a result summary that lists failed keys.
 */
export function JobsTray({ jobs, onCancel, onDismiss, onClearFinished }: JobsTrayProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (jobs.length === 0) return null;

  const views = jobs.map((job) => ({ job, view: describeObjectJob(job) }));
  const active = views.filter(({ view }) => !view.finished).length;

  const failed = views.filter(
    ({ job, view }) => job.status === "failed" || view.result.failed > 0,
  ).length;

  const headline =
    active > 0
      ? active === 1
        ? `${views.find(({ view }) => !view.finished)!.view.title} in progress`
        : `${active} jobs in progress`
      : failed > 0
        ? `${jobs.length === 1 ? "Job" : `${jobs.length} jobs`} finished · ${failed} with problems`
        : `${jobs.length === 1 ? views[0]!.view.title : `${jobs.length} jobs`} finished`;

  return (
    <div
      role="region"
      aria-label="Background jobs"
      className="pointer-events-auto w-full overflow-hidden rounded-xl border border-border bg-card shadow-xl"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {active > 0 ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
          ) : failed > 0 ? (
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
          <HintTooltip content={collapsed ? "Show jobs" : "Collapse list"}>
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              aria-label={collapsed ? "Show jobs" : "Collapse jobs"}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {collapsed ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </HintTooltip>
          {active === 0 && (
            <HintTooltip content="Clear finished jobs">
              <button
                type="button"
                onClick={onClearFinished}
                aria-label="Clear finished jobs"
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
          {views.map(({ job, view }) => (
            <JobRow
              key={job.id}
              job={job}
              view={view}
              onCancel={() => onCancel(job.id)}
              onDismiss={() => onDismiss(job.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const STATUS_LABELS: Record<JobDto["status"], string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

function JobRow({
  job,
  view,
  onCancel,
  onDismiss,
}: {
  job: JobDto;
  view: ObjectJobView;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  const [showFailures, setShowFailures] = useState(false);
  const { result } = view;
  const hasProblems = job.status === "failed" || result.failed > 0;

  return (
    <div
      className="space-y-1.5 px-3 py-2 font-mono text-[10.5px]"
      role="group"
      aria-label={`${view.title} ${view.target}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs text-foreground">{view.title}</div>
          <HintTooltip content={view.target}>
            <div className="truncate text-[10px] text-muted-foreground">{view.target}</div>
          </HintTooltip>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span
            className={cn(
              "text-[10px]",
              job.status === "failed"
                ? "text-destructive"
                : job.status === "succeeded"
                  ? hasProblems
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-emerald-600 dark:text-emerald-400"
                  : "text-muted-foreground",
            )}
          >
            {job.cancelRequested && !view.finished ? "Cancelling…" : STATUS_LABELS[job.status]}
          </span>
          {view.finished ? (
            <HintTooltip content="Dismiss">
              <button
                type="button"
                onClick={onDismiss}
                aria-label={`Dismiss ${view.title}`}
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </HintTooltip>
          ) : (
            <Button
              variant="ghost"
              size="xs"
              className="h-5 px-1.5 text-[10px]"
              disabled={job.cancelRequested}
              onClick={onCancel}
            >
              <Ban className="h-2.5 w-2.5" />
              <span>Cancel</span>
            </Button>
          )}
        </div>
      </div>

      {!view.finished && (
        <div
          role="progressbar"
          aria-label={`${view.title} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={view.percent ?? undefined}
          className="h-1 w-full overflow-hidden rounded-full bg-secondary"
        >
          <div
            className={cn(
              "h-full rounded-full bg-primary transition-[width] duration-500",
              view.percent === null && "w-1/3 animate-pulse",
            )}
            style={view.percent === null ? undefined : { width: `${view.percent}%` }}
          />
        </div>
      )}

      <div className="text-[10px] text-muted-foreground">{view.summary}</div>

      {job.status === "failed" && job.error && (
        <div className="text-[10px] break-words text-destructive">{job.error}</div>
      )}

      {result.failures.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowFailures(!showFailures)}
            className="text-[10px] text-destructive underline-offset-2 hover:underline"
          >
            {showFailures
              ? "Hide failed items"
              : `Show failed items (${result.failed.toLocaleString()})`}
          </button>
          {showFailures && (
            <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto rounded-md bg-destructive/5 p-1.5">
              {result.failures.map((failure) => (
                <li key={failure.key} className="break-all text-[10px]">
                  <span className="text-foreground">{failure.key}</span>
                  <span className="text-muted-foreground"> · {failure.message}</span>
                </li>
              ))}
              {result.failuresTruncated && (
                <li className="text-[10px] text-muted-foreground">
                  Showing the first {result.failures.length} of {result.failed.toLocaleString()}.
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
