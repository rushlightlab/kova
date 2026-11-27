import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, Download, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { InlineError } from "@/components/inline-error";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { activityApi, ApiError, type AuditPolicyDto, type AuthUserDto } from "@/lib/api";
import { cn } from "@/lib/utils";

const CATEGORIES = [
  { id: "all", label: "All" },
  { id: "object", label: "Objects" },
  { id: "share", label: "Shares" },
  { id: "connection", label: "Connections" },
  { id: "user", label: "Users" },
  { id: "auth", label: "Auth" },
] as const;

export function ActivityPanel({ user }: { user: AuthUserDto }) {
  const queryClient = useQueryClient();
  const [category, setCategory] = useState("all");
  const [windowVal, setWindowVal] = useState("all");
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);

  const logsQuery = useQuery({
    queryKey: ["activity", category, windowVal, search],
    queryFn: () => activityApi.list({ category, window: windowVal, q: search, limit: 100 }),
  });

  const policyQuery = useQuery({
    queryKey: ["activity-policy"],
    queryFn: activityApi.getPolicy,
  });

  const items = logsQuery.data?.items ?? [];
  const policy = policyQuery.data?.policy;

  const exportUrl = (format: "csv" | "json") => {
    const qs = new URLSearchParams({ format });
    if (category !== "all") qs.set("category", category);
    if (windowVal !== "all") qs.set("window", windowVal);
    if (search) qs.set("q", search);
    return `/api/activity/export?${qs.toString()}`;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-base font-bold tracking-tight">Activity log</h2>
          <p className="font-mono text-[11px] text-muted-foreground">
            Append-only audit trail
            {policy ? ` · Retention: ${policy.retentionDays}d` : ""}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <a href={exportUrl("csv")}>
            <Button variant="outline" size="toolbar" type="button">
              <Download className="h-3.5 w-3.5" />
              <span>CSV</span>
            </Button>
          </a>
          <a href={exportUrl("json")}>
            <Button variant="outline" size="toolbar" type="button">
              <Download className="h-3.5 w-3.5" />
              <span>JSON</span>
            </Button>
          </a>
          {user.role === "admin" && (
            <Button variant="ink" size="toolbar" type="button" onClick={() => setPolicyOpen(true)}>
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Audit policy</span>
            </Button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-0.5 rounded-md border border-input bg-background p-0.5">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCategory(c.id)}
              className={cn(
                "rounded px-2 py-1 font-mono text-[10.5px] transition-colors",
                category === c.id
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {c.label}
            </button>
          ))}
        </div>

        <select
          value={windowVal}
          onChange={(e) => setWindowVal(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 font-mono text-xs"
        >
          <option value="all">Show: All</option>
          <option value="24h">Last 24h</option>
          <option value="7d">Last 7d</option>
        </select>

        <Input
          mono
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search actor, action, bucket, key..."
          className="max-w-xs"
        />
      </div>

      {logsQuery.isError && (
        <InlineError
          error={logsQuery.error}
          fallback="Could not load activity log."
          onRetry={() => void logsQuery.refetch()}
        />
      )}

      {/* Append-only rows */}
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {logsQuery.isLoading ? (
          Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-center gap-2">
                <Skeleton className="h-5 w-24 rounded-full" />
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3.5 w-40" />
              </div>
              <Skeleton className="h-3 w-24" />
            </div>
          ))
        ) : items.length === 0 ? (
          <div className="p-8 text-center font-mono text-xs text-muted-foreground">
            No matching audit events.
          </div>
        ) : (
          items.map((item) => {
            const open = expandedId === item.id;
            return (
              <div key={item.id} className="px-4 py-3">
                <button
                  type="button"
                  onClick={() => setExpandedId(open ? null : item.id)}
                  className="flex w-full items-center justify-between gap-3 text-left"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2 font-mono text-xs">
                    <Badge
                      variant={
                        item.status === "failed"
                          ? "destructive"
                          : item.category === "share"
                            ? "amber"
                            : "concrete"
                      }
                    >
                      {item.action}
                    </Badge>
                    <span className="truncate text-foreground">{item.actorName}</span>
                    {item.bucket && (
                      <span className="truncate text-muted-foreground">
                        {item.bucket}
                        {item.key ? `/${item.key}` : ""}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono text-[10.5px] text-muted-foreground">
                    <span>{new Date(item.createdAt).toLocaleString()}</span>
                    <ChevronDown
                      className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")}
                    />
                  </div>
                </button>

                {open && (
                  <div className="mt-3 space-y-2 rounded-lg border border-border bg-muted/40 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] text-muted-foreground">
                        IP: {item.ipAddress ?? "—"} · ID: {item.id}
                      </span>
                      <div className="flex gap-1 font-mono text-[10px]">
                        <button
                          type="button"
                          onClick={() => setRawMode(false)}
                          className={cn(
                            "rounded px-2 py-0.5",
                            !rawMode ? "bg-foreground text-background" : "text-muted-foreground",
                          )}
                        >
                          Parsed
                        </button>
                        <button
                          type="button"
                          onClick={() => setRawMode(true)}
                          className={cn(
                            "rounded px-2 py-0.5",
                            rawMode ? "bg-foreground text-background" : "text-muted-foreground",
                          )}
                        >
                          Raw JSON
                        </button>
                      </div>
                    </div>

                    {rawMode ? (
                      <pre className="overflow-auto font-mono text-[10.5px]">
                        {JSON.stringify(item, null, 2)}
                      </pre>
                    ) : (
                      <div className="grid gap-1 font-mono text-[11px] sm:grid-cols-2">
                        {Object.entries(item.metadata).map(([k, v]) => (
                          <div key={k} className="flex gap-2">
                            <span className="text-muted-foreground">{k}:</span>
                            <span className="truncate">{String(v)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {policyOpen && policy && (
        <AuditPolicyDialog
          current={policy}
          onClose={() => setPolicyOpen(false)}
          onSaved={async () => {
            await queryClient.invalidateQueries({ queryKey: ["activity-policy"] });
            await queryClient.invalidateQueries({ queryKey: ["activity"] });
          }}
        />
      )}
    </div>
  );
}

function AuditPolicyDialog({
  current,
  onClose,
  onSaved,
}: {
  current: AuditPolicyDto;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [retentionDays, setRetentionDays] = useState(current.retentionDays);
  const [trackDownloads, setTrackDownloads] = useState(current.trackDirectDownloads);
  const [webhookUrl, setWebhookUrl] = useState(current.webhookUrl ?? "");
  const [saving, setSaving] = useState(false);

  const shortening = retentionDays < current.retentionDays;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await activityApi.updatePolicy({
        retentionDays,
        trackDirectDownloads: trackDownloads,
        webhookUrl: webhookUrl.trim() || null,
      });
      await onSaved();
      toast.success("Audit policy saved");
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to save policy");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-base font-bold">Audit log policy</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-4 p-5">
            <div className="space-y-1">
              <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Retention (days)
              </label>
              <Input
                mono
                type="number"
                min={7}
                max={3650}
                value={retentionDays}
                onChange={(e) => setRetentionDays(Number(e.target.value))}
              />
            </div>

            {shortening && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 font-mono text-[10.5px] text-amber-700 dark:text-amber-400">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Shortening retention from {current.retentionDays}d to {retentionDays}d will
                  immediately prune older audit entries.
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs">Track direct object downloads</span>
              <Switch checked={trackDownloads} onCheckedChange={setTrackDownloads} />
            </div>

            <div className="space-y-1">
              <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                NDJSON webhook URL (optional, e.g. Kinglet)
              </label>
              <Input
                mono
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://kinglet.example.com/ingest"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" size="sm" disabled={saving}>
              {saving ? "Saving..." : "Save policy"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
