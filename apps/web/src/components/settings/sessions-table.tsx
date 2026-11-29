import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SortingState } from "@tanstack/react-table";
import { HelpCircle, Laptop, LogOut, Smartphone, Tablet } from "lucide-react";
import { toast } from "sonner";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import type { DataTableColumnDef } from "@/components/data-table/types";
import { useServerTable } from "@/components/data-table/use-server-table";
import { InlineError } from "@/components/inline-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { HintTooltip } from "@/components/ui/tooltip";
import { ApiError, authApi, type SessionDto } from "@/lib/api";
import { formatIpAddress } from "@/lib/ip-address";
import { formatRelative } from "@/lib/relative-time";
import { describeUserAgent, parseUserAgent, type DeviceKind } from "@/lib/user-agent";

/** A session with its readable device and address, as the table shows and searches them. */
export interface SessionRow extends SessionDto {
  device: string;
  kind: DeviceKind;
  ipLabel: string;
  lastActiveAt: number;
  signedInAt: number;
}

function toSessionRow(session: SessionDto): SessionRow {
  return {
    ...session,
    device: describeUserAgent(session.userAgent),
    kind: parseUserAgent(session.userAgent).kind,
    ipLabel: formatIpAddress(session.ipAddress),
    lastActiveAt: Date.parse(session.updatedAt),
    signedInAt: Date.parse(session.createdAt),
  };
}

/**
 * Current session first, then the chosen sort (default: last active, newest first),
 * after matching `search` against the device, address and raw user agent.
 */
export function orderSessions(
  sessions: SessionDto[],
  search: string,
  sorting: SortingState,
): SessionRow[] {
  const needle = search.trim().toLowerCase();
  const sort = sorting[0] ?? { id: "updatedAt", desc: true };
  const dir = sort.desc ? -1 : 1;
  const key = sort.id === "createdAt" ? "signedInAt" : "lastActiveAt";

  const matches = (row: SessionRow) =>
    !needle ||
    `${row.device} ${row.ipLabel} ${row.ipAddress ?? ""} ${row.userAgent ?? ""}`
      .toLowerCase()
      .includes(needle);

  return sessions
    .flatMap((session) => {
      const row = toSessionRow(session);

      return matches(row) ? [row] : [];
    })
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;

      return (a[key] - b[key]) * dir;
    });
}

function DeviceIcon({ kind }: { kind: DeviceKind }) {
  const className = "h-4 w-4 shrink-0 text-muted-foreground";

  if (kind === "phone") return <Smartphone strokeWidth={1.5} className={className} />;

  if (kind === "tablet") return <Tablet strokeWidth={1.5} className={className} />;

  if (kind === "desktop") return <Laptop strokeWidth={1.5} className={className} />;

  return <HelpCircle strokeWidth={1.5} className={className} />;
}

function SessionTime({ at }: { at: number }) {
  if (Number.isNaN(at)) {
    return <span className="font-mono text-[11px] text-muted-foreground">—</span>;
  }

  return (
    <HintTooltip content={new Date(at).toLocaleString()}>
      <span className="font-mono text-[11px] whitespace-nowrap text-muted-foreground">
        {formatRelative(at)}
      </span>
    </HintTooltip>
  );
}

/** Profile & security > Signed-in devices: the user's sessions as a client-side data table. */
export function SignedInDevicesCard() {
  const queryClient = useQueryClient();
  const [revokeTarget, setRevokeTarget] = useState<SessionRow | null>(null);
  const [revokeOthersOpen, setRevokeOthersOpen] = useState(false);

  const serverState = useServerTable({
    defaultPageSize: 10,
    defaultSortBy: "updatedAt",
    defaultSortDesc: true,
  });

  const sessionsQuery = useQuery({
    queryKey: ["auth", "sessions"],
    queryFn: authApi.sessions,
  });

  const sessions = sessionsQuery.data?.sessions ?? [];
  const otherCount = sessions.filter((session) => !session.isCurrent).length;
  const ordered = orderSessions(sessions, serverState.debouncedSearch, serverState.sorting);
  const { pageIndex, pageSize } = serverState.pagination;
  const pageCount = Math.max(1, Math.ceil(ordered.length / pageSize));
  const pageRows = ordered.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize);

  const columns = useMemo<DataTableColumnDef<SessionRow>[]>(
    () => [
      {
        id: "device",
        enableSorting: false,
        enableHiding: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Device" />,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-2.5">
            <DeviceIcon kind={row.original.kind} />
            <HintTooltip content={row.original.userAgent || "No user agent recorded"}>
              <span className="max-w-[220px] truncate font-mono text-xs text-foreground">
                {row.original.device}
              </span>
            </HintTooltip>
          </div>
        ),
      },
      {
        id: "ipAddress",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="IP address" />,
        cell: ({ row }) => {
          const { ipLabel, ipAddress } = row.original;
          const raw = ipAddress?.trim() ?? "";

          return (
            <HintTooltip content={raw && raw !== ipLabel ? raw : undefined}>
              <span className="font-mono text-[11px] whitespace-nowrap text-muted-foreground">
                {ipLabel}
              </span>
            </HintTooltip>
          );
        },
      },
      {
        id: "updatedAt",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Last active" />,
        cell: ({ row }) => <SessionTime at={row.original.lastActiveAt} />,
      },
      {
        id: "createdAt",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Signed in" />,
        cell: ({ row }) => <SessionTime at={row.original.signedInAt} />,
      },
      {
        id: "status",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
        cell: ({ row }) =>
          row.original.isCurrent ? <Badge variant="emerald">This device</Badge> : null,
      },
      {
        id: "actions",
        enableSorting: false,
        enableHiding: false,
        header: () => <div className="text-right">Actions</div>,
        cell: ({ row }) =>
          row.original.isCurrent ? null : (
            <div className="flex justify-end">
              <HintTooltip content="Sign out device">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  aria-label={`Sign out ${row.original.device}`}
                  onClick={() => setRevokeTarget(row.original)}
                >
                  <LogOut className="h-3.5 w-3.5" />
                </Button>
              </HintTooltip>
            </div>
          ),
      },
    ],
    [],
  );

  const refreshSessions = () => queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] });

  return (
    <div className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-5">
      <div className="font-display text-sm font-bold">Signed-in devices ({sessions.length})</div>

      {sessionsQuery.isError ? (
        <InlineError
          error={sessionsQuery.error}
          fallback="Could not load signed-in devices."
          onRetry={() => void sessionsQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={pageRows}
          totalRows={ordered.length}
          pageCount={pageCount}
          serverState={serverState}
          loading={sessionsQuery.isLoading}
          searchPlaceholder="Search device or IP..."
          getRowId={(row) => row.id}
          toolbarExtra={
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="h-8 px-2.5 font-mono text-[11px]"
              disabled={otherCount === 0}
              onClick={() => setRevokeOthersOpen(true)}
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign out all other devices</span>
            </Button>
          }
          emptyState={
            <div className="font-mono text-xs text-muted-foreground">
              {serverState.hasActiveFilters ? "No matching devices." : "No signed-in devices."}
            </div>
          }
        />
      )}

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title="Sign out this device?"
        description={
          <>
            Sign out <span className="font-mono text-foreground">{revokeTarget?.device}</span> (
            <span className="font-mono text-foreground">{revokeTarget?.ipLabel}</span>)? That device
            will need to sign in again.
          </>
        }
        confirmLabel="Sign out device"
        onConfirm={async () => {
          if (!revokeTarget) return;

          try {
            await authApi.revokeSession(revokeTarget.id);

            // Step back when the last row of a later page is gone
            if (pageRows.length === 1 && pageIndex > 0) {
              serverState.onPaginationChange((prev) => ({
                ...prev,
                pageIndex: prev.pageIndex - 1,
              }));
            }

            await refreshSessions();
            toast.success("Device signed out");
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : "Failed to sign out device");
          }
        }}
      />

      <ConfirmDialog
        open={revokeOthersOpen}
        onOpenChange={setRevokeOthersOpen}
        title="Sign out all other devices?"
        description={`Sign out ${otherCount} other ${otherCount === 1 ? "device" : "devices"}. This device stays signed in.`}
        confirmLabel="Sign out others"
        onConfirm={async () => {
          try {
            const res = await authApi.revokeOtherSessions();

            serverState.onPaginationChange((prev) => ({ ...prev, pageIndex: 0 }));
            await refreshSessions();
            toast.success(
              `Signed out ${res.revoked} other ${res.revoked === 1 ? "device" : "devices"}`,
            );
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : "Failed to sign out other devices");
          }
        }}
      />
    </div>
  );
}
