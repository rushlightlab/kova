import { useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Link2, Lock, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import type { DataTableColumnDef, FacetedFilterConfig } from "@/components/data-table/types";
import { useServerTable } from "@/components/data-table/use-server-table";
import { InlineError } from "@/components/inline-error";
import { ShareLinkDialog } from "@/components/share-link-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { HintTooltip } from "@/components/ui/tooltip";
import { ApiError, connectionsApi, sharesApi, type ShareLinkDto } from "@/lib/api";
import { resolveShareUrl } from "@/lib/share-url";

const SHARE_FILTERS: FacetedFilterConfig[] = [
  {
    id: "mode",
    title: "Permissions",
    options: [
      { label: "Download", value: "download" },
      { label: "Upload only", value: "upload" },
      { label: "Download & upload", value: "both" },
    ],
  },
  {
    id: "protection",
    title: "Access",
    options: [
      { label: "Public", value: "public" },
      { label: "Passcode", value: "password" },
    ],
  },
  {
    id: "status",
    title: "Status",
    options: [
      { label: "Active", value: "active" },
      { label: "Expired", value: "expired" },
    ],
  },
];

export function SharesPanel() {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<ShareLinkDto | null>(null);
  const [mountedAt] = useState(() => Date.now());

  const serverState = useServerTable({
    defaultPageSize: 10,
    defaultSortBy: "createdAt",
    defaultSortDesc: true,
  });

  const modeCsv = serverState.getFilterCsv("mode");
  const protectionCsv = serverState.getFilterCsv("protection");
  const statusCsv = serverState.getFilterCsv("status");

  const sharesQuery = useQuery({
    queryKey: ["shares", "table", serverState.queryParams, modeCsv, protectionCsv, statusCsv],
    queryFn: () =>
      sharesApi.list({
        ...serverState.queryParams,
        mode: modeCsv,
        protection: protectionCsv,
        status: statusCsv,
      }),
    placeholderData: keepPreviousData,
  });

  const connsQuery = useQuery({
    queryKey: ["connections"],
    queryFn: () => connectionsApi.list(),
  });

  const shares = sharesQuery.data?.shares ?? [];
  const pagination = sharesQuery.data?.pagination;
  const connections = connsQuery.data?.connections ?? [];

  const [revokeTarget, setRevokeTarget] = useState<ShareLinkDto | null>(null);

  const columns = useMemo<DataTableColumnDef<ShareLinkDto>[]>(
    () => [
      {
        id: "bucket",
        accessorKey: "bucket",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Target" />,
        cell: ({ row }) => {
          const s = row.original;
          const shareUrl = resolveShareUrl(s);

          return (
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 font-mono text-xs font-medium text-foreground">
                <Link2 strokeWidth={1.5} className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="max-w-[260px] truncate">
                  {s.bucket}/{s.prefix || ""}
                </span>
              </div>
              <div className="max-w-[280px] truncate font-mono text-[10px] text-muted-foreground">
                {shareUrl}
              </div>
            </div>
          );
        },
      },
      {
        id: "mode",
        accessorKey: "mode",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Permissions" />,
        cell: ({ row }) => {
          const modeLabel =
            row.original.mode === "both"
              ? "Download & upload"
              : row.original.mode === "upload"
                ? "Upload only"
                : "Download";

          return <Badge variant="concrete">{modeLabel}</Badge>;
        },
      },
      {
        id: "protection",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Access" />,
        cell: ({ row }) =>
          row.original.passwordProtected ? (
            <Badge variant="amber">
              <Lock className="h-2.5 w-2.5" />
              Passcode
            </Badge>
          ) : (
            <Badge variant="concrete">Public</Badge>
          ),
      },
      {
        id: "downloadCount",
        accessorKey: "downloadCount",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Downloads" />,
        cell: ({ row }) => (
          <span className="font-mono text-[11px] text-muted-foreground">
            {row.original.downloadCount}
            {row.original.maxDownloads ? ` / ${row.original.maxDownloads}` : ""}
          </span>
        ),
      },
      {
        id: "expiresAt",
        accessorKey: "expiresAt",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Expires" />,
        cell: ({ row }) => {
          const exp = row.original.expiresAt;

          if (!exp) {
            return <span className="font-mono text-[11px] text-muted-foreground">Never</span>;
          }

          const expired = exp <= mountedAt;

          return expired ? (
            <Badge variant="destructive">Expired</Badge>
          ) : (
            <span className="font-mono text-[11px] text-muted-foreground">
              {new Date(exp).toLocaleDateString()}
            </span>
          );
        },
      },
      {
        id: "actions",
        enableSorting: false,
        enableHiding: false,
        header: () => <div className="text-right">Actions</div>,
        cell: ({ row }) => {
          const s = row.original;

          return (
            <div className="flex items-center justify-end gap-1">
              <HintTooltip content="Edit share & passcode">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="h-7 w-7 text-muted-foreground hover:text-foreground"
                  aria-label="Edit share link"
                  onClick={() => setEditTarget(s)}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
              </HintTooltip>
              <Button
                variant="outline"
                size="xs"
                className="h-7 px-2"
                onClick={() => {
                  void navigator.clipboard.writeText(resolveShareUrl(s));
                  toast.success("Copied share link");
                }}
              >
                <Copy className="h-3 w-3" />
                <span>Copy</span>
              </Button>
              <HintTooltip content="Revoke share link">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  aria-label="Revoke share link"
                  onClick={() => setRevokeTarget(s)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </HintTooltip>
            </div>
          );
        },
      },
    ],
    [mountedAt],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 border-b border-border/60 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-bold tracking-tight">Shared links</h2>
          <p className="text-xs text-muted-foreground">
            Create expiring download or upload links for a file or folder, with optional passcode
            protection.
          </p>
        </div>
        <Button
          variant="signal"
          size="sm"
          className="self-start sm:self-auto"
          disabled={connections.length === 0}
          onClick={() => setCreateOpen(true)}
        >
          <Plus strokeWidth={1.5} className="h-3.5 w-3.5" />
          <span>Create share link</span>
        </Button>
      </div>

      {sharesQuery.isError ? (
        <InlineError
          error={sharesQuery.error}
          fallback="Could not load shared links."
          onRetry={() => void sharesQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={shares}
          totalRows={pagination?.total ?? shares.length}
          pageCount={pagination?.pageCount ?? 1}
          serverState={serverState}
          loading={sharesQuery.isLoading}
          fetching={sharesQuery.isFetching}
          searchPlaceholder="Search bucket, folder, or link..."
          facetedFilters={SHARE_FILTERS}
          getRowId={(row) => row.id}
          emptyState={
            <div className="font-mono text-xs text-muted-foreground">
              {serverState.hasActiveFilters ? "No matching share links." : "No active share links."}
            </div>
          }
        />
      )}

      <ShareLinkDialog
        open={createOpen || editTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setCreateOpen(false);
            setEditTarget(null);
          }
        }}
        existingShare={editTarget}
        connections={connections}
        onChanged={async () => {
          await queryClient.invalidateQueries({ queryKey: ["shares"] });
        }}
      />

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title="Revoke share link?"
        description={
          <>
            Revoking the share link for{" "}
            <span className="font-mono text-foreground">
              {revokeTarget?.bucket}/{revokeTarget?.prefix || "*"}
            </span>{" "}
            will immediately disable public access for anyone using the URL.
          </>
        }
        confirmLabel="Revoke link"
        onConfirm={async () => {
          if (!revokeTarget) return;

          try {
            await sharesApi.revoke(revokeTarget.id);
            await queryClient.invalidateQueries({ queryKey: ["shares"] });
            toast.success("Share link revoked");
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : "Failed to revoke share link");
          }
        }}
      />
    </div>
  );
}
