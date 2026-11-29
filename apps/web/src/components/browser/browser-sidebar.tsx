import { useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  Check,
  ChevronsUpDown,
  Folder,
  HardDrive,
  Layers,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Star,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { PROVIDER_PRESETS, validateBucketName } from "@kova/shared/providers";
import { formatBookmarkContext } from "@/components/browser/pins-manager-dialog";
import { ProviderLogo } from "@/components/provider-logo";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HintTooltip } from "@/components/ui/tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  ApiError,
  bucketsApi,
  type AuthUserDto,
  type BookmarkDto,
  type BucketDto,
  type ConnectionDto,
} from "@/lib/api";
import { cn } from "@/lib/utils";

export function BrowserSidebar({
  user,
  connections,
  activeConnection,
  onSelectConnection,
  buckets,
  bucketsLoading,
  activeBucket,
  activePrefix,
  onSelectBucket,
  onRefreshBuckets,
  bookmarks,
  onJumpBookmark,
  onRenameBookmark,
  onDeleteBookmark,
  onOpenManagePins,
  createBucketOpen,
  onCreateBucketOpenChange,
}: {
  user: AuthUserDto;
  connections: ConnectionDto[];
  activeConnection: ConnectionDto | null;
  onSelectConnection: (connId: string) => void;
  buckets: BucketDto[];
  bucketsLoading: boolean;
  activeBucket: string | null;
  activePrefix: string;
  onSelectBucket: (bucket: string) => void;
  onRefreshBuckets: () => void;
  bookmarks: BookmarkDto[];
  onJumpBookmark: (bm: BookmarkDto) => void;
  onRenameBookmark: (id: string, label: string) => Promise<void> | void;
  onDeleteBookmark: (id: string) => void;
  onOpenManagePins: () => void;
  createBucketOpen: boolean;
  onCreateBucketOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [bucketFilter, setBucketFilter] = useState("");
  const [newBucketName, setNewBucketName] = useState("");
  const [creatingBucket, setCreatingBucket] = useState(false);
  const [pinScope, setPinScope] = useState<"all" | "current">("all");
  const [editingPinId, setEditingPinId] = useState<string | null>(null);
  const [editingPinLabel, setEditingPinLabel] = useState("");
  const [savingPin, setSavingPin] = useState(false);

  const connectionMap = new Map<string, ConnectionDto>();

  for (const c of connections) {
    connectionMap.set(c.id, c);
  }

  const hasMultipleConnections = new Set(bookmarks.map((b) => b.connectionId)).size > 1;
  const effectivePinScope = hasMultipleConnections ? pinScope : "all";

  const visibleBookmarks =
    effectivePinScope === "current" && activeConnection
      ? bookmarks.filter((b) => b.connectionId === activeConnection.id)
      : [...bookmarks].sort((a, b) => {
          const aActive = a.connectionId === activeConnection?.id ? 0 : 1;
          const bActive = b.connectionId === activeConnection?.id ? 0 : 1;

          return aActive - bActive;
        });

  const supportsBucketCorsApi = activeConnection
    ? (PROVIDER_PRESETS[activeConnection.provider]?.supportsBucketCorsApi ?? true)
    : true;

  const [configureCorsOverride, setConfigureCorsOverride] = useState<{
    connectionId: string | null;
    value: boolean;
  } | null>(null);

  const activeConnectionId = activeConnection?.id ?? null;

  const configureCors =
    configureCorsOverride && configureCorsOverride.connectionId === activeConnectionId
      ? configureCorsOverride.value
      : supportsBucketCorsApi;

  const handleCreateBucketOpenChange = (open: boolean) => {
    if (!open) {
      setConfigureCorsOverride(null);
    }

    onCreateBucketOpenChange(open);
  };

  const filteredBuckets = buckets.filter((b) =>
    b.name.toLowerCase().includes(bucketFilter.trim().toLowerCase()),
  );

  const canCreateBucket =
    activeConnection !== null &&
    activeConnection.capabilities?.createBuckets !== "no" &&
    !activeConnection.capabilities?.scopedKey;

  const handleCreateBucket = async (e: FormEvent) => {
    e.preventDefault();

    if (!activeConnection) return;
    const trimmed = newBucketName.trim();
    const bucketErr = validateBucketName(trimmed);

    if (bucketErr) {
      toast.error(bucketErr);

      return;
    }

    setCreatingBucket(true);

    try {
      const res = await bucketsApi.create({
        connectionId: activeConnection.id,
        bucket: trimmed,
        configureCors,
      });

      toast.success(res.corsWarning ? res.corsWarning : `Created bucket ${res.bucket}`);
      handleCreateBucketOpenChange(false);
      setNewBucketName("");
      onRefreshBuckets();
      onSelectBucket(res.bucket);
    } catch (err) {
      toast.error(
        err instanceof ApiError
          ? err.hint
            ? `${err.message} — ${err.hint}`
            : err.message
          : "Failed to create bucket",
      );
    } finally {
      setCreatingBucket(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3 pt-1">
      {/* Searchable Connection Switcher */}
      <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-sidebar-border bg-background/80 px-2.5 py-2 text-left transition-colors hover:bg-background focus-visible:outline-none focus-visible:border-ring"
          >
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-secondary font-mono text-[10px] font-medium text-foreground">
                {activeConnection ? (
                  activeConnection.iconKind === "image" && activeConnection.iconValue ? (
                    <img
                      src={`/api/connections/${activeConnection.id}/icon?v=${activeConnection.iconValue}`}
                      alt={activeConnection.name}
                      className="h-full w-full rounded object-cover"
                    />
                  ) : (
                    <ProviderLogo provider={activeConnection.provider} className="h-4 w-4" />
                  )
                ) : (
                  <HardDrive strokeWidth={1.5} className="h-3.5 w-3.5" />
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate font-mono text-xs font-medium text-foreground">
                  {activeConnection?.name ?? "Select connection"}
                </div>
                {activeConnection && (
                  <div className="truncate font-mono text-[9.5px] text-muted-foreground">
                    {PROVIDER_PRESETS[activeConnection.provider]?.label ??
                      activeConnection.provider}
                  </div>
                )}
              </div>
            </div>
            <ChevronsUpDown
              strokeWidth={1.5}
              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
            />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[230px] rounded-xl border-input p-0 shadow-[0_18px_45px_-16px_rgba(26,29,27,0.35)]"
        >
          <Command>
            <CommandInput placeholder="Filter connections..." />
            <CommandList>
              <CommandEmpty className="py-4 text-center font-mono text-xs text-muted-foreground">
                No matching connection
              </CommandEmpty>
              <CommandGroup heading="Connections">
                {connections.map((conn) => (
                  <CommandItem
                    key={conn.id}
                    value={`${conn.name} ${conn.provider}`}
                    onSelect={() => {
                      onSelectConnection(conn.id);
                      setSwitcherOpen(false);
                    }}
                  >
                    <Check
                      className={cn(
                        "h-3.5 w-3.5 shrink-0",
                        activeConnection?.id === conn.id ? "opacity-100 text-primary" : "opacity-0",
                      )}
                    />
                    <ProviderLogo provider={conn.provider} className="h-3.5 w-3.5" />
                    <span className="truncate font-mono text-xs">{conn.name}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
              {user.role === "admin" && (
                <>
                  <CommandSeparator />
                  <CommandGroup>
                    <CommandItem
                      onSelect={() => {
                        setSwitcherOpen(false);
                        void navigate({
                          to: "/settings/$tab",
                          params: { tab: "connections" },
                          search: { new: "1", provider: undefined },
                        });
                      }}
                    >
                      <Plus strokeWidth={1.5} className="h-3.5 w-3.5 text-primary" />
                      <span className="text-xs font-medium">Add connection</span>
                    </CommandItem>
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {/* Pinned Folders */}
      {bookmarks.length > 0 && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-1.5 px-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            <span>Pinned ({bookmarks.length})</span>
            <div className="flex items-center gap-1">
              {hasMultipleConnections && (
                <div
                  role="group"
                  aria-label="Pinned folder scope"
                  className="flex items-center rounded border border-sidebar-border bg-background/60 p-0.5"
                >
                  {(
                    [
                      { scope: "current", label: "This connection only", Icon: HardDrive },
                      { scope: "all", label: "All connections", Icon: Layers },
                    ] as const
                  ).map(({ scope, label, Icon }) => (
                    <HintTooltip key={scope} content={label}>
                      <button
                        type="button"
                        aria-label={label}
                        aria-pressed={effectivePinScope === scope}
                        onClick={() => setPinScope(scope)}
                        className={cn(
                          "rounded p-1 transition-colors",
                          effectivePinScope === scope
                            ? "bg-foreground text-background"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Icon strokeWidth={1.5} className="h-3 w-3" />
                      </button>
                    </HintTooltip>
                  ))}
                </div>
              )}
              <HintTooltip content="Manage pinned folders">
                <button
                  type="button"
                  onClick={onOpenManagePins}
                  aria-label="Manage pinned folders"
                  className="rounded p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                >
                  <SlidersHorizontal strokeWidth={1.5} className="h-3 w-3" />
                </button>
              </HintTooltip>
            </div>
          </div>

          <div className="max-h-56 space-y-0.5 overflow-y-auto pr-0.5">
            {visibleBookmarks.map((bm) => {
              const conn = connectionMap.get(bm.connectionId);

              const { subtitle, fullPath } = formatBookmarkContext(
                bm,
                conn?.name,
                effectivePinScope === "all" && hasMultipleConnections,
              );

              const isActivePin =
                bm.connectionId === activeConnection?.id &&
                bm.bucket === activeBucket &&
                bm.prefix === activePrefix;

              if (editingPinId === bm.id) {
                return (
                  <form
                    key={bm.id}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const trimmed = editingPinLabel.trim();

                      if (!trimmed) return;
                      setSavingPin(true);

                      try {
                        await onRenameBookmark(bm.id, trimmed);
                        setEditingPinId(null);
                        setEditingPinLabel("");
                      } finally {
                        setSavingPin(false);
                      }
                    }}
                    className="flex items-center gap-1 rounded-md bg-sidebar-accent/70 px-1.5 py-1"
                  >
                    <Input
                      mono
                      autoFocus
                      value={editingPinLabel}
                      onChange={(e) => setEditingPinLabel(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setEditingPinId(null);
                          setEditingPinLabel("");
                        }
                      }}
                      maxLength={80}
                      aria-label="Rename pinned folder"
                      className="h-6 flex-1 bg-background px-1.5 text-[11px]"
                    />
                    <Button
                      type="submit"
                      variant="signal"
                      size="icon-xs"
                      disabled={savingPin || !editingPinLabel.trim()}
                      aria-label="Save pin name"
                      className="h-6 w-6 shrink-0"
                    >
                      <Check className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => {
                        setEditingPinId(null);
                        setEditingPinLabel("");
                      }}
                      aria-label="Cancel rename"
                      className="h-6 w-6 shrink-0"
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </form>
                );
              }

              return (
                <div
                  key={bm.id}
                  className={cn(
                    "group/pin flex items-start justify-between gap-1 rounded-md px-2 py-1.5 text-xs transition-colors",
                    isActivePin
                      ? "bg-sidebar-accent text-foreground"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                  )}
                >
                  <HintTooltip side="right" content={fullPath}>
                    <button
                      type="button"
                      onClick={() => onJumpBookmark(bm)}
                      className="flex min-w-0 flex-1 flex-col text-left"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Star
                          strokeWidth={1.5}
                          className="h-3 w-3 shrink-0 fill-primary text-primary"
                        />
                        <span className="truncate font-mono text-[11px] font-medium text-foreground">
                          {bm.label}
                        </span>
                      </span>
                      <span className="truncate pl-4.5 font-mono text-[9.5px] text-muted-foreground/85">
                        {subtitle}
                      </span>
                    </button>
                  </HintTooltip>
                  <div className="flex shrink-0 items-center gap-0.5 pt-0.5 opacity-0 transition-opacity group-hover/pin:opacity-100 group-has-[:focus-visible]/pin:opacity-100 [@media(hover:none)]:opacity-100">
                    <HintTooltip content="Rename pin">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingPinId(bm.id);
                          setEditingPinLabel(bm.label);
                        }}
                        aria-label="Rename pin"
                        className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                      >
                        <Pencil strokeWidth={1.5} className="h-2.5 w-2.5" />
                      </button>
                    </HintTooltip>
                    <HintTooltip content="Unpin">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteBookmark(bm.id);
                        }}
                        aria-label="Unpin"
                        className="rounded p-0.5 text-muted-foreground hover:text-destructive"
                      >
                        <X strokeWidth={1.5} className="h-3 w-3" />
                      </button>
                    </HintTooltip>
                  </div>
                </div>
              );
            })}
            {effectivePinScope === "current" && visibleBookmarks.length === 0 && (
              <div className="px-2 py-2 font-mono text-[10.5px] text-muted-foreground">
                No pins in this connection.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Buckets List */}
      <div className="flex min-h-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center justify-between px-1.5">
          <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Buckets ({buckets.length})
          </span>
          <div className="flex items-center gap-1">
            <HintTooltip
              content={bucketsLoading ? "Refreshing buckets..." : "Refresh buckets"}
              wrapDisabled={bucketsLoading || !activeConnection}
            >
              <button
                type="button"
                disabled={bucketsLoading || !activeConnection}
                onClick={onRefreshBuckets}
                aria-label="Refresh buckets"
                className="rounded p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                <RefreshCw
                  strokeWidth={1.5}
                  className={cn("h-3 w-3", bucketsLoading && "animate-spin")}
                />
              </button>
            </HintTooltip>
            <HintTooltip
              content={canCreateBucket ? "Create bucket" : "This API key cannot create buckets"}
              wrapDisabled={!canCreateBucket}
            >
              <button
                type="button"
                disabled={!canCreateBucket}
                onClick={() => onCreateBucketOpenChange(true)}
                aria-label="Create bucket"
                className="rounded p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground disabled:opacity-40"
              >
                {canCreateBucket ? (
                  <Plus strokeWidth={1.75} className="h-3 w-3" />
                ) : (
                  <Lock strokeWidth={1.5} className="h-3 w-3" />
                )}
              </button>
            </HintTooltip>
          </div>
        </div>

        {buckets.length > 5 && (
          <Input
            mono
            value={bucketFilter}
            onChange={(e) => setBucketFilter(e.target.value)}
            placeholder="Filter buckets..."
            className="h-7 bg-background/70 text-[11px]"
          />
        )}

        <ScrollArea className="flex-1">
          <div className="space-y-0.5 pr-1">
            {filteredBuckets.map((b) => (
              <button
                key={b.name}
                type="button"
                onClick={() => onSelectBucket(b.name)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-[11.5px] transition-colors",
                  activeBucket === b.name
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                )}
              >
                <Folder strokeWidth={1.5} className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{b.name}</span>
              </button>
            ))}
            {!bucketsLoading && filteredBuckets.length === 0 && (
              <div className="px-2 py-3 font-mono text-[11px] text-muted-foreground">
                No buckets found
              </div>
            )}
          </div>
        </ScrollArea>
      </div>

      {/* Create Bucket Dialog */}
      <Dialog open={createBucketOpen} onOpenChange={handleCreateBucketOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-display text-base font-bold">Create bucket</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateBucket}>
            <div className="space-y-4 p-5">
              <div className="space-y-1.5">
                <Label
                  htmlFor="create-bucket-name"
                  className="font-mono text-[10.5px] font-normal tracking-wider text-muted-foreground uppercase"
                >
                  Bucket name (DNS-compliant)
                </Label>
                <Input
                  id="create-bucket-name"
                  mono
                  required
                  autoFocus
                  value={newBucketName}
                  onChange={(e) => setNewBucketName(e.target.value.toLowerCase())}
                  placeholder="production-assets"
                />
                <p className="font-mono text-[10px] text-muted-foreground">
                  Lowercase letters, numbers, and hyphens (3–63 chars).
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <Checkbox
                  id="create-bucket-cors"
                  checked={configureCors}
                  onCheckedChange={(v) =>
                    setConfigureCorsOverride({
                      connectionId: activeConnectionId,
                      value: Boolean(v),
                    })
                  }
                />
                <Label htmlFor="create-bucket-cors" className="text-xs font-normal">
                  Configure CORS automatically for direct browser uploads
                </Label>
              </div>
              {!supportsBucketCorsApi && (
                <p className="font-mono text-[10px] text-muted-foreground">
                  Open-source MinIO configures CORS globally via MINIO_API_CORS_ALLOW_ORIGIN
                  (defaults to *), so per-bucket CORS setup is optional.
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleCreateBucketOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="signal" size="sm" disabled={creatingBucket}>
                {creatingBucket ? "Creating..." : "Create bucket"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
