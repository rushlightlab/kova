import { useCallback, useId, useMemo, useState, type FormEvent } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Folder,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { PROVIDER_KINDS, PROVIDER_PRESETS, type ProviderKind } from "@kova/shared/providers";
import { BreakableText } from "@/components/breakable-text";
import { ProviderBadge, ProviderLogo } from "@/components/provider-logo";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import type { DataTableColumnDef, FacetedFilterConfig } from "@/components/data-table/types";
import { useServerTable } from "@/components/data-table/use-server-table";
import { Badge } from "@/components/ui/badge";
import { InlineError } from "@/components/inline-error";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field-label";
import { Input } from "@/components/ui/input";
import { HintTooltip } from "@/components/ui/tooltip";
import { ApiError, connectionsApi, type ConnectionDto, type ProbeResultDto } from "@/lib/api";
import {
  ConnectionTestChecks,
  connectionHealthState,
  formatConnectionLocation,
  formatTestedAgo,
  HEALTH_LABELS,
} from "./connection-checks";

const PROVIDER_FILTER_OPTIONS = Object.entries(PROVIDER_PRESETS).map(([value, p]) => ({
  label: p.label,
  value,
}));

const CONNECTION_FILTERS: FacetedFilterConfig[] = [
  { id: "provider", title: "Provider", options: PROVIDER_FILTER_OPTIONS },
  {
    id: "mode",
    title: "Transfer",
    options: [
      { label: "Direct", value: "direct" },
      { label: "Server proxy", value: "proxy" },
    ],
  },
];

export function ConnectionsPanel({
  autoOpenNew = false,
  initialProvider,
}: {
  autoOpenNew?: boolean;
  initialProvider?: string;
} = {}) {
  const queryClient = useQueryClient();
  const validInitialProvider = PROVIDER_KINDS.find((k) => k === initialProvider);
  const [dialogOpen, setDialogOpen] = useState(autoOpenNew);
  const [editingConnection, setEditingConnection] = useState<ConnectionDto | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const serverState = useServerTable({
    defaultPageSize: 10,
    defaultSortBy: "name",
    defaultSortDesc: false,
  });

  const providerCsv = serverState.getFilterCsv("provider");
  const modeCsv = serverState.getFilterCsv("mode");

  const connectionsQuery = useQuery({
    queryKey: ["connections", "table", serverState.queryParams, providerCsv, modeCsv],
    queryFn: () =>
      connectionsApi.list({
        ...serverState.queryParams,
        provider: providerCsv,
        mode: modeCsv,
      }),
    placeholderData: keepPreviousData,
  });

  const connections = connectionsQuery.data?.connections ?? [];
  const pagination = connectionsQuery.data?.pagination;

  const handleTest = useCallback(
    async (conn: ConnectionDto) => {
      setTestingId(conn.id);

      try {
        const res = await connectionsApi.test(conn.id);
        await queryClient.invalidateQueries({ queryKey: ["connections"] });
        await queryClient.invalidateQueries({ queryKey: ["buckets", conn.id] });

        if (res.ok) {
          toast.success(
            `${conn.name}: connected (${res.discoveredBuckets.length} bucket${res.discoveredBuckets.length === 1 ? "" : "s"} · ${res.latencyMs}ms)`,
          );
        } else {
          toast.error(res.error?.message ?? "Connection test failed");
        }
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Test failed");
      } finally {
        setTestingId(null);
      }
    },
    [queryClient],
  );

  const [deleteTarget, setDeleteTarget] = useState<ConnectionDto | null>(null);

  const handleDelete = useCallback(
    async (conn: ConnectionDto) => {
      try {
        await connectionsApi.remove(conn.id);
        await queryClient.invalidateQueries({ queryKey: ["connections"] });
        toast.success(`Removed ${conn.name}`);
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Delete failed");
      }
    },
    [queryClient],
  );

  const columns = useMemo<DataTableColumnDef<ConnectionDto>[]>(
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Connection" />,
        cell: ({ row }) => {
          const conn = row.original;

          return (
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary font-mono text-[11px] font-medium">
                {conn.iconKind === "image" && conn.iconValue ? (
                  <img
                    src={`/api/connections/${conn.id}/icon?v=${conn.iconValue}`}
                    alt={conn.name}
                    className="h-full w-full rounded-lg object-cover"
                  />
                ) : (
                  <ProviderLogo provider={conn.provider} className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate font-mono text-xs font-medium text-foreground">
                  {conn.name}
                </div>
                <div className="font-mono text-[10px] text-muted-foreground">
                  Key {conn.accessKeyPreview}
                </div>
              </div>
            </div>
          );
        },
      },
      {
        id: "provider",
        accessorKey: "provider",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Provider" />,
        cell: ({ row }) => <ProviderBadge provider={row.original.provider} />,
      },
      {
        id: "region",
        accessorKey: "region",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Location" />,
        cell: ({ row }) => {
          const location = formatConnectionLocation(row.original);

          const text = (
            <div className="max-w-[240px] truncate font-mono text-[11px] text-muted-foreground">
              {location.label}
            </div>
          );

          return location.title ? (
            <HintTooltip content={<BreakableText text={location.title} />}>{text}</HintTooltip>
          ) : (
            text
          );
        },
      },
      {
        id: "lastTestedAt",
        accessorKey: "lastTestedAt",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Health" />,
        cell: ({ row }) => {
          const conn = row.original;
          const state = connectionHealthState(conn);

          const dot =
            state === "ok"
              ? "bg-emerald-500"
              : state === "cors-missing"
                ? "bg-amber-500"
                : state === "failed"
                  ? "bg-destructive"
                  : "bg-muted-foreground/40";

          const hint =
            state === "failed"
              ? (conn.health?.errorMessage ?? "The last test failed")
              : state === "cors-missing"
                ? "The bucket has no CORS rule for Kova, so browser uploads and previews will fail. Test the connection to fix it."
                : state === "untested"
                  ? "Run Test to check this connection"
                  : state === "stale"
                    ? "Tested before Kova kept test results. Run Test again to see its health."
                    : `Responded in ${conn.health?.latencyMs ?? 0}ms`;

          return (
            <HintTooltip content={hint}>
              <div className="flex items-center gap-1.5 font-mono text-[11px]">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />
                <span
                  className={
                    state === "untested" || state === "stale"
                      ? "text-muted-foreground"
                      : "text-foreground"
                  }
                >
                  {HEALTH_LABELS.get(state)}
                </span>
                {conn.lastTestedAt && (
                  <span className="text-muted-foreground">
                    {formatTestedAgo(conn.lastTestedAt)}
                  </span>
                )}
              </div>
            </HintTooltip>
          );
        },
      },
      {
        id: "mode",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Transfer" />,
        cell: ({ row }) => {
          const conn = row.original;

          return conn.proxyMode ? (
            <HintTooltip content="Files transfer through Kova instead of directly from your browser.">
              <Badge variant="amber">Server proxy</Badge>
            </HintTooltip>
          ) : (
            <HintTooltip content="Browser transfers go straight to your storage provider.">
              <Badge variant="concrete">Direct</Badge>
            </HintTooltip>
          );
        },
      },
      {
        id: "buckets",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Buckets" />,
        cell: ({ row }) => {
          const buckets = row.original.allowedBuckets;
          const isScoped = Boolean(row.original.capabilities?.scopedKey);

          if (buckets && buckets.length > 0) {
            return (
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[11px] text-foreground">
                  {buckets.slice(0, 2).join(", ")}
                  {buckets.length > 2 ? ` +${buckets.length - 2}` : ""}
                </span>
                {isScoped && (
                  <HintTooltip content="This access key is limited to specific buckets.">
                    <span className="font-mono text-[10px] text-muted-foreground">(limited)</span>
                  </HintTooltip>
                )}
              </div>
            );
          }

          return <span className="font-mono text-[11px] text-muted-foreground">All buckets</span>;
        },
      },
      {
        id: "actions",
        enableSorting: false,
        enableHiding: false,
        header: () => <div className="text-right">Actions</div>,
        cell: ({ row }) => {
          const conn = row.original;

          return (
            <div className="flex items-center justify-end gap-1">
              <Button
                variant="outline"
                size="xs"
                className="h-7 px-2"
                disabled={testingId === conn.id}
                onClick={() => void handleTest(conn)}
              >
                {testingId === conn.id ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw strokeWidth={1.5} className="h-3 w-3" />
                )}
                <span>Test</span>
              </Button>
              <Button
                variant="outline"
                size="xs"
                className="h-7 px-2"
                onClick={() => {
                  setEditingConnection(conn);
                  setDialogOpen(true);
                }}
              >
                <Pencil strokeWidth={1.5} className="h-3 w-3" />
                <span>Edit</span>
              </Button>
              <HintTooltip content="Delete connection">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  onClick={() => setDeleteTarget(conn)}
                  aria-label="Delete connection"
                >
                  <Trash2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                </Button>
              </HintTooltip>
            </div>
          );
        },
      },
    ],
    [testingId, handleTest],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 border-b border-border/60 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-bold tracking-tight">Storage connections</h2>
          <p className="text-xs text-muted-foreground">
            Connect cloud storage accounts to browse and share files. Access keys stay encrypted on
            the server.
          </p>
        </div>
        <Button
          variant="signal"
          size="sm"
          className="self-start sm:self-auto"
          onClick={() => {
            setEditingConnection(null);
            setDialogOpen(true);
          }}
        >
          <Plus strokeWidth={1.75} className="h-3.5 w-3.5" />
          <span>Add connection</span>
        </Button>
      </div>

      {connectionsQuery.isError ? (
        <InlineError
          error={connectionsQuery.error}
          fallback="Could not load storage connections."
          onRetry={() => void connectionsQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={connections}
          totalRows={pagination?.total ?? connections.length}
          pageCount={pagination?.pageCount ?? 1}
          serverState={serverState}
          loading={connectionsQuery.isLoading}
          fetching={connectionsQuery.isFetching}
          searchPlaceholder="Search connections..."
          facetedFilters={CONNECTION_FILTERS}
          getRowId={(row) => row.id}
          emptyState={
            <div className="py-4 text-center">
              <HardDrive strokeWidth={1.5} className="mx-auto h-6 w-6 text-muted-foreground" />
              <div className="mt-2 font-display text-sm font-bold">
                {serverState.hasActiveFilters
                  ? "No matching connections"
                  : "No storage connections yet"}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {serverState.hasActiveFilters
                  ? "Try clearing your search or filters."
                  : "Connect Cloudflare R2, AWS S3, Backblaze B2, MinIO, Garage, or RustFS."}
              </p>
            </div>
          }
        />
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete storage connection?"
        description={
          <>
            Remove <span className="font-mono text-foreground">{deleteTarget?.name}</span> along
            with its saved credentials, user access rules, and pinned folders? Files in your storage
            will not be deleted.
          </>
        }
        confirmLabel="Delete connection"
        onConfirm={async () => {
          if (deleteTarget) await handleDelete(deleteTarget);
        }}
      />

      <ConnectionFormDialog
        key={`${dialogOpen ? "open" : "closed"}:${editingConnection?.id ?? "new"}:${validInitialProvider ?? ""}`}
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);

          if (!open) setEditingConnection(null);
        }}
        editing={editingConnection}
        initialProvider={validInitialProvider}
        onSaved={async () => {
          await queryClient.invalidateQueries({ queryKey: ["connections"] });
          await queryClient.invalidateQueries({ queryKey: ["buckets"] });
        }}
      />
    </div>
  );
}

function ConnectionFormDialog({
  open,
  onOpenChange,
  editing,
  initialProvider,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: ConnectionDto | null;
  initialProvider?: ProviderKind;
  onSaved: () => Promise<void>;
}) {
  const fieldId = useId();

  const isEdit = editing !== null;
  const startingProvider: ProviderKind = editing?.provider ?? initialProvider ?? "cloudflare-r2";

  const [provider, setProvider] = useState<ProviderKind>(startingProvider);
  const [name, setName] = useState(editing?.name ?? "");
  const [endpoint, setEndpoint] = useState(editing?.endpoint ?? "");

  const [region, setRegion] = useState(
    editing?.region ?? PROVIDER_PRESETS[startingProvider].defaultRegion,
  );

  const [forcePathStyle, setForcePathStyle] = useState(
    editing?.forcePathStyle ?? PROVIDER_PRESETS[startingProvider].forcePathStyle,
  );

  const [proxyMode, setProxyMode] = useState(editing?.proxyMode ?? false);
  const [publicBaseUrl, setPublicBaseUrl] = useState(editing?.publicBaseUrl ?? "");
  const [allowedBuckets, setAllowedBuckets] = useState<string[]>(editing?.allowedBuckets ?? []);
  const [bucketDraft, setBucketDraft] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<ProbeResultDto | null>(null);
  const [saving, setSaving] = useState(false);

  const selectProvider = (next: ProviderKind) => {
    const preset = PROVIDER_PRESETS[next];
    setProvider(next);
    setRegion(preset.defaultRegion);
    setForcePathStyle(preset.forcePathStyle);
    setProbeResult(null);
  };

  const commitBucketDraft = (raw = bucketDraft): string[] => {
    const incoming = raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (incoming.length === 0) return allowedBuckets;
    const next = [...new Set([...allowedBuckets, ...incoming])];
    setAllowedBuckets(next);
    setBucketDraft("");

    return next;
  };

  const removeBucketTag = (bucket: string) => {
    setAllowedBuckets((prev) => prev.filter((b) => b !== bucket));
  };

  const getEffectiveBuckets = () => commitBucketDraft();

  const handleProbe = async () => {
    setProbing(true);
    setProbeResult(null);

    try {
      let res: ProbeResultDto;

      if (isEdit && !accessKeyId.trim() && !secretAccessKey) {
        const effectiveBuckets = getEffectiveBuckets();
        res = await connectionsApi.test(editing.id, {
          endpoint: endpoint.trim() || null,
          region: region.trim() || PROVIDER_PRESETS[provider].defaultRegion,
          forcePathStyle,
          allowedBuckets: effectiveBuckets.length > 0 ? effectiveBuckets : null,
        });
      } else {
        const effectiveBuckets = getEffectiveBuckets();
        res = await connectionsApi.testDraft({
          name: name.trim() || PROVIDER_PRESETS[provider].label,
          provider,
          endpoint: endpoint.trim() || null,
          region: region.trim() || PROVIDER_PRESETS[provider].defaultRegion,
          forcePathStyle,
          proxyMode,
          allowedBuckets: effectiveBuckets.length > 0 ? effectiveBuckets : null,
          accessKeyId: accessKeyId.trim(),
          secretAccessKey,
        });
      }

      setProbeResult(res);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Probe failed");
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);

    try {
      const effectiveBuckets = getEffectiveBuckets();

      if (isEdit) {
        const updatePayload: Parameters<typeof connectionsApi.update>[1] = {
          name: name.trim(),
          provider,
          endpoint: endpoint.trim() || null,
          region: region.trim() || PROVIDER_PRESETS[provider].defaultRegion,
          forcePathStyle,
          proxyMode,
          publicBaseUrl: publicBaseUrl.trim() || null,
          allowedBuckets: effectiveBuckets.length > 0 ? effectiveBuckets : null,
        };

        if (accessKeyId.trim()) {
          updatePayload.accessKeyId = accessKeyId.trim();
        }

        if (secretAccessKey) {
          updatePayload.secretAccessKey = secretAccessKey;
        }

        await connectionsApi.update(editing.id, updatePayload);
        toast.success("Connection updated");
      } else {
        const { connection } = await connectionsApi.create({
          name: name.trim() || PROVIDER_PRESETS[provider].label,
          provider,
          endpoint: endpoint.trim() || null,
          region: region.trim() || PROVIDER_PRESETS[provider].defaultRegion,
          forcePathStyle,
          proxyMode,
          publicBaseUrl: publicBaseUrl.trim() || null,
          allowedBuckets: effectiveBuckets.length > 0 ? effectiveBuckets : null,
          accessKeyId: accessKeyId.trim(),
          secretAccessKey,
        });

        // Automatically probe capabilities & discover buckets right after saving
        await connectionsApi.test(connection.id).catch(() => {});
        toast.success("Connection added");
      }

      await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to save connection");
    } finally {
      setSaving(false);
    }
  };

  const preset = PROVIDER_PRESETS[provider];
  const canProbe = isEdit ? true : Boolean(accessKeyId.trim() && secretAccessKey);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-1rem)] flex-col sm:max-w-xl">
        <DialogHeader className="shrink-0">
          <DialogTitle className="pr-7 font-display text-base font-bold break-words">
            {isEdit ? `Edit connection · ${editing.name}` : "Add storage connection"}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto p-4 sm:p-5">
            <div className="space-y-1.5">
              <div className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Storage provider
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {PROVIDER_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => selectProvider(kind)}
                    className={`flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5 text-left font-mono text-[11px] transition-colors ${
                      provider === kind
                        ? "border-primary bg-accent text-foreground"
                        : "border-input bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <ProviderLogo provider={kind} className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{PROVIDER_PRESETS[kind].label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <FieldLabel htmlFor={`${fieldId}-name`}>Connection name</FieldLabel>
                <Input
                  id={`${fieldId}-name`}
                  required
                  mono
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="production-storage"
                />
              </div>
              <div className="space-y-1">
                <FieldLabel htmlFor={`${fieldId}-region`}>Region</FieldLabel>
                <Input
                  id={`${fieldId}-region`}
                  required
                  mono
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1">
              <FieldLabel htmlFor={`${fieldId}-endpoint`}>
                Endpoint URL {provider === "aws-s3" ? "(optional)" : ""}
              </FieldLabel>
              <Input
                id={`${fieldId}-endpoint`}
                mono
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder={preset.endpointTemplate ?? "https://s3.us-east-1.amazonaws.com"}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <FieldLabel htmlFor={`${fieldId}-access-key`}>Access Key ID</FieldLabel>
                <Input
                  id={`${fieldId}-access-key`}
                  required={!isEdit}
                  mono
                  value={accessKeyId}
                  onChange={(e) => setAccessKeyId(e.target.value)}
                  placeholder={
                    isEdit ? `Keep existing (${editing.accessKeyPreview})` : "Access key"
                  }
                />
              </div>
              <div className="space-y-1">
                <FieldLabel htmlFor={`${fieldId}-secret-key`}>Secret Access Key</FieldLabel>
                <div className="relative">
                  <Input
                    id={`${fieldId}-secret-key`}
                    required={!isEdit}
                    type={showSecret ? "text" : "password"}
                    mono
                    value={secretAccessKey}
                    onChange={(e) => setSecretAccessKey(e.target.value)}
                    placeholder={isEdit ? "Leave blank to keep existing" : "Secret key"}
                    className="pr-9"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    aria-label={showSecret ? "Hide secret key" : "Show secret key"}
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                  >
                    {showSecret ? (
                      <EyeOff strokeWidth={1.5} className="h-3.5 w-3.5" />
                    ) : (
                      <Eye strokeWidth={1.5} className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                <FieldLabel htmlFor={`${fieldId}-buckets`}>Specific buckets</FieldLabel>
                <span className="font-mono text-[10px] text-muted-foreground">
                  Optional — required for bucket-limited keys
                </span>
              </div>

              <div className="flex min-w-0 gap-1.5">
                <Input
                  id={`${fieldId}-buckets`}
                  mono
                  value={bucketDraft}
                  onChange={(e) => {
                    const val = e.target.value;

                    if (val.includes(",")) {
                      commitBucketDraft(val);
                    } else {
                      setBucketDraft(val);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitBucketDraft();
                    } else if (e.key === "Backspace" && !bucketDraft && allowedBuckets.length > 0) {
                      setAllowedBuckets((prev) => prev.slice(0, -1));
                    }
                  }}
                  placeholder="Type a bucket name and press Enter"
                  className={
                    probeResult?.error?.code === "SCOPED_KEY_NO_BUCKETS"
                      ? "border-primary ring-1 ring-primary"
                      : undefined
                  }
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!bucketDraft.trim()}
                  onClick={() => commitBucketDraft()}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add</span>
                </Button>
              </div>

              {allowedBuckets.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {allowedBuckets.map((bucket) => (
                    <span
                      key={bucket}
                      className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] text-foreground"
                    >
                      <Folder strokeWidth={1.5} className="h-3 w-3 shrink-0 text-primary" />
                      <span className="min-w-0 break-all">{bucket}</span>
                      <button
                        type="button"
                        onClick={() => removeBucketTag(bucket)}
                        aria-label={`Remove ${bucket}`}
                        className="shrink-0 rounded text-muted-foreground transition-colors hover:text-destructive"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-1">
              <label
                htmlFor="connection-public-url"
                className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground"
              >
                Public URL (optional)
              </label>
              <Input
                id="connection-public-url"
                type="url"
                mono
                value={publicBaseUrl}
                onChange={(e) => setPublicBaseUrl(e.target.value)}
                placeholder="https://cdn.example.com"
              />
              <p className="text-[10.5px] text-muted-foreground">
                R2 custom domain, CloudFront or another CDN in front of this storage. Used for the
                &ldquo;Copy public link&rdquo; options.
              </p>
            </div>

            <div className="flex flex-wrap gap-4 pt-1">
              <HintTooltip content="Needed for some self-hosted servers like MinIO or Garage.">
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={forcePathStyle}
                    onCheckedChange={(v) => setForcePathStyle(Boolean(v))}
                  />
                  <span>Use path-style URLs</span>
                </label>
              </HintTooltip>
              <HintTooltip content="Use when direct browser uploads are blocked by provider settings.">
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox checked={proxyMode} onCheckedChange={(v) => setProxyMode(Boolean(v))} />
                  <span>Transfer files through Kova</span>
                </label>
              </HintTooltip>
            </div>

            {probeResult && (
              <div className="min-w-0 space-y-2 rounded-lg border border-border bg-muted/50 p-3 font-mono text-[11px]">
                <div className="flex min-w-0 items-start gap-2">
                  {probeResult.ok ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  )}
                  <span className="min-w-0 break-words font-medium">
                    {probeResult.ok
                      ? `Connected · ${probeResult.discoveredBuckets.length} bucket${probeResult.discoveredBuckets.length === 1 ? "" : "s"} discovered · ${probeResult.latencyMs}ms`
                      : (probeResult.error?.message ?? "Connection test failed")}
                  </span>
                </div>

                {probeResult.ok && (
                  <ConnectionTestChecks
                    probe={probeResult}
                    connectionId={editing?.id ?? null}
                    proxyMode={proxyMode}
                    defaultBuckets={allowedBuckets}
                    onUseProxy={() => {
                      setProxyMode(true);
                      toast.message("Transfers will go through Kova once you save");
                    }}
                  />
                )}

                {probeResult.ok && probeResult.discoveredBuckets.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {probeResult.discoveredBuckets.map((b) => {
                      const pinned = allowedBuckets.includes(b);

                      return (
                        <HintTooltip
                          key={b}
                          content={
                            pinned
                              ? "Click to remove from Specific buckets"
                              : "Click to add to Specific buckets"
                          }
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (pinned) removeBucketTag(b);
                              else setAllowedBuckets((prev) => [...new Set([...prev, b])]);
                            }}
                            className="inline-flex max-w-full min-w-0 items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-left font-mono text-[10px] transition-colors hover:border-primary"
                          >
                            <Folder className="h-2.5 w-2.5 shrink-0 text-primary" />
                            <span className="min-w-0 break-all">{b}</span>
                            {!pinned && (
                              <Plus className="h-2.5 w-2.5 shrink-0 text-muted-foreground" />
                            )}
                          </button>
                        </HintTooltip>
                      );
                    })}
                  </div>
                )}

                {probeResult.ok && probeResult.discoveredBuckets.length === 0 && (
                  <p className="text-[10.5px] text-muted-foreground">
                    No buckets exist on this account yet. Save this connection and click
                    &ldquo;Create bucket&rdquo; in the browser to get started.
                  </p>
                )}

                {probeResult.error?.hint && (
                  <p className="text-[10.5px] text-muted-foreground">{probeResult.error.hint}</p>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="shrink-0 flex-col-reverse items-stretch gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={probing || !canProbe}
              onClick={() => void handleProbe()}
            >
              {probing ? "Testing..." : "Test & detect buckets"}
            </Button>
            <div className="flex w-full gap-2 sm:w-auto">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="flex-1 sm:flex-none"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="signal"
                size="sm"
                className="flex-1 sm:flex-none"
                disabled={saving}
              >
                {saving ? "Saving..." : isEdit ? "Save changes" : "Save connection"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
