import { useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Database,
  Download,
  ListChecks,
  Loader2,
  Send,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { BackupSettings } from "@kova/shared/schemas";
import { InlineError } from "@/components/inline-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useBucketOptions } from "@/hooks/use-bucket-options";
import {
  activityApi,
  ApiError,
  connectionsApi,
  isJobFinished,
  jobsApi,
  LATEST_BACKUP_DOWNLOAD_URL,
  systemApi,
  type JobDto,
  type MultipartBucketSummaryDto,
} from "@/lib/api";
import { formatBytes } from "@/lib/uploader";
import { describeObjectJob } from "@/lib/object-jobs";
import { isObjectJobType } from "@kova/shared/object-jobs";
import { cn } from "@/lib/utils";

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

function formatRelative(at: number | null): string {
  if (!at) return "never";

  const diffSec = Math.round((Date.now() - at) / 1000);

  if (diffSec < 0) {
    const ahead = -diffSec;

    if (ahead < 3600) return `in ${Math.max(1, Math.round(ahead / 60))}m`;

    if (ahead < 86_400) return `in ${Math.round(ahead / 3600)}h`;

    return `in ${Math.round(ahead / 86_400)}d`;
  }

  if (diffSec < 60) return "just now";

  if (diffSec < 3600) return `${Math.round(diffSec / 60)}m ago`;

  if (diffSec < 86_400) return `${Math.round(diffSec / 3600)}h ago`;

  return `${Math.round(diffSec / 86_400)}d ago`;
}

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

  const words = job.type.replace(/[._-]+/g, " ").trim();

  return {
    title: words.charAt(0).toUpperCase() + words.slice(1),
    target: "",
    progress: total ? `${current} / ${total}` : current,
  };
}

function SystemCard({
  icon,
  title,
  badge,
  action,
  children,
}: {
  icon: ReactNode;
  title: string;
  badge?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card">
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2 font-display text-sm font-bold">
          {icon}
          <span className="truncate">{title}</span>
          {badge}
        </div>
        {action}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

function StatRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-0.5 py-1.5 font-mono text-[11px] sm:grid-cols-[140px_1fr] sm:gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words text-foreground">{children}</span>
    </div>
  );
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

function JobsCard() {
  const queryClient = useQueryClient();
  const [cancelling, setCancelling] = useState<string | null>(null);

  const jobsQuery = useQuery({
    queryKey: ["jobs", "list"],
    queryFn: () => jobsApi.list({ limit: 15 }),
    refetchInterval: (query) => {
      const data = query.state.data;

      return data && data.active + data.queued > 0 ? 1500 : 10_000;
    },
  });

  const jobs = jobsQuery.data?.jobs ?? [];
  const running = (jobsQuery.data?.active ?? 0) + (jobsQuery.data?.queued ?? 0);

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
      ) : jobs.length === 0 ? (
        <p className="font-mono text-xs text-muted-foreground">
          {jobsQuery.isLoading
            ? "Loading…"
            : "No background jobs yet. Reindexing, backups, folder moves and copies show up here."}
        </p>
      ) : (
        <ul className="-my-2 divide-y divide-border">
          {jobs.map((job) => {
            const info = describeJob(job);
            const active = !isJobFinished(job);

            return (
              <li key={job.id} className="grid gap-1.5 py-2.5 font-mono text-xs">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-medium text-foreground">{info.title}</span>
                    {info.target && (
                      <span className="truncate text-muted-foreground">· {info.target}</span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge variant={JOB_STATUS_BADGES.get(job.status) ?? "concrete"}>
                      {job.cancelRequested && active
                        ? "Cancelling"
                        : JOB_STATUS_LABELS.get(job.status)}
                    </Badge>
                    {active && (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Cancel ${info.title}`}
                        disabled={cancelling === job.id || job.cancelRequested}
                        onClick={() => void cancel(job)}
                      >
                        <X strokeWidth={1.5} className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
                {active && <JobProgressBar job={job} />}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-muted-foreground">
                  {info.progress && <span>{info.progress}</span>}
                  <span>
                    {job.createdByName ? `started by ${job.createdByName}` : "scheduled"} ·{" "}
                    {formatRelative(job.startedAt ?? job.createdAt)}
                  </span>
                  {job.error && <span className="text-destructive">{job.error}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </SystemCard>
  );
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function BackupsCard() {
  const queryClient = useQueryClient();
  const [edited, setEdited] = useState<BackupSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [startingBackup, setStartingBackup] = useState(false);

  const backupsQuery = useQuery({
    queryKey: ["system", "backups"],
    queryFn: systemApi.backups,
    refetchInterval: (query) => {
      const job = query.state.data?.lastJob;

      return job && !isJobFinished(job) ? 1500 : false;
    },
  });

  const connectionsQuery = useQuery({
    queryKey: ["connections"],
    queryFn: () => connectionsApi.list(),
  });

  const overview = backupsQuery.data;

  const draft = edited ?? overview?.settings ?? null;

  const connections = connectionsQuery.data?.connections ?? [];
  const target = draft?.copyTarget ?? null;
  const targetConnection = connections.find((c) => c.id === target?.connectionId);

  const bucketOptions = useBucketOptions(
    target?.connectionId ?? "",
    targetConnection?.allowedBuckets,
    Boolean(target?.connectionId),
  );

  if (backupsQuery.isError) {
    return (
      <SystemCard
        icon={<Database strokeWidth={1.5} className="h-4 w-4 text-primary" />}
        title="Database backups"
      >
        <InlineError
          error={backupsQuery.error}
          fallback="Could not load backups."
          onRetry={() => void backupsQuery.refetch()}
        />
      </SystemCard>
    );
  }

  const lastJob = overview?.lastJob ?? null;
  const backupRunning = Boolean(lastJob && !isJobFinished(lastJob));

  const backUpNow = async () => {
    setStartingBackup(true);

    try {
      await systemApi.backupNow();
      toast.success("Backup started");
      await queryClient.invalidateQueries({ queryKey: ["system", "backups"] });
      await queryClient.invalidateQueries({ queryKey: ["jobs"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not start backup");
    } finally {
      setStartingBackup(false);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();

    if (!draft) return;
    setSaving(true);

    try {
      const res = await systemApi.saveBackupSettings(draft);
      setEdited(res.settings);
      toast.success("Backup settings saved");
      await queryClient.invalidateQueries({ queryKey: ["system", "backups"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save backup settings");
    } finally {
      setSaving(false);
    }
  };

  const update = (patch: Partial<BackupSettings>) => {
    if (draft) setEdited({ ...draft, ...patch });
  };

  return (
    <SystemCard
      icon={<Database strokeWidth={1.5} className="h-4 w-4 text-primary" />}
      title="Database backups"
      action={
        <Button
          variant="outline"
          size="xs"
          disabled={!overview?.supported || startingBackup || backupRunning}
          onClick={() => void backUpNow()}
        >
          {backupRunning || startingBackup ? (
            <Loader2 strokeWidth={1.5} className="h-3 w-3 animate-spin" />
          ) : (
            <Archive strokeWidth={1.5} className="h-3 w-3" />
          )}
          <span>{backupRunning ? "Backing up…" : "Back up now"}</span>
        </Button>
      }
    >
      {!overview || !draft ? (
        <p className="font-mono text-xs text-muted-foreground">Loading…</p>
      ) : !overview.supported ? (
        <p className="font-mono text-xs text-muted-foreground">{overview.reason}</p>
      ) : (
        <form className="space-y-3" onSubmit={(e) => void save(e)}>
          <div className="-my-1.5 divide-y divide-border/60">
            <StatRow label="Last backup">
              {overview.latest ? (
                <span className="inline-flex flex-wrap items-center gap-x-2">
                  <span>{overview.latest.name}</span>
                  <span className="text-muted-foreground">
                    {formatBytes(overview.latest.size)} ·{" "}
                    {formatRelative(overview.latest.createdAt)}
                  </span>
                  <a
                    href={LATEST_BACKUP_DOWNLOAD_URL}
                    download
                    className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                  >
                    <Download strokeWidth={1.5} className="h-3 w-3" />
                    Download
                  </a>
                </span>
              ) : (
                <span className="text-muted-foreground">No backups yet</span>
              )}
            </StatRow>
            {lastJob?.status === "failed" && (
              <StatRow label="Last run">
                <span className="text-destructive">{lastJob.error}</span>
              </StatRow>
            )}
            <StatRow label="Next scheduled">
              {overview.nextScheduledAt
                ? `${new Date(overview.nextScheduledAt).toLocaleString()} (${formatRelative(overview.nextScheduledAt)})`
                : "Off"}
            </StatRow>
            <StatRow label="Stored in">{overview.directory}</StatRow>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label
                htmlFor="backup-schedule"
                className="font-mono text-[10.5px] text-muted-foreground"
              >
                Schedule
              </label>
              <Select
                value={draft.schedule}
                onValueChange={(v) =>
                  update({ schedule: v === "weekly" ? "weekly" : v === "off" ? "off" : "daily" })
                }
              >
                <SelectTrigger
                  id="backup-schedule"
                  size="sm"
                  className="h-8 w-full font-mono text-[11px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily" className="font-mono text-xs">
                    Daily
                  </SelectItem>
                  <SelectItem value="weekly" className="font-mono text-xs">
                    Weekly (Sunday)
                  </SelectItem>
                  <SelectItem value="off" className="font-mono text-xs">
                    Off
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label
                htmlFor="backup-hour"
                className="font-mono text-[10.5px] text-muted-foreground"
              >
                Time (UTC)
              </label>
              <Select
                value={String(draft.hourUtc)}
                disabled={draft.schedule === "off"}
                onValueChange={(v) => update({ hourUtc: Number(v) })}
              >
                <SelectTrigger
                  id="backup-hour"
                  size="sm"
                  className="h-8 w-full font-mono text-[11px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {HOURS.map((hour) => (
                    <SelectItem key={hour} value={String(hour)} className="font-mono text-xs">
                      {String(hour).padStart(2, "0")}:00
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label
                htmlFor="backup-keep"
                className="font-mono text-[10.5px] text-muted-foreground"
              >
                Keep backups
              </label>
              <Input
                id="backup-keep"
                type="number"
                min={1}
                max={365}
                value={draft.retentionCount}
                onChange={(e) =>
                  update({ retentionCount: Math.max(1, Number(e.target.value) || 1) })
                }
                className="h-8 font-mono text-[11px]"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-lg border border-border/60 p-3">
            <label className="flex items-center justify-between gap-3 font-mono text-[11px]">
              <span>Copy each backup to a bucket</span>
              <Switch
                aria-label="Copy each backup to a bucket"
                checked={target !== null}
                onCheckedChange={(checked) =>
                  update({
                    copyTarget: checked
                      ? {
                          connectionId: connections[0]?.id ?? "",
                          bucket: "",
                          prefix: "_kova-backups/",
                        }
                      : null,
                  })
                }
              />
            </label>
            {target && (
              <div className="grid gap-2 sm:grid-cols-3">
                <Combobox
                  options={connections.map((c) => ({ value: c.id, label: c.name }))}
                  value={target.connectionId}
                  onValueChange={(connectionId) =>
                    update({ copyTarget: { ...target, connectionId, bucket: "" } })
                  }
                  placeholder="Connection"
                />
                <Combobox
                  options={bucketOptions.options}
                  value={target.bucket}
                  loading={bucketOptions.isLoading}
                  allowCustom
                  onValueChange={(bucket) => update({ copyTarget: { ...target, bucket } })}
                  placeholder="Bucket"
                />
                <Input
                  aria-label="Backup prefix"
                  value={target.prefix}
                  placeholder="_kova-backups/"
                  onChange={(e) => update({ copyTarget: { ...target, prefix: e.target.value } })}
                  className="h-8 font-mono text-[11px]"
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">
              Backups don&apos;t include <span className="font-mono">KOVA_ENCRYPTION_KEY</span>.
              Keep it in a password manager; without it saved credentials can&apos;t be decrypted.
            </p>
            <Button
              type="submit"
              size="xs"
              variant="ink"
              disabled={saving || Boolean(target && (!target.connectionId || !target.bucket))}
            >
              {saving ? "Saving…" : "Save schedule"}
            </Button>
          </div>
        </form>
      )}
    </SystemCard>
  );
}

function WebhookCard() {
  const queryClient = useQueryClient();
  const [url, setUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const webhookQuery = useQuery({
    queryKey: ["system", "webhook"],
    queryFn: systemApi.webhook,
    refetchInterval: 15_000,
  });

  const policyQuery = useQuery({
    queryKey: ["activity", "policy"],
    queryFn: activityApi.getPolicy,
  });

  const data = webhookQuery.data;
  const stats = data?.stats ?? null;
  const currentUrl = url ?? data?.url ?? "";
  const dirty = url !== null && url !== (data?.url ?? "");

  const save = async (e: FormEvent) => {
    e.preventDefault();

    const policy = policyQuery.data?.policy;

    if (!policy) return;
    setSaving(true);

    try {
      await activityApi.updatePolicy({
        retentionDays: policy.retentionDays,
        trackDirectDownloads: policy.trackDirectDownloads,
        webhookUrl: currentUrl.trim() || null,
      });
      setUrl(null);
      toast.success(currentUrl.trim() ? "Webhook saved" : "Webhook removed");
      await queryClient.invalidateQueries({ queryKey: ["system", "webhook"] });
      await queryClient.invalidateQueries({ queryKey: ["activity", "policy"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save webhook");
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);

    try {
      const res = await systemApi.testWebhook(dirty ? currentUrl.trim() : undefined);

      if (res.ok) {
        toast.success(`Test event delivered (HTTP ${res.status}, ${res.durationMs}ms)`);
      } else {
        toast.error(`Test event failed: ${res.error ?? `HTTP ${res.status}`}`);
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not send test event");
    } finally {
      setTesting(false);
    }
  };

  const delivering = Boolean(data?.configured) && !stats?.lastError;

  return (
    <SystemCard
      icon={<Webhook strokeWidth={1.5} className="h-4 w-4 text-primary" />}
      title="Activity webhook"
      badge={
        data?.configured ? (
          <Badge variant={delivering ? "emerald" : "amber"}>
            {delivering ? "Delivering" : "Errors"}
          </Badge>
        ) : (
          <Badge variant="concrete">Off</Badge>
        )
      }
    >
      {webhookQuery.isError ? (
        <InlineError
          error={webhookQuery.error}
          fallback="Could not load webhook status."
          onRetry={() => void webhookQuery.refetch()}
        />
      ) : (
        <form className="space-y-3" onSubmit={(e) => void save(e)}>
          <div className="flex gap-2">
            <Input
              aria-label="Webhook URL"
              type="url"
              placeholder="https://siem.example.com/kova"
              value={currentUrl}
              onChange={(e) => setUrl(e.target.value)}
              className="h-8 font-mono text-[11px]"
            />
            <Button
              type="submit"
              size="xs"
              variant="ink"
              className="h-8"
              disabled={!dirty || saving}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
          <div className="-my-1.5 divide-y divide-border/60">
            <StatRow label="Since restart">
              {stats
                ? `${stats.sent.toLocaleString()} sent · ${stats.retried.toLocaleString()} retried · ${stats.dropped.toLocaleString()} dropped`
                : "—"}
            </StatRow>
            <StatRow label="Waiting">{stats ? stats.queueDepth.toLocaleString() : "—"}</StatRow>
            <StatRow label="Last delivery">{formatRelative(stats?.lastSuccessAt ?? null)}</StatRow>
            {stats?.lastError && (
              <StatRow label="Last error">
                <span className="text-destructive">
                  {stats.lastError.message} · {formatRelative(stats.lastError.at)}
                </span>
              </StatRow>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">
              Events are POSTed as NDJSON batches and retried with backoff. Private network
              addresses are blocked unless{" "}
              <span className="font-mono">KOVA_ALLOW_PRIVATE_ENDPOINTS</span> is set.
            </p>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={testing || !currentUrl.trim()}
              onClick={() => void sendTest()}
            >
              <Send strokeWidth={1.5} className="h-3 w-3" />
              <span>{testing ? "Sending…" : "Send test event"}</span>
            </Button>
          </div>
        </form>
      )}
    </SystemCard>
  );
}

function StorageCleanupCard() {
  const queryClient = useQueryClient();
  const [olderThanHours, setOlderThanHours] = useState(24);
  const [scan, setScan] = useState<MultipartBucketSummaryDto[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState<string | null>(null);
  const [purgeOpen, setPurgeOpen] = useState(false);

  const storageQuery = useQuery({
    queryKey: ["system", "storage"],
    queryFn: systemApi.storage,
  });

  const runScan = async () => {
    setScanning(true);

    try {
      const res = await systemApi.scanMultipart(olderThanHours);
      setScan(res.buckets);

      if (res.truncated) toast.message("Scanned the first 25 buckets");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not scan uploads");
    } finally {
      setScanning(false);
    }
  };

  const cleanup = async (row: MultipartBucketSummaryDto) => {
    const key = `${row.connectionId}:${row.bucket}`;
    setCleaning(key);

    try {
      const res = await systemApi.cleanupMultipart(row.connectionId, row.bucket, olderThanHours);
      toast.success(
        `Cancelled ${res.aborted} upload(s) in ${row.bucket}${res.failed ? `, ${res.failed} failed` : ""}`,
      );
      await runScan();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Cleanup failed");
    } finally {
      setCleaning(null);
    }
  };

  const withUploads = (scan ?? []).filter((row) => row.count > 0 || row.error);
  const totalCount = withUploads.reduce((sum, row) => sum + row.count, 0);
  const totalSize = withUploads.reduce((sum, row) => sum + row.totalSize, 0);
  const expiredShares = storageQuery.data?.expiredShares ?? 0;

  return (
    <SystemCard
      icon={<Trash2 strokeWidth={1.5} className="h-4 w-4 text-primary" />}
      title="Storage cleanup"
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-mono text-[11px]">
              <span className="text-foreground">Unfinished multipart uploads</span>
              {scan && (
                <span className="text-muted-foreground">
                  {" "}
                  · {totalCount.toLocaleString()} · {formatBytes(totalSize)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <label
                htmlFor="multipart-age"
                className="font-mono text-[10.5px] text-muted-foreground"
              >
                Older than
              </label>
              <Input
                id="multipart-age"
                type="number"
                min={0}
                value={olderThanHours}
                onChange={(e) => setOlderThanHours(Math.max(0, Number(e.target.value) || 0))}
                className="h-7 w-16 font-mono text-[11px]"
              />
              <span className="font-mono text-[10.5px] text-muted-foreground">hours</span>
              <Button
                variant="outline"
                size="xs"
                disabled={scanning}
                onClick={() => void runScan()}
              >
                {scanning ? "Scanning…" : scan ? "Rescan" : "Scan buckets"}
              </Button>
            </div>
          </div>
          {scan && withUploads.length === 0 && (
            <p className="font-mono text-[11px] text-muted-foreground">
              No unfinished uploads found.
            </p>
          )}
          {withUploads.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {withUploads.map((row) => {
                const key = `${row.connectionId}:${row.bucket}`;

                return (
                  <li
                    key={key}
                    className="flex items-center justify-between gap-3 px-3 py-2 font-mono text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-foreground">
                        {row.connectionName}
                        {row.bucket ? ` / ${row.bucket}` : ""}
                      </div>
                      <div className="text-[10.5px] text-muted-foreground">
                        {row.error
                          ? row.error
                          : `${row.count} upload(s) · ${formatBytes(row.totalSize)}${row.sizeComplete ? "" : "+"} · ${row.olderCount} older than ${olderThanHours}h`}
                      </div>
                    </div>
                    {!row.error && (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={row.olderCount === 0 || cleaning !== null}
                        onClick={() => void cleanup(row)}
                      >
                        {cleaning === key ? "Cleaning…" : "Clean up"}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
          <div className="font-mono text-[11px]">
            <span className="text-foreground">Expired share links</span>
            <span className="text-muted-foreground"> · {expiredShares.toLocaleString()}</span>
            <div className="text-[10.5px] text-muted-foreground">
              Purged automatically every hour.
            </div>
          </div>
          <Button
            variant="outline"
            size="xs"
            disabled={expiredShares === 0}
            onClick={() => setPurgeOpen(true)}
          >
            Purge now
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={purgeOpen}
        onOpenChange={setPurgeOpen}
        title="Purge expired share links?"
        description={`Delete ${expiredShares} expired share link(s). Visitors already can't open them.`}
        confirmLabel="Purge"
        onConfirm={async () => {
          try {
            const res = await systemApi.purgeExpiredShares();
            toast.success(`Purged ${res.purged} expired share link(s)`);
            await queryClient.invalidateQueries({ queryKey: ["system", "storage"] });
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : "Purge failed");
          }
        }}
      />
    </SystemCard>
  );
}

export function SystemPanel() {
  return (
    <div className="space-y-4">
      <div className="border-b border-border/60 pb-4">
        <h2 className="font-display text-lg font-bold tracking-tight">System</h2>
        <p className="text-xs text-muted-foreground">
          Background jobs, backups, webhooks and storage cleanup.
        </p>
      </div>

      <JobsCard />

      <div className="grid gap-4 lg:grid-cols-2">
        <BackupsCard />
        <div className="space-y-4">
          <WebhookCard />
          <StorageCleanupCard />
        </div>
      </div>
    </div>
  );
}
