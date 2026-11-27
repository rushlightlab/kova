import { useMemo, useState, type FormEvent } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Link2, Lock, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import type { DataTableColumnDef, FacetedFilterConfig } from "@/components/data-table/types";
import { useServerTable } from "@/components/data-table/use-server-table";
import { InlineError } from "@/components/inline-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { HintTooltip } from "@/components/ui/tooltip";
import { ApiError, connectionsApi, sharesApi, type ShareLinkDto } from "@/lib/api";

const SHARE_FILTERS: FacetedFilterConfig[] = [
  {
    id: "mode",
    title: "Mode",
    options: [
      { label: "Download", value: "download" },
      { label: "Upload", value: "upload" },
      { label: "Both", value: "both" },
    ],
  },
  {
    id: "protection",
    title: "Access",
    options: [
      { label: "Public", value: "public" },
      { label: "Password", value: "password" },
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

          return (
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 font-mono text-xs font-medium text-foreground">
                <Link2 strokeWidth={1.5} className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="max-w-[260px] truncate">
                  {s.bucket}/{s.prefix || ""}
                </span>
              </div>
              <div className="max-w-[280px] truncate font-mono text-[10px] text-muted-foreground">
                {s.url}
              </div>
            </div>
          );
        },
      },
      {
        id: "mode",
        accessorKey: "mode",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Mode" />,
        cell: ({ row }) => <Badge variant="concrete">{row.original.mode}</Badge>,
      },
      {
        id: "protection",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Access" />,
        cell: ({ row }) =>
          row.original.passwordProtected ? (
            <Badge variant="amber">
              <Lock className="h-2.5 w-2.5" />
              Protected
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
              <Button
                variant="outline"
                size="xs"
                className="h-7 px-2"
                onClick={() => {
                  void navigator.clipboard.writeText(s.url);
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
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-base font-bold tracking-tight">Shared links</h2>
          <p className="text-xs text-muted-foreground">
            Scoped read-only or upload+read links locked strictly to a bucket/prefix—no S3 keys
            exposed.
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
          searchPlaceholder="Search bucket, prefix, or token..."
          facetedFilters={SHARE_FILTERS}
          getRowId={(row) => row.id}
          emptyState={
            <div className="font-mono text-xs text-muted-foreground">
              {serverState.hasActiveFilters ? "No matching share links." : "No active share links."}
            </div>
          }
        />
      )}

      <CreateShareDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        connections={connections}
        onCreated={async () => {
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

function CreateShareDialog({
  open,
  onOpenChange,
  connections,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connections: Array<{ id: string; name: string }>;
  onCreated: () => Promise<void>;
}) {
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("");
  const [mode, setMode] = useState<"download" | "upload" | "both">("download");
  const [password, setPassword] = useState("");
  const [expiresHours, setExpiresHours] = useState("168");
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);

    try {
      const trimmedPrefix = prefix.trim();

      const normalizedPrefix = trimmedPrefix
        ? trimmedPrefix.endsWith("/")
          ? trimmedPrefix
          : `${trimmedPrefix}/`
        : "";

      const res = await sharesApi.create({
        connectionId: connectionId || connections[0]!.id,
        bucket: bucket.trim(),
        prefix: normalizedPrefix,
        targetKind: "folder",
        mode,
        password: password.trim() || null,
        expiresInHours: expiresHours ? Number(expiresHours) : null,
      });

      await onCreated();
      await navigator.clipboard.writeText(res.share.url).catch(() => {});
      toast.success("Share link created & copied to clipboard");
      onOpenChange(false);
      setBucket("");
      setPrefix("");
      setPassword("");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create share");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-base font-bold">
            Create scoped share link
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-3 p-5">
            <div className="space-y-1">
              <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Connection
              </label>
              <select
                value={connectionId || connections[0]?.id || ""}
                onChange={(e) => setConnectionId(e.target.value)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
              >
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Bucket
                </label>
                <Input
                  required
                  mono
                  value={bucket}
                  onChange={(e) => setBucket(e.target.value)}
                  placeholder="bucket-name"
                />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Prefix (optional)
                </label>
                <Input
                  mono
                  value={prefix}
                  onChange={(e) => setPrefix(e.target.value)}
                  placeholder="reports/2026/"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Access mode
                </label>
                <select
                  value={mode}
                  onChange={(e) => {
                    const next = e.target.value;

                    if (next === "download" || next === "upload" || next === "both") {
                      setMode(next);
                    }
                  }}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                >
                  <option value="download">Read-only (Download)</option>
                  <option value="upload">Upload only</option>
                  <option value="both">Read + Upload</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Expires (hours)
                </label>
                <Input
                  mono
                  type="number"
                  min={1}
                  value={expiresHours}
                  onChange={(e) => setExpiresHours(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Passcode (optional, Argon2id hashed)
              </label>
              <Input
                mono
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Leave blank for public link"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" size="sm" disabled={saving}>
              {saving ? "Creating..." : "Create link"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
