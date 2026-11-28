import { useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ListChecks, X } from "lucide-react";
import { toast } from "sonner";
import {
  backupJobResultSchema,
  JOB_TYPE_LABELS,
  jobTypeLabel,
  reindexJobResultSchema,
} from "@kova/shared/jobs";
import { isObjectJobType } from "@kova/shared/object-jobs";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import type { DataTableColumnDef, FacetedFilterConfig } from "@/components/data-table/types";
import { useServerTable } from "@/components/data-table/use-server-table";
import { InlineError } from "@/components/inline-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import { ApiError, isJobFinished, jobsApi, type JobDto } from "@/lib/api";
import { describeObjectJob } from "@/lib/object-jobs";
import { formatRelative } from "@/lib/relative-time";
import { formatBytes } from "@/lib/uploader";
import { cn } from "@/lib/utils";
import { SystemCard } from "./system-card";

const JOB_STATUS_BADGES = new Map<
  JobDto["status"],
  "signal" | "concrete" | "emerald" | "destructive" | "amber"
>([
  ["queued", "concrete"],
  ["running", "signal"],
  ["succeeded", "emerald"],
  ["failed", "destructive"],
  ["cancelled", "amber"],
]);

const JOB_STATUS_LABELS = new Map<JobDto["status"], string>([
  ["queued", "Queued"],
  ["running", "Running"],
  ["succeeded", "Done"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
]);

const JOB_FILTERS: FacetedFilterConfig[] = [
  {
    id: "status",
    title: "Status",
    options: [...JOB_STATUS_LABELS].map(([value, label]) => ({ value, label })),
  },
  {
    id: "type",
    title: "Type",
    options: Object.entries(JOB_TYPE_LABELS).map(([value, label]) => ({ value, label })),
  },
];

/** Poll fast while a job on the visible page is queued or running, slowly otherwise. */
const ACTIVE_POLL_MS = 2000;
const IDLE_POLL_MS = 10_000;

/** Human title, target and progress text for a background job row. */
export interface JobDescription {
  title: string;
  target: string;
  progress: string;
}

export function describeJob(job: JobDto): JobDescription {
  const current = job.progressCurrent.toLocaleString();
  const total = job.progressTotal !== null ? job.progressTotal.toLocaleString() : null;

  if (job.type === "bucket.reindex") {
    const connection = String(job.params["connectionName"] ?? "connection");
    const bucket = String(job.params["bucket"] ?? "");

    return {
      title: "Reindex",
      target: `${connection} / ${bucket}`,
      progress: total ? `${current} / ${total} keys` : `${current} keys`,
    };
  }

  if (job.type === "system.backup") {
    const name = job.result?.["name"];

    return {
      title: "Database backup",
      target: name ? String(name) : String(job.params["trigger"] ?? "manual"),
      progress: total ? `step ${current} of ${total}` : "",
    };
  }

  if (isObjectJobType(job.type)) {
    const view = describeObjectJob(job);

    return { title: view.title, target: view.target, progress: view.summary };
  }

  const words = jobTypeLabel(job.type);

  return {
    title: words.charAt(0).toUpperCase() + words.slice(1),
    target: "",
    progress: total ? `${current} / ${total}` : current,
  };
}

/** Progress text while active; the result tally (including failures) once finished. */
export function describeJobOutcome(job: JobDto): string {
  if (job.status === "queued") return "Waiting to start";

  const { progress } = describeJob(job);

  if (!isJobFinished(job) || isObjectJobType(job.type)) return progress;

  if (job.type === "bucket.reindex") {
    const { indexedCount, removedCount } = reindexJobResultSchema.parse(job.result ?? {});

    if (indexedCount === null) return progress;

    return `${indexedCount.toLocaleString()} keys indexed · ${(removedCount ?? 0).toLocaleString()} removed`;
  }

  if (job.type === "system.backup") {
    const { size, copiedTo, copyError } = backupJobResultSchema.parse(job.result ?? {});

    if (size === null) return progress;

    const parts = [formatBytes(size)];

    if (copiedTo) parts.push(`copied to ${copiedTo}`);

    if (copyError) parts.push("copy failed");

    return parts.join(" · ");
  }

  return progress;
}

interface JobFailureList {
  failures: Array<{ key: string; message: string }>;
  truncated: boolean;
}

function jobFailures(job: JobDto): JobFailureList {
  if (!isObjectJobType(job.type)) return { failures: [], truncated: false };

  const { result } = describeObjectJob(job);

  return { failures: result.failures, truncated: result.failuresTruncated };
}

function hasJobDetails(job: JobDto): boolean {
  return job.status === "failed" || jobFailures(job).failures.length > 0;
}

export function JobProgressBar({ job }: { job: JobDto }) {
  const total = job.progressTotal;
  const done = isJobFinished(job);

  const pct =
    total && total > 0 ? Math.min(100, Math.round((job.progressCurrent / total) * 100)) : null;

  return (
    <div
      role="progressbar"
      aria-label={`${describeJob(job).title} progress`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct ?? undefined}
      className="h-1.5 w-full overflow-hidden rounded-full bg-secondary"
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-500",
          job.status === "failed" ? "bg-destructive" : "bg-primary",
          pct === null && !done && "w-1/3 animate-pulse",
        )}
        style={pct !== null ? { width: `${pct}%` } : done ? { width: "100%" } : undefined}
      />
    </div>
  );
}

function RelativeTime({ at }: { at: number | null }) {
  if (!at) return <span className="font-mono text-[11px] text-muted-foreground">—</span>;

  return (
    <HintTooltip content={new Date(at).toLocaleString()}>
      <span className="font-mono text-[11px] whitespace-nowrap text-muted-foreground">
        {formatRelative(at)}
      </span>
    </HintTooltip>
  );
}

function JobDetails({ job }: { job: JobDto }) {
  const { failures, truncated } = jobFailures(job);

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3 font-mono text-[11px]">
      {job.error && (
        <div className="break-words text-destructive">
          <span className="text-muted-foreground">Error: </span>
          {job.error}
        </div>
      )}
      {failures.length > 0 && (
        <div className="space-y-1">
          <div className="text-muted-foreground">
            Failed keys ({failures.length.toLocaleString()}
            {truncated ? "+, list truncated" : ""})
          </div>
          <ul className="max-h-48 space-y-0.5 overflow-y-auto">
            {failures.map((failure) => (
              <li key={failure.key} className="break-all">
                <span className="text-foreground">{failure.key}</span>
                <span className="text-muted-foreground"> · {failure.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!job.error && failures.length === 0 && (
        <div className="text-muted-foreground">No error details were recorded.</div>
      )}
      <div className="text-[10px] text-muted-foreground">ID: {job.id}</div>
    </div>
  );
}

export function JobsCard() {
  const queryClient = useQueryClient();
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const serverState = useServerTable({
    defaultPageSize: 10,
    defaultSortBy: "createdAt",
    defaultSortDesc: true,
  });

  const statusCsv = serverState.getFilterCsv("status");
  const typeCsv = serverState.getFilterCsv("type");

  const jobsQuery = useQuery({
    queryKey: ["jobs", "table", serverState.queryParams, statusCsv, typeCsv],
    queryFn: () => jobsApi.list({ ...serverState.queryParams, status: statusCsv, type: typeCsv }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      query.state.data?.jobs.some((job) => !isJobFinished(job)) ? ACTIVE_POLL_MS : IDLE_POLL_MS,
  });

  const jobs = jobsQuery.data?.jobs ?? [];
  const pagination = jobsQuery.data?.pagination;
  const running = (jobsQuery.data?.active ?? 0) + (jobsQuery.data?.queued ?? 0);

  const columns = useMemo<DataTableColumnDef<JobDto>[]>(() => {
    const cancel = async (job: JobDto) => {
      setCancelling(job.id);

      try {
        await jobsApi.cancel(job.id);
        await queryClient.invalidateQueries({ queryKey: ["jobs"] });
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Could not cancel job");
      } finally {
        setCancelling(null);
      }
    };

    return [
      {
        id: "job",
        enableSorting: false,
        enableHiding: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Job" />,
        cell: ({ row }) => {
          const info = describeJob(row.original);

          return (
            <div className="min-w-0 space-y-0.5">
              <div className="font-mono text-xs font-medium text-foreground">{info.title}</div>
              {info.target && (
                <HintTooltip content={info.target}>
                  <div className="max-w-[260px] truncate font-mono text-[10px] text-muted-foreground">
                    {info.target}
                  </div>
                </HintTooltip>
              )}
            </div>
          );
        },
      },
      {
        id: "status",
        accessorKey: "status",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
        cell: ({ row }) => {
          const job = row.original;

          return (
            <Badge variant={JOB_STATUS_BADGES.get(job.status) ?? "concrete"}>
              {job.cancelRequested && !isJobFinished(job)
                ? "Cancelling"
                : JOB_STATUS_LABELS.get(job.status)}
            </Badge>
          );
        },
      },
      {
        id: "type",
        accessorKey: "type",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Type" />,
        cell: ({ row }) => (
          <span className="font-mono text-[11px] whitespace-nowrap text-muted-foreground">
            {jobTypeLabel(row.original.type)}
          </span>
        ),
      },
      {
        id: "progress",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Progress" />,
        cell: ({ row }) => {
          const job = row.original;
          const outcome = describeJobOutcome(job);

          return (
            <div className="w-40 min-w-0 space-y-1 sm:w-48">
              {job.status === "running" && <JobProgressBar job={job} />}
              {outcome && (
                <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                  {outcome}
                </div>
              )}
              {job.status === "failed" && job.error && (
                <div className="truncate font-mono text-[10.5px] text-destructive">{job.error}</div>
              )}
            </div>
          );
        },
      },
      {
        id: "startedBy",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Started by" />,
        cell: ({ row }) => (
          <span className="font-mono text-[11px] whitespace-nowrap text-muted-foreground">
            {row.original.createdByName ?? (row.original.createdBy ? "Unknown user" : "Scheduled")}
          </span>
        ),
      },
      {
        id: "createdAt",
        accessorKey: "createdAt",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Created" />,
        cell: ({ row }) => <RelativeTime at={row.original.createdAt} />,
      },
      {
        id: "finishedAt",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Finished" />,
        cell: ({ row }) => <RelativeTime at={row.original.finishedAt} />,
      },
      {
        id: "actions",
        enableSorting: false,
        enableHiding: false,
        header: () => <div className="text-right">Actions</div>,
        cell: ({ row }) => {
          const job = row.original;
          const { title } = describeJob(job);
          const open = expandedId === job.id;

          return (
            <div className="flex items-center justify-end gap-1">
              {!isJobFinished(job) && (
                <HintTooltip content="Cancel job">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    aria-label={`Cancel ${title}`}
                    disabled={cancelling === job.id || job.cancelRequested}
                    onClick={() => void cancel(job)}
                  >
                    <X strokeWidth={1.5} className="h-3.5 w-3.5" />
                  </Button>
                </HintTooltip>
              )}
              {hasJobDetails(job) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-7 px-2 font-mono text-[11px]"
                  aria-expanded={open}
                  onClick={() => setExpandedId(open ? null : job.id)}
                >
                  <span>{open ? "Hide details" : "Show details"}</span>
                  <ChevronDown
                    className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")}
                  />
                </Button>
              )}
            </div>
          );
        },
      },
    ];
  }, [cancelling, expandedId, queryClient]);

  return (
    <SystemCard
      icon={<ListChecks strokeWidth={1.5} className="h-4 w-4 text-primary" />}
      title="Background jobs"
      badge={running > 0 ? <Badge variant="signal">{running} running</Badge> : undefined}
    >
      {jobsQuery.isError ? (
        <InlineError
          error={jobsQuery.error}
          fallback="Could not load jobs."
          onRetry={() => void jobsQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={jobs}
          totalRows={pagination?.total ?? jobs.length}
          pageCount={pagination?.pageCount ?? 1}
          serverState={serverState}
          loading={jobsQuery.isLoading}
          fetching={jobsQuery.isPlaceholderData}
          searchPlaceholder="Search job, target, or user..."
          facetedFilters={JOB_FILTERS}
          getRowId={(row) => row.id}
          expandedRowId={expandedId}
          renderExpandedRow={(job) => <JobDetails job={job} />}
          emptyState={
            <div className="font-mono text-xs text-muted-foreground">
              {serverState.hasActiveFilters
                ? "No matching jobs."
                : "No background jobs yet. Reindexing, backups, folder moves and copies show up here."}
            </div>
          }
        />
      )}
    </SystemCard>
  );
}
