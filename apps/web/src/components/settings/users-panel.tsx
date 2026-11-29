import { useCallback, useId, useMemo, useState, type FormEvent } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  MonitorSmartphone,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import {
  detectPermissionPreset,
  PERMISSION_PRESETS,
  SCOPE_PERMISSIONS,
  type AccountRole,
  type ScopePermission,
} from "@kova/shared/rbac";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import type { DataTableColumnDef, FacetedFilterConfig } from "@/components/data-table/types";
import { useServerTable } from "@/components/data-table/use-server-table";
import { InlineError } from "@/components/inline-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox, MultiCombobox, type ComboboxOption } from "@/components/ui/combobox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox } from "@/components/ui/checkbox";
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
import { useBucketOptions } from "@/hooks/use-bucket-options";
import {
  ApiError,
  connectionsApi,
  userAccessApi,
  usersApi,
  type ConnectionDto,
  type UserWithScopesDto,
} from "@/lib/api";
import { formatIpAddress } from "@/lib/ip-address";
import { describeUserAgent } from "@/lib/user-agent";

const USER_FILTERS: FacetedFilterConfig[] = [
  {
    id: "role",
    title: "Role",
    options: [
      { label: "Admin", value: "admin" },
      { label: "Member", value: "member" },
    ],
  },
  {
    id: "status",
    title: "Status",
    options: [
      { label: "Active", value: "active" },
      { label: "Reset required", value: "reset_required" },
      { label: "Disabled", value: "disabled" },
    ],
  },
];

function generateStrongPassword(): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%^&*-_";
  const all = upper + lower + digits + symbols;

  const pick = (chars: string) => {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);

    return chars[arr[0]! % chars.length]!;
  };

  const base = [
    pick(upper),
    pick(lower),
    pick(digits),
    pick(symbols),
    ...Array.from({ length: 12 }, () => pick(all)),
  ];

  return base.sort(() => Math.random() - 0.5).join("");
}

export function UsersPanel({ currentUserId }: { currentUserId?: string }) {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<UserWithScopesDto | null>(null);
  const [sessionsTarget, setSessionsTarget] = useState<UserWithScopesDto | null>(null);
  const [disableTarget, setDisableTarget] = useState<UserWithScopesDto | null>(null);

  const serverState = useServerTable({
    defaultPageSize: 10,
    defaultSortBy: "name",
    defaultSortDesc: false,
  });

  const roleCsv = serverState.getFilterCsv("role");
  const statusCsv = serverState.getFilterCsv("status");

  const usersQuery = useQuery({
    queryKey: ["users", "table", serverState.queryParams, roleCsv, statusCsv],
    queryFn: () =>
      usersApi.list({
        ...serverState.queryParams,
        role: roleCsv,
        status: statusCsv,
      }),
    placeholderData: keepPreviousData,
  });

  const connsQuery = useQuery({
    queryKey: ["connections"],
    queryFn: () => connectionsApi.list(),
  });

  const users = usersQuery.data?.users ?? [];
  const pagination = usersQuery.data?.pagination;
  const adminCount = usersQuery.data?.adminCount ?? 1;
  const totalUsers = usersQuery.data?.totalUsers ?? users.length;
  const connections = connsQuery.data?.connections ?? [];

  const [deleteTarget, setDeleteTarget] = useState<UserWithScopesDto | null>(null);

  const handleDelete = useCallback(
    async (u: UserWithScopesDto) => {
      try {
        await usersApi.remove(u.id);
        await queryClient.invalidateQueries({ queryKey: ["users"] });
        toast.success(`Deleted ${u.email}`);
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Delete failed");
      }
    },
    [queryClient],
  );

  const handleDisable = useCallback(
    async (u: UserWithScopesDto) => {
      try {
        const res = await userAccessApi.disable(u.id);
        await queryClient.invalidateQueries({ queryKey: ["users"] });

        const signedOut =
          res.revokedSessions > 0 ? ` and signed out ${res.revokedSessions} session(s)` : "";

        toast.success(`Disabled ${u.email}${signedOut}`);
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Could not disable user");
      }
    },
    [queryClient],
  );

  const handleEnable = useCallback(
    async (u: UserWithScopesDto) => {
      try {
        await userAccessApi.enable(u.id);
        await queryClient.invalidateQueries({ queryKey: ["users"] });
        toast.success(`Enabled ${u.email}`);
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Could not enable user");
      }
    },
    [queryClient],
  );

  const columns = useMemo<DataTableColumnDef<UserWithScopesDto>[]>(
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: ({ column }) => <DataTableColumnHeader column={column} title="User" />,
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-foreground">{row.original.name}</div>
            <div className="truncate font-mono text-[10.5px] text-muted-foreground">
              {row.original.email}
            </div>
          </div>
        ),
      },
      {
        id: "role",
        accessorKey: "role",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Role" />,
        cell: ({ row }) => (
          <Badge variant={row.original.role === "admin" ? "signal" : "concrete"}>
            {row.original.role}
          </Badge>
        ),
      },
      {
        id: "status",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
        cell: ({ row }) =>
          row.original.disabled ? (
            <Badge variant="destructive">Disabled</Badge>
          ) : row.original.mustChangePassword ? (
            <Badge variant="amber">Reset required</Badge>
          ) : (
            <Badge variant="concrete">Active</Badge>
          ),
      },
      {
        id: "scopes",
        enableSorting: false,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Access" />,
        cell: ({ row }) => {
          const u = row.original;

          if (u.role === "admin") {
            return <span className="font-mono text-[11px] text-muted-foreground">Full access</span>;
          }

          if (u.scopes.length === 0) {
            return (
              <span className="font-mono text-[11px] text-muted-foreground">
                No access assigned
              </span>
            );
          }

          return (
            <div className="flex flex-wrap gap-1">
              {u.scopes.slice(0, 2).map((s) => (
                <Badge key={s.id} variant="concrete" className="capitalize">
                  {s.bucket ?? "All buckets"}
                  {s.prefix ? `/${s.prefix}` : ""} · {s.preset}
                </Badge>
              ))}
              {u.scopes.length > 2 && <Badge variant="concrete">+{u.scopes.length - 2}</Badge>}
            </div>
          );
        },
      },
      {
        id: "createdAt",
        accessorKey: "createdAt",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Created" />,
        cell: ({ row }) => (
          <span className="font-mono text-[11px] text-muted-foreground">
            {new Date(row.original.createdAt).toLocaleDateString()}
          </span>
        ),
      },
      {
        id: "actions",
        enableSorting: false,
        enableHiding: false,
        header: () => <div className="text-right">Actions</div>,
        cell: ({ row }) => {
          const u = row.original;
          const isSoleAdmin = u.role === "admin" && adminCount <= 1;
          const isSelf = u.id === currentUserId;

          return (
            <div className="flex items-center justify-end gap-1">
              <Button
                variant="outline"
                size="xs"
                className="h-7 px-2"
                onClick={() => setResetTarget(u)}
              >
                <KeyRound strokeWidth={1.5} className="h-3 w-3" />
                <span>Reset</span>
              </Button>
              <HintTooltip content="Signed-in devices">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Sessions for ${u.email}`}
                  className="h-7 w-7 text-muted-foreground"
                  onClick={() => setSessionsTarget(u)}
                >
                  <MonitorSmartphone strokeWidth={1.5} className="h-3.5 w-3.5" />
                </Button>
              </HintTooltip>
              {u.disabled ? (
                <HintTooltip content="Enable sign-in">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Enable ${u.email}`}
                    className="h-7 w-7 text-muted-foreground"
                    onClick={() => void handleEnable(u)}
                  >
                    <UserCheck strokeWidth={1.5} className="h-3.5 w-3.5" />
                  </Button>
                </HintTooltip>
              ) : (
                <HintTooltip
                  content={isSelf ? "You cannot disable your own account" : "Disable sign-in"}
                  wrapDisabled={isSelf}
                >
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={isSelf}
                    aria-label={`Disable ${u.email}`}
                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    onClick={() => setDisableTarget(u)}
                  >
                    <Ban strokeWidth={1.5} className="h-3.5 w-3.5" />
                  </Button>
                </HintTooltip>
              )}
              <HintTooltip
                content={isSoleAdmin ? "Cannot delete the last remaining Admin" : "Delete user"}
                wrapDisabled={isSoleAdmin}
              >
                <Button
                  variant="ghost"
                  size="icon-xs"
                  disabled={isSoleAdmin}
                  aria-label="Delete user"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  onClick={() => setDeleteTarget(u)}
                >
                  <Trash2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                </Button>
              </HintTooltip>
            </div>
          );
        },
      },
    ],
    [adminCount, currentUserId, handleEnable],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 border-b border-border/60 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-bold tracking-tight">Users &amp; access</h2>
          <p className="text-xs text-muted-foreground">
            Manage who can sign in and which buckets or folders they can access.
          </p>
        </div>
        <Button
          variant="signal"
          size="sm"
          className="self-start sm:self-auto"
          onClick={() => setCreateOpen(true)}
        >
          <UserPlus strokeWidth={1.5} className="h-3.5 w-3.5" />
          <span>Add user</span>
        </Button>
      </div>

      {/* 2 Account Type summary cards */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2">
            <Shield strokeWidth={1.5} className="h-4 w-4 text-primary" />
            <span className="font-display text-sm font-bold">Admin</span>
            <Badge variant="signal">{adminCount}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Full access to all storage, settings, and users. At least one Admin is always kept to
            prevent lockout.
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2">
            <span className="font-display text-sm font-bold">Member</span>
            <Badge variant="concrete">{Math.max(0, totalUsers - adminCount)}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Access only the buckets and folders you assign, with Viewer, Editor, Manager, or Custom
            permissions.
          </p>
        </div>
      </div>

      {usersQuery.isError ? (
        <InlineError
          error={usersQuery.error}
          fallback="Could not load users."
          onRetry={() => void usersQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={users}
          totalRows={pagination?.total ?? users.length}
          pageCount={pagination?.pageCount ?? 1}
          serverState={serverState}
          loading={usersQuery.isLoading}
          fetching={usersQuery.isFetching}
          searchPlaceholder="Search name or email..."
          facetedFilters={USER_FILTERS}
          getRowId={(row) => row.id}
          emptyState={
            <div className="font-mono text-xs text-muted-foreground">No matching users.</div>
          }
        />
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete user account?"
        description={
          <>
            Permanently delete{" "}
            <span className="font-mono text-foreground">{deleteTarget?.name}</span> (
            <span className="font-mono text-foreground">{deleteTarget?.email}</span>), revoke all
            active sessions, and remove their folder access rules? This cannot be undone.
          </>
        }
        confirmLabel="Delete user"
        onConfirm={async () => {
          if (deleteTarget) await handleDelete(deleteTarget);
        }}
      />

      <ConfirmDialog
        open={disableTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDisableTarget(null);
        }}
        title="Disable this account?"
        description={
          <>
            <span className="font-mono text-foreground">{disableTarget?.email}</span> will be signed
            out everywhere and can&apos;t sign in with a password, passkey or SSO until you enable
            the account again. Their shares and access rules are kept.
          </>
        }
        confirmLabel="Disable account"
        onConfirm={async () => {
          if (disableTarget) await handleDisable(disableTarget);
        }}
      />

      {sessionsTarget && (
        <UserSessionsDialog user={sessionsTarget} onClose={() => setSessionsTarget(null)} />
      )}

      <CreateUserDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        connections={connections}
        onCreated={async () => {
          await queryClient.invalidateQueries({ queryKey: ["users"] });
        }}
      />

      {resetTarget && (
        <ResetPasswordDialog user={resetTarget} onClose={() => setResetTarget(null)} />
      )}
    </div>
  );
}

const PERMISSION_LABELS = new Map<ScopePermission, string>([
  ["objects:read", "View & download"],
  ["objects:upload", "Upload files"],
  ["objects:edit", "Edit & rename"],
  ["objects:delete", "Delete files"],
  ["shares:manage", "Share links"],
  ["buckets:create", "Create buckets"],
  ["buckets:manage", "Manage buckets"],
  ["activity:read", "View activity"],
]);

export interface DraftScopeRule {
  connectionId: string;
  buckets: string[];
  prefix: string;
  permissions: ScopePermission[];
}

export interface ExpandedScopeRule {
  connectionId: string;
  bucket: string | null;
  prefix: string | null;
  permissions: ScopePermission[];
}

export function expandScopeRules(rules: readonly DraftScopeRule[]): ExpandedScopeRule[] {
  const expanded: ExpandedScopeRule[] = [];

  for (const rule of rules) {
    const trimmedPrefix = rule.prefix.trim() || null;

    if (rule.buckets.length === 0) {
      expanded.push({
        connectionId: rule.connectionId,
        bucket: null,
        prefix: trimmedPrefix,
        permissions: rule.permissions,
      });
    } else {
      for (const bucketName of rule.buckets) {
        expanded.push({
          connectionId: rule.connectionId,
          bucket: bucketName,
          prefix: trimmedPrefix,
          permissions: rule.permissions,
        });
      }
    }
  }

  return expanded;
}

function ScopeRuleCard({
  rule,
  connections,
  onChange,
  onRemove,
}: {
  rule: DraftScopeRule;
  connections: ConnectionDto[];
  onChange: (next: DraftScopeRule) => void;
  onRemove: () => void;
}) {
  const preset = detectPermissionPreset(rule.permissions);
  const selectedConn = connections.find((c) => c.id === rule.connectionId);

  const buckets = useBucketOptions(rule.connectionId, selectedConn?.allowedBuckets);

  const connectionOptions: ComboboxOption[] = connections.map((c) => ({
    value: c.id,
    label: c.name,
  }));

  return (
    <div className="space-y-2.5 rounded-lg border border-border bg-muted/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge variant={preset === "custom" ? "amber" : "signal"}>{preset}</Badge>
        <div className="flex items-center gap-1">
          {(["viewer", "editor", "manager"] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => onChange({ ...rule, permissions: [...PERMISSION_PRESETS[p]] })}
              className="rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[10px] capitalize hover:border-primary"
            >
              {p}
            </button>
          ))}
          <HintTooltip content="Remove rule">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Remove rule"
              onClick={onRemove}
              className="ml-1 h-6 w-6 text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <div className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Connection
          </div>
          <Combobox
            aria-label="Rule connection"
            options={connectionOptions}
            value={rule.connectionId}
            onValueChange={(nextConnId) =>
              onChange({ ...rule, connectionId: nextConnId, buckets: [] })
            }
            placeholder="Select connection..."
            searchPlaceholder="Search connections..."
            emptyText="No connections found."
          />
        </div>
        <div className="space-y-1">
          <div className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Folder path (optional)
          </div>
          <Input
            mono
            placeholder="Folder path (optional)"
            value={rule.prefix}
            onChange={(e) => onChange({ ...rule, prefix: e.target.value })}
          />
        </div>
      </div>

      <div className="space-y-1">
        <div className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
          Buckets
        </div>
        <MultiCombobox
          aria-label="Rule buckets"
          options={buckets.options}
          values={rule.buckets}
          onValuesChange={(nextBuckets) => onChange({ ...rule, buckets: nextBuckets })}
          loading={buckets.isLoading}
          allowCustom
          placeholder="All buckets"
          searchPlaceholder="Search buckets..."
          emptyText="No buckets found."
          clearLabel="All buckets"
        />
      </div>

      <div className="grid grid-cols-2 gap-1.5 pt-1 sm:grid-cols-4">
        {SCOPE_PERMISSIONS.map((perm) => {
          const has = rule.permissions.includes(perm);

          return (
            <label
              key={perm}
              title={perm}
              className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
            >
              <Checkbox
                checked={has}
                onCheckedChange={(checked) => {
                  const next = checked
                    ? [...new Set([...rule.permissions, perm])]
                    : rule.permissions.filter((p) => p !== perm);

                  onChange({ ...rule, permissions: next });
                }}
              />
              <span>{PERMISSION_LABELS.get(perm) ?? perm}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

function CreateUserDialog({
  open,
  onOpenChange,
  connections,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connections: ConnectionDto[];
  onCreated: () => Promise<void>;
}) {
  const fieldId = useId();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AccountRole>("member");
  const [password, setPassword] = useState(() => generateStrongPassword());
  const [showPw, setShowPw] = useState(true);
  const [mustChange, setMustChange] = useState(true);
  const [scopes, setScopes] = useState<DraftScopeRule[]>([]);
  const [saving, setSaving] = useState(false);

  const addScope = () => {
    if (connections.length === 0) {
      toast.error("Create a storage connection first");

      return;
    }

    setScopes((prev) => [
      ...prev,
      {
        connectionId: connections[0]!.id,
        buckets: [],
        prefix: "",
        permissions: [...PERMISSION_PRESETS.viewer],
      },
    ]);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);

    try {
      await usersApi.create({
        name: name.trim(),
        email: email.trim(),
        role,
        password,
        mustChangePassword: mustChange,
        scopes: role === "member" ? expandScopeRules(scopes) : [],
      });
      await onCreated();
      toast.success(`Created ${email}`);
      onOpenChange(false);
      setName("");
      setEmail("");
      setPassword(generateStrongPassword());
      setScopes([]);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create user");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-display text-base font-bold">Create user</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <FieldLabel htmlFor={`${fieldId}-name`}>Name</FieldLabel>
                <Input
                  id={`${fieldId}-name`}
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full name"
                />
              </div>
              <div className="space-y-1">
                <FieldLabel htmlFor={`${fieldId}-email`}>Email</FieldLabel>
                <Input
                  id={`${fieldId}-email`}
                  required
                  mono
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="member@company.com"
                />
              </div>
            </div>

            <div className="space-y-1">
              <FieldLabel id={`${fieldId}-role`} asChild>
                <span>Account type</span>
              </FieldLabel>
              <div
                role="group"
                aria-labelledby={`${fieldId}-role`}
                className="grid grid-cols-2 gap-2"
              >
                {(["member", "admin"] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={role === r}
                    onClick={() => setRole(r)}
                    className={`rounded-md border px-3 py-2 text-left font-mono text-xs capitalize ${
                      role === r
                        ? "border-primary bg-accent text-foreground"
                        : "border-input text-muted-foreground"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor={`${fieldId}-password`}>Temporary password</FieldLabel>
              <div className="flex gap-1.5">
                <Input
                  id={`${fieldId}-password`}
                  required
                  mono
                  type={showPw ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <HintTooltip content={showPw ? "Hide password" : "Show password"}>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={() => setShowPw((v) => !v)}
                    aria-label={showPw ? "Hide password" : "Show password"}
                  >
                    {showPw ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </Button>
                </HintTooltip>
                <HintTooltip content="Generate strong password">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={() => setPassword(generateStrongPassword())}
                    aria-label="Generate strong password"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                </HintTooltip>
                <HintTooltip content="Copy login details">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={() => {
                      void navigator.clipboard.writeText(
                        `URL: ${window.location.origin}/login\nEmail: ${email}\nPassword: ${password}`,
                      );
                      toast.success("Copied login details");
                    }}
                    aria-label="Copy login details"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                </HintTooltip>
              </div>
              <label className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                <Checkbox checked={mustChange} onCheckedChange={(v) => setMustChange(Boolean(v))} />
                <span>Require password change on next sign-in</span>
              </label>
            </div>

            {role === "member" && (
              <div className="space-y-2 border-t border-border pt-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                    Bucket &amp; folder access
                  </span>
                  <Button type="button" variant="outline" size="xs" onClick={addScope}>
                    <Plus className="h-3 w-3" />
                    <span>Add rule</span>
                  </Button>
                </div>

                {scopes.map((rule, idx) => (
                  <ScopeRuleCard
                    key={idx}
                    rule={rule}
                    connections={connections}
                    onChange={(nextRule) =>
                      setScopes((prev) => prev.map((r, i) => (i === idx ? nextRule : r)))
                    }
                    onRemove={() => setScopes((prev) => prev.filter((_, i) => i !== idx))}
                  />
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" size="sm" disabled={saving}>
              {saving ? "Creating..." : "Create user"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ResetPasswordDialog({ user, onClose }: { user: UserWithScopesDto; onClose: () => void }) {
  const [password, setPassword] = useState(() => generateStrongPassword());
  const [mustChange, setMustChange] = useState(true);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);

    try {
      await usersApi.resetPassword(user.id, {
        password,
        mustChangePassword: mustChange,
        revokeSessions: true,
      });
      toast.success(`Reset password for ${user.email}`);
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Reset failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-base font-bold">
            Reset password · {user.name}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-3 p-5">
            <div className="flex gap-1.5">
              <Input
                mono
                aria-label="New temporary password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="Generate a new password"
                onClick={() => setPassword(generateStrongPassword())}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="Copy password"
                onClick={() => {
                  void navigator.clipboard.writeText(password);
                  toast.success("Copied password");
                }}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox checked={mustChange} onCheckedChange={(v) => setMustChange(Boolean(v))} />
              <span>Force password update on next sign-in</span>
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" size="sm" disabled={saving}>
              {saving ? "Resetting..." : "Reset password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function UserSessionsDialog({
  user,
  onClose,
}: {
  user: UserWithScopesDto;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [pendingId, setPendingId] = useState<string | null>(null);

  const sessionsQuery = useQuery({
    queryKey: ["users", "sessions", user.id],
    queryFn: () => userAccessApi.sessions(user.id),
  });

  const sessions = sessionsQuery.data?.sessions ?? [];

  const revoke = async (sessionId: string) => {
    setPendingId(sessionId);

    try {
      const res = await userAccessApi.revokeSession(user.id, sessionId);
      await queryClient.invalidateQueries({ queryKey: ["users", "sessions", user.id] });
      toast.success(
        sessionId === "all" ? `Signed out ${res.revoked} session(s)` : "Session signed out",
      );
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not sign out session");
    } finally {
      setPendingId(null);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Signed-in devices</DialogTitle>
          <p className="font-mono text-[11px] text-muted-foreground">{user.email}</p>
        </DialogHeader>

        {sessionsQuery.isError ? (
          <InlineError
            error={sessionsQuery.error}
            fallback="Could not load sessions."
            onRetry={() => void sessionsQuery.refetch()}
          />
        ) : sessionsQuery.isLoading ? (
          <div className="py-6 text-center font-mono text-xs text-muted-foreground">Loading…</div>
        ) : sessions.length === 0 ? (
          <div className="py-6 text-center font-mono text-xs text-muted-foreground">
            No active sessions.
          </div>
        ) : (
          <div className="max-h-[320px] divide-y divide-border overflow-y-auto">
            {sessions.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <Laptop strokeWidth={1.5} className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 font-mono text-xs">
                      <span className="truncate">{formatIpAddress(s.ipAddress)}</span>
                      {s.isCurrent && <Badge variant="emerald">This device</Badge>}
                    </div>
                    <div
                      className="truncate font-mono text-[10px] text-muted-foreground"
                      title={s.userAgent || undefined}
                    >
                      {describeUserAgent(s.userAgent)} · active{" "}
                      {new Date(s.updatedAt).toLocaleString()}
                    </div>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  aria-label="Sign out session"
                  disabled={pendingId !== null}
                  onClick={() => void revoke(s.id)}
                >
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={sessions.length === 0 || pendingId !== null}
            onClick={() => void revoke("all")}
          >
            Sign out everywhere
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
