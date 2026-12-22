import { useId, useMemo, useState, type FormEvent } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, Download, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import type { DataTableColumnDef, FacetedFilterConfig } from "@/components/data-table/types";
import { useServerTable } from "@/components/data-table/use-server-table";
import { InlineError } from "@/components/inline-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field-label";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  activityApi,
  ApiError,
  type ActivityLogDto,
  type ActivityMetadataDto,
  type AuditPolicyDto,
  type AuthUserDto,
} from "@/lib/api";
import { cn } from "@/lib/utils";

const KNOWN_ACTIVITY_ACTIONS = [
  "object.upload",
  "object.download",
  "object.edit",
  "object.rename",
  "object.move",
  "object.delete",
  "object.copy",
  "object.metadata",
  "object.version_restore",
  "object.version_delete",
  "object.folder_create",
  "bucket.reindex",
  "share.create",
  "share.update",
  "share.download",
  "share.upload",
  "share.revoke",
  "share.unlock_failed",
  "user.create",
  "user.update_role",
  "user.reset_password",
  "user.delete",
  "settings.audit_policy",
  "auth.sign_in",
  "auth.sign_in_failed",
  "auth.sign_out",
  "auth.password_change",
  "auth.session_revoke",
  "connection.create",
  "connection.update",
  "connection.delete",
  "connection.test_failed",
  "bucket.create",
  "bucket.delete",
  "bucket.cors_update",
  "multipart.cleanup",
  "user.disable",
  "user.enable",
  "system.backup",
  "system.backup_download",
  "settings.backups",
  "share.purge_expired",
] as const;

const ACTIVITY_ACTION_LABELS = new Map<string, string>([
  ["share.create", "Share created"],
  ["share.update", "Share updated"],
  ["share.revoke", "Share revoked"],
  ["share.download", "Share downloaded"],
  ["share.upload", "Share uploaded"],
  ["share.unlock_failed", "Failed passcode"],
  ["object.upload", "File uploaded"],
  ["object.download", "File downloaded"],
  ["object.edit", "File edited"],
  ["object.rename", "File renamed"],
  ["object.move", "File moved"],
  ["object.delete", "File deleted"],
  ["object.copy", "Files copied"],
  ["object.metadata", "Details updated"],
  ["object.version_restore", "Version restored"],
  ["object.version_delete", "Version deleted"],
  ["object.folder_create", "Folder created"],
  ["bucket.reindex", "Bucket indexed"],
  ["user.create", "User created"],
  ["user.update_role", "Role changed"],
  ["user.reset_password", "Password reset"],
  ["user.delete", "User deleted"],
  ["settings.audit_policy", "Log settings updated"],
  ["auth.sign_in", "Signed in"],
  ["auth.sign_in_failed", "Sign-in failed"],
  ["auth.sign_out", "Signed out"],
  ["auth.password_change", "Password changed"],
  ["auth.session_revoke", "Session revoked"],
  ["connection.create", "Connection added"],
  ["connection.update", "Connection updated"],
  ["connection.delete", "Connection removed"],
  ["connection.test_failed", "Connection test failed"],
  ["bucket.create", "Bucket created"],
  ["bucket.delete", "Bucket deleted"],
  ["bucket.cors_update", "CORS applied"],
  ["multipart.cleanup", "Uploads cleaned up"],
  ["user.disable", "User disabled"],
  ["user.enable", "User enabled"],
  ["system.backup", "Database backed up"],
  ["system.backup_download", "Backup downloaded"],
  ["settings.backups", "Backup settings updated"],
  ["share.purge_expired", "Expired shares purged"],
]);

const SIGN_IN_METHOD_LABELS = new Map<string, string>([
  ["password", "password"],
  ["passkey", "passkey"],
  ["oidc", "SSO"],
]);

const ACTIVITY_CATEGORY_LABELS = new Map<string, string>([
  ["object", "File"],
  ["share", "Share"],
  ["connection", "Connection"],
  ["user", "User"],
  ["auth", "Sign-in"],
  ["system", "System"],
]);

/** Folder jobs and bulk renames share an action with single-file events; their metadata tells them apart. */
function targetedActionLabel(action: string, metadata?: ActivityMetadataDto): string | undefined {
  const folderJob = metadata?.mode === "folder-job";

  if (action === "object.download" && metadata?.mode === "zip") {
    if (metadata.selection === "bucket") return "Bucket downloaded (ZIP)";

    if (metadata.selection === "folders") return "Folder downloaded (ZIP)";

    return "Files downloaded (ZIP)";
  }

  if (action === "object.download" && metadata?.mode === "folder-sync") {
    return "Folder synced";
  }

  if (action === "object.move" && folderJob) return "Folder moved";

  if (action === "object.delete" && (folderJob || Number(metadata?.prefixes_count) > 0)) {
    return "Folder deleted";
  }

  if (action === "object.rename" && metadata?.mode === "bulk-rename") return "Files renamed";

  return undefined;
}

export function formatActivityAction(action: string, metadata?: ActivityMetadataDto): string {
  const mapped = targetedActionLabel(action, metadata) ?? ACTIVITY_ACTION_LABELS.get(action);
  const method = metadata?.method;

  const methodLabel = action.startsWith("auth.sign_in")
    ? SIGN_IN_METHOD_LABELS.get(String(method))
    : undefined;

  if (mapped) return methodLabel ? `${mapped} · ${methodLabel}` : mapped;

  const words = action
    .replace(/[._-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) return action;

  const [first, ...rest] = words;

  return [first!.charAt(0).toUpperCase() + first!.slice(1), ...rest].join(" ");
}

function formatActivityCategory(category: string): string {
  return (
    ACTIVITY_CATEGORY_LABELS.get(category.toLowerCase()) ??
    category.charAt(0).toUpperCase() + category.slice(1)
  );
}

const STATIC_ACTIVITY_FILTERS: FacetedFilterConfig[] = [
  {
    id: "category",
    title: "Category",
    options: [
      { label: "Files", value: "object" },
      { label: "Shares", value: "share" },
      { label: "Connections", value: "connection" },
      { label: "Users", value: "user" },
      { label: "Sign-in", value: "auth" },
      { label: "System", value: "system" },
    ],
  },
  {
    id: "status",
    title: "Status",
    options: [
      { label: "OK", value: "ok" },
      { label: "Failed", value: "failed" },
    ],
  },
];

function buildActivityFilters(
  availableActions: readonly string[] | undefined,
  actionCsv: string | undefined,
): FacetedFilterConfig[] {
  const merged = new Set<string>(KNOWN_ACTIVITY_ACTIONS);

  if (availableActions) {
    for (const act of availableActions) merged.add(act);
  }

  if (actionCsv) {
    for (const act of actionCsv.split(",")) {
      if (act.trim()) merged.add(act.trim());
    }
  }

  const actionOptions = Array.from(merged)
    .sort()
    .map((act) => ({
      label: formatActivityAction(act),
      value: act,
    }));

  return [
    {
      id: "action",
      title: "Action",
      options: actionOptions,
    },
    ...STATIC_ACTIVITY_FILTERS,
  ];
}

export function ActivityPanel({ user }: { user: AuthUserDto }) {
  const queryClient = useQueryClient();
  const [windowVal, setWindowVal] = useState("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);

  const serverState = useServerTable({
    defaultPageSize: 10,
    defaultSortBy: "createdAt",
    defaultSortDesc: true,
  });

  const actionCsv = serverState.getFilterCsv("action");
  const categoryCsv = serverState.getFilterCsv("category");
  const statusCsv = serverState.getFilterCsv("status");

  const logsQuery = useQuery({
    queryKey: [
      "activity",
      "table",
      serverState.queryParams,
      actionCsv,
      categoryCsv,
      statusCsv,
      windowVal,
    ],
    queryFn: () =>
      activityApi.list({
        ...serverState.queryParams,
        action: actionCsv,
        category: categoryCsv,
        status: statusCsv,
        window: windowVal,
      }),
    placeholderData: keepPreviousData,
  });

  const policyQuery = useQuery({
    queryKey: ["activity-policy"],
    queryFn: activityApi.getPolicy,
  });

  const items = logsQuery.data?.items ?? [];
  const pagination = logsQuery.data?.pagination;
  const policy = policyQuery.data?.policy;
  const availableActions = logsQuery.data?.availableActions;
  const facetedFilters = buildActivityFilters(availableActions, actionCsv);

  const exportUrl = (format: "csv" | "json") => {
    const qs = new URLSearchParams({ format });

    if (actionCsv) qs.set("action", actionCsv);

    if (categoryCsv) qs.set("category", categoryCsv);

    if (statusCsv) qs.set("status", statusCsv);

    if (windowVal !== "all") qs.set("window", windowVal);

    if (serverState.debouncedSearch) qs.set("q", serverState.debouncedSearch);

    return `/api/activity/export?${qs.toString()}`;
  };

  const columns = useMemo<DataTableColumnDef<ActivityLogDto>[]>(
    () => [
      {
        id: "action",
        accessorKey: "action",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Action" />,
        cell: ({ row }) => {
          const item = row.original;

          return (
            <Badge
              variant={
                item.status === "failed"
                  ? "destructive"
                  : item.category === "share"
                    ? "amber"
                    : "concrete"
              }
            >
              {formatActivityAction(item.action, item.metadata)}
            </Badge>
          );
        },
      },
      {
        id: "category",
        accessorKey: "category",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Category" />,
        cell: ({ row }) => (
          <span className="font-mono text-[11px] text-muted-foreground">
            {formatActivityCategory(row.original.category)}
          </span>
        ),
      },
      {
        id: "actorName",
        accessorKey: "actorName",
        header: ({ column }) => <DataTableColumnHeader column={column} title="User" />,
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="truncate font-mono text-xs text-foreground">
              {row.original.actorName}
            </div>
            {row.original.actorEmail && (
              <div className="truncate font-mono text-[10px] text-muted-foreground">
                {row.original.actorEmail}
              </div>
            )}
          </div>
        ),
      },
      {
        id: "resource",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Item" />,
        cell: ({ row }) => {
          const item = row.original;

          if (!item.bucket) {
            return <span className="font-mono text-[11px] text-muted-foreground">—</span>;
          }

          return (
            <span className="block max-w-[240px] truncate font-mono text-[11px] text-muted-foreground">
              {item.bucket}
              {item.key ? `/${item.key}` : ""}
            </span>
          );
        },
      },
      {
        id: "createdAt",
        accessorKey: "createdAt",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Time" />,
        cell: ({ row }) => (
          <span className="font-mono text-[11px] text-muted-foreground">
            {new Date(row.original.createdAt).toLocaleString()}
          </span>
        ),
      },
      {
        id: "details",
        enableSorting: false,
        enableHiding: false,
        header: () => <div className="text-right">Details</div>,
        cell: ({ row }) => {
          const open = expandedId === row.original.id;

          return (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="h-7 w-7"
                aria-label={open ? "Collapse details" : "Expand details"}
                onClick={() => setExpandedId(open ? null : row.original.id)}
              >
                <ChevronDown
                  className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")}
                />
              </Button>
            </div>
          );
        },
      },
    ],
    [expandedId],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-4">
        <div>
          <h2 className="font-display text-lg font-bold tracking-tight">Activity log</h2>
          <p className="text-xs text-muted-foreground">
            History of file, share, and account activity
            {policy ? ` · Kept for ${policy.retentionDays} days` : ""}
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
              <span>Log settings</span>
            </Button>
          )}
        </div>
      </div>

      {logsQuery.isError ? (
        <InlineError
          error={logsQuery.error}
          fallback="Could not load activity log."
          onRetry={() => void logsQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={items}
          totalRows={pagination?.total ?? items.length}
          pageCount={pagination?.pageCount ?? 1}
          serverState={serverState}
          loading={logsQuery.isLoading}
          fetching={logsQuery.isFetching}
          searchPlaceholder="Search action, user, bucket, or file..."
          facetedFilters={facetedFilters}
          toolbarExtra={
            <Select
              value={windowVal}
              onValueChange={(nextVal) => {
                setWindowVal(nextVal);
                serverState.onPaginationChange((prev) => ({ ...prev, pageIndex: 0 }));
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="Time window"
                className="h-8 w-[112px] font-mono text-[11px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="font-mono text-xs">
                  All time
                </SelectItem>
                <SelectItem value="24h" className="font-mono text-xs">
                  Last 24h
                </SelectItem>
                <SelectItem value="7d" className="font-mono text-xs">
                  Last 7d
                </SelectItem>
              </SelectContent>
            </Select>
          }
          getRowId={(row) => row.id}
          expandedRowId={expandedId}
          renderExpandedRow={(item) => (
            <div className="space-y-2 rounded-lg border border-border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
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
                    Details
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
          emptyState={
            <div className="font-mono text-xs text-muted-foreground">
              No matching activity events.
            </div>
          }
        />
      )}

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
  const fieldId = useId();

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
      toast.success("Activity log settings saved");
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to save log settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-base font-bold">
            Activity log settings
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-4 p-5">
            <div className="space-y-1">
              <FieldLabel htmlFor={`${fieldId}-retention`}>Keep history for (days)</FieldLabel>
              <Input
                id={`${fieldId}-retention`}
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
                  immediately remove older activity entries.
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`${fieldId}-downloads`} className="text-xs font-normal">
                Log file downloads
              </Label>
              <Switch
                id={`${fieldId}-downloads`}
                checked={trackDownloads}
                onCheckedChange={setTrackDownloads}
              />
            </div>

            <div className="space-y-1">
              <FieldLabel htmlFor={`${fieldId}-webhook`}>Webhook URL (optional)</FieldLabel>
              <Input
                id={`${fieldId}-webhook`}
                mono
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://kinglet.example.com/ingest"
              />
              <p className="text-[11px] text-muted-foreground">
                Sends activity events as JSON lines (for example, to Kinglet).
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" size="sm" disabled={saving}>
              {saving ? "Saving..." : "Save settings"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
