import { useCallback, useMemo, useState, type FormEvent } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Database, Eye, HardDrive, Loader2, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PROVIDER_PRESETS } from "@kova/shared/providers";
import { ProviderBadge } from "@/components/provider-logo";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import type { DataTableColumnDef, FacetedFilterConfig } from "@/components/data-table/types";
import { useServerTable } from "@/components/data-table/use-server-table";
import { InlineError } from "@/components/inline-error";
import { Button } from "@/components/ui/button";
import { ShortcutKbd } from "@/components/ui/kbd";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { HintTooltip } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ApiError,
  bucketsApi,
  connectionsApi,
  searchApi,
  type BucketIndexSummaryDto,
  type ConnectionDto,
} from "@/lib/api";
import { formatBytes } from "@/lib/uploader";

const INDEX_FILTERS: FacetedFilterConfig[] = [
  {
    id: "provider",
    title: "Provider",
    options: Object.entries(PROVIDER_PRESETS).map(([id, preset]) => ({
      label: preset.label,
      value: id,
    })),
  },
];

export function SearchPanel() {
  const queryClient = useQueryClient();
  const [reindexingKey, setReindexingKey] = useState<string | null>(null);
  const [clearTarget, setClearTarget] = useState<BucketIndexSummaryDto | null>(null);
  const [indexDialogOpen, setIndexDialogOpen] = useState(false);

  const serverState = useServerTable({
    defaultPageSize: 10,
    defaultSortBy: "lastIndexedAt",
    defaultSortDesc: true,
  });

  const providerCsv = serverState.getFilterCsv("provider");

  const indexesQuery = useQuery({
    queryKey: ["search", "indexes", serverState.queryParams, providerCsv],
    queryFn: () =>
      searchApi.listIndexes({
        ...serverState.queryParams,
        provider: providerCsv,
      }),
    placeholderData: keepPreviousData,
  });

  const connectionsQuery = useQuery({
    queryKey: ["connections"],
    queryFn: () => connectionsApi.list(),
  });

  const indexes = indexesQuery.data?.indexes ?? [];
  const summary = indexesQuery.data?.summary ?? { totalBuckets: 0, totalObjects: 0, totalSize: 0 };
  const pagination = indexesQuery.data?.pagination;
  const connections = connectionsQuery.data?.connections ?? [];

  const handleReindex = useCallback(
    async (row: BucketIndexSummaryDto) => {
      const rowKey = `${row.connectionId}:${row.bucket}`;
      setReindexingKey(rowKey);

      try {
        const res = await bucketsApi.reindex(row.connectionId, row.bucket);
        toast.success(
          `Indexed ${res.indexedCount.toLocaleString()} objects in ${row.bucket} (${res.durationMs}ms)`,
        );
        await queryClient.invalidateQueries({ queryKey: ["search", "indexes"] });
        await queryClient.invalidateQueries({
          queryKey: ["index-status", row.connectionId, row.bucket],
        });
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Reindex failed");
      } finally {
        setReindexingKey(null);
      }
    },
    [queryClient],
  );

  const handleClear = useCallback(
    async (row: BucketIndexSummaryDto) => {
      try {
        const res = await searchApi.clearIndex(row.connectionId, row.bucket);
        toast.success(`Cleared ${res.cleared.toLocaleString()} indexed entries from ${row.bucket}`);
        await queryClient.invalidateQueries({ queryKey: ["search", "indexes"] });
        await queryClient.invalidateQueries({
          queryKey: ["index-status", row.connectionId, row.bucket],
        });
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Failed to clear index");
      }
    },
    [queryClient],
  );

  const columns = useMemo<DataTableColumnDef<BucketIndexSummaryDto>[]>(
    () => [
      {
        id: "bucket",
        accessorKey: "bucket",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Bucket" />,
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="truncate font-mono text-xs font-medium text-foreground">
              {row.original.bucket}
            </div>
            <div className="truncate font-mono text-[10.5px] text-muted-foreground">
              {row.original.connectionName}
            </div>
          </div>
        ),
      },
      {
        id: "provider",
        accessorKey: "provider",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Provider" />,
        cell: ({ row }) => <ProviderBadge provider={row.original.provider} />,
      },
      {
        id: "indexedCount",
        accessorKey: "indexedCount",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Indexed objects" />,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-foreground">
            {row.original.indexedCount.toLocaleString()}
          </span>
        ),
      },
      {
        id: "totalSize",
        accessorKey: "totalSize",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Total size" />,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {formatBytes(row.original.totalSize)}
          </span>
        ),
      },
      {
        id: "lastIndexedAt",
        accessorKey: "lastIndexedAt",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Last indexed" />,
        cell: ({ row }) => (
          <span className="font-mono text-[11px] text-muted-foreground">
            {row.original.lastIndexedAt
              ? new Date(row.original.lastIndexedAt).toLocaleString()
              : "Never"}
          </span>
        ),
      },
      {
        id: "actions",
        enableSorting: false,
        enableHiding: false,
        header: () => <div className="text-right">Actions</div>,
        cell: ({ row }) => {
          const item = row.original;
          const rowKey = `${item.connectionId}:${item.bucket}`;
          const isRunning = reindexingKey === rowKey;

          return (
            <div className="flex items-center justify-end gap-1">
              <Button
                variant="outline"
                size="xs"
                className="h-7 px-2"
                disabled={isRunning}
                onClick={() => void handleReindex(item)}
              >
                {isRunning ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw strokeWidth={1.5} className="h-3 w-3" />
                )}
                <span>Reindex</span>
              </Button>
              <HintTooltip
                content={
                  item.canManage === false
                    ? "Requires bucket management permission"
                    : "Clear bucket index"
                }
                wrapDisabled={item.canManage === false}
              >
                <Button
                  variant="ghost"
                  size="icon-xs"
                  disabled={item.canManage === false}
                  className="h-7 w-7 text-muted-foreground hover:text-destructive disabled:opacity-40"
                  aria-label="Clear bucket index"
                  onClick={() => setClearTarget(item)}
                >
                  <Trash2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                </Button>
              </HintTooltip>
            </div>
          );
        },
      },
    ],
    [reindexingKey, handleReindex],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-base font-bold tracking-tight">Search &amp; previews</h2>
          <p className="text-xs text-muted-foreground">
            Manage SQLite FTS5 trigram search indexes across buckets and review inline preview
            limits.
          </p>
        </div>
        <Button
          variant="signal"
          size="sm"
          className="self-start sm:self-auto"
          disabled={connections.length === 0}
          onClick={() => setIndexDialogOpen(true)}
        >
          <Plus strokeWidth={1.75} className="h-3.5 w-3.5" />
          <span>Index bucket</span>
        </Button>
      </div>

      {/* Summary cards */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
            <HardDrive strokeWidth={1.5} className="h-3.5 w-3.5" />
            <span>Indexed buckets</span>
          </div>
          <div className="mt-1.5 font-display text-xl font-bold tabular-nums">
            {summary.totalBuckets.toLocaleString()}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
            <Search strokeWidth={1.5} className="h-3.5 w-3.5" />
            <span>Indexed objects</span>
          </div>
          <div className="mt-1.5 font-display text-xl font-bold tabular-nums">
            {summary.totalObjects.toLocaleString()}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
            <Database strokeWidth={1.5} className="h-3.5 w-3.5" />
            <span>Tracked object volume</span>
          </div>
          <div className="mt-1.5 font-display text-xl font-bold tabular-nums">
            {formatBytes(summary.totalSize)}
          </div>
        </div>
      </div>

      {indexesQuery.isError ? (
        <InlineError
          error={indexesQuery.error}
          fallback="Could not load search indexes."
          onRetry={() => void indexesQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={indexes}
          totalRows={pagination?.total ?? indexes.length}
          pageCount={pagination?.pageCount ?? 1}
          serverState={serverState}
          loading={indexesQuery.isLoading}
          fetching={indexesQuery.isFetching}
          searchPlaceholder="Search buckets or connections..."
          facetedFilters={INDEX_FILTERS}
          getRowId={(row) => `${row.connectionId}:${row.bucket}`}
          emptyState={
            <div className="py-4 text-center">
              <Search strokeWidth={1.5} className="mx-auto h-6 w-6 text-muted-foreground" />
              <div className="mt-2 font-display text-sm font-bold">
                {serverState.hasActiveFilters
                  ? "No matching indexed buckets"
                  : "No buckets indexed yet"}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {serverState.hasActiveFilters ? (
                  "Try clearing your search or filters."
                ) : (
                  <span className="inline-flex flex-wrap items-center justify-center gap-1">
                    Index a bucket to enable instant
                    <ShortcutKbd keys={["⌘", "K"]} />
                    substring search and folder size stats.
                  </span>
                )}
              </p>
            </div>
          }
        />
      )}

      {/* Preview engine defaults */}
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2 font-display text-sm font-bold">
          <Eye strokeWidth={1.5} className="h-4 w-4 text-primary" />
          <span>Inline preview engine</span>
        </div>
        <div className="mt-2 grid gap-2 font-mono text-[11px] text-muted-foreground sm:grid-cols-3">
          <div>
            <span className="text-foreground">Text / code auto-load:</span> up to 2 MB (256 KB Range
            peek above 2 MB)
          </div>
          <div>
            <span className="text-foreground">HTML safety:</span> rendered inside a strict{" "}
            <code>sandbox=&quot;&quot;</code> iframe
          </div>
          <div>
            <span className="text-foreground">Rich viewers:</span> PDF, DOCX, XLSX/ODS, Parquet,
            SQLite, ZIP/TAR, 3D, HEIC/TIFF
          </div>
        </div>
      </div>

      <IndexBucketDialog
        open={indexDialogOpen}
        onOpenChange={setIndexDialogOpen}
        connections={connections}
        onIndexed={async () => {
          await queryClient.invalidateQueries({ queryKey: ["search", "indexes"] });
        }}
      />

      <ConfirmDialog
        open={clearTarget !== null}
        onOpenChange={(open) => {
          if (!open) setClearTarget(null);
        }}
        title="Clear bucket search index?"
        description={
          <>
            Remove all {clearTarget?.indexedCount.toLocaleString()} indexed entries for{" "}
            <span className="font-mono text-foreground">{clearTarget?.bucket}</span> from local
            SQLite FTS5? Your bucket objects are untouched, and you can reindex anytime.
          </>
        }
        confirmLabel="Clear index"
        onConfirm={async () => {
          if (clearTarget) await handleClear(clearTarget);
        }}
      />
    </div>
  );
}

function IndexBucketDialog({
  open,
  onOpenChange,
  connections,
  onIndexed,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  connections: ConnectionDto[];
  onIndexed: () => Promise<void>;
}) {
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const effectiveConnId = connectionId || connections[0]?.id || "";
  const [bucket, setBucket] = useState("");
  const [running, setRunning] = useState(false);

  const bucketsQuery = useQuery({
    queryKey: ["buckets", effectiveConnId],
    queryFn: () => bucketsApi.list(effectiveConnId),
    enabled: open && Boolean(effectiveConnId),
  });

  const bucketList = bucketsQuery.data?.buckets ?? [];
  const effectiveBucket = bucket || bucketList[0]?.name || "";

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (!effectiveConnId || !effectiveBucket) return;
    setRunning(true);

    try {
      const res = await bucketsApi.reindex(effectiveConnId, effectiveBucket);
      toast.success(
        `Indexed ${res.indexedCount.toLocaleString()} objects in ${effectiveBucket} (${res.durationMs}ms)`,
      );
      await onIndexed();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to index bucket");
    } finally {
      setRunning(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-base font-bold">Index bucket</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-3 p-5">
            <div className="space-y-1">
              <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Connection
              </label>
              <select
                value={effectiveConnId}
                onChange={(e) => {
                  setConnectionId(e.target.value);
                  setBucket("");
                }}
                className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
              >
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Bucket
              </label>
              <select
                value={effectiveBucket}
                onChange={(e) => setBucket(e.target.value)}
                disabled={bucketsQuery.isLoading || bucketList.length === 0}
                className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
              >
                {bucketsQuery.isLoading ? (
                  <option value="">Loading buckets...</option>
                ) : bucketList.length === 0 ? (
                  <option value="">No buckets found</option>
                ) : (
                  bucketList.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={running}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="signal" size="sm" disabled={running || !effectiveBucket}>
              {running && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{running ? "Indexing..." : "Start index"}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
