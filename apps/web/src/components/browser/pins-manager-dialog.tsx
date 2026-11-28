import { useMemo, useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  Check,
  Folder,
  HardDrive,
  Pencil,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { ProviderLogo } from "@/components/provider-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { HintTooltip } from "@/components/ui/tooltip";
import type { BookmarkDto, ConnectionDto } from "@/lib/api";

export interface BookmarkContextLabels {
  subtitle: string;
  fullPath: string;
}

/**
 * Formats a concise bucket/parent-path subtitle and full hover tooltip path for a bookmark.
 */
export function formatBookmarkContext(
  bm: BookmarkDto,
  connectionName?: string,
  showConnection = false,
): BookmarkContextLabels {
  const cleanPrefix = bm.prefix.replace(/^\/+|\/+$/g, "");
  const connPrefix = showConnection && connectionName ? `${connectionName} · ` : "";
  const fullPath = `${connPrefix}${bm.bucket}/${cleanPrefix ? `${cleanPrefix}/` : ""}`;

  let base: string;

  if (!cleanPrefix) {
    base = bm.label === bm.bucket ? "bucket root" : `${bm.bucket}/`;
  } else {
    const segments = cleanPrefix.split("/");
    const lastSeg = segments[segments.length - 1];

    if (lastSeg === bm.label) {
      const parent = segments.slice(0, -1).join("/");
      base = parent ? `${bm.bucket} / ${parent}` : bm.bucket;
    } else {
      base = `${bm.bucket} / ${cleanPrefix}`;
    }
  }

  const subtitle = showConnection && connectionName ? `${connectionName} · ${base}` : base;

  return { subtitle, fullPath };
}

export interface PinsManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookmarks: BookmarkDto[];
  connections: ConnectionDto[];
  activeConnectionId: string | null;
  activeBucket: string | null;
  activePrefix: string;
  onJumpBookmark: (bm: BookmarkDto) => void;
  onRenameBookmark: (id: string, label: string) => Promise<void> | void;
  onDeleteBookmark: (id: string) => Promise<void> | void;
}

interface BucketPinGroup {
  bucket: string;
  pins: BookmarkDto[];
}

interface ConnectionPinGroup {
  connectionId: string;
  connection: ConnectionDto | null;
  connectionName: string;
  buckets: BucketPinGroup[];
}

export function PinsManagerDialog({
  open,
  onOpenChange,
  bookmarks,
  connections,
  activeConnectionId,
  activeBucket,
  activePrefix,
  onJumpBookmark,
  onRenameBookmark,
  onDeleteBookmark,
}: PinsManagerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        {open && (
          <PinsManagerInner
            bookmarks={bookmarks}
            connections={connections}
            activeConnectionId={activeConnectionId}
            activeBucket={activeBucket}
            activePrefix={activePrefix}
            onJumpBookmark={(bm) => {
              onJumpBookmark(bm);
              onOpenChange(false);
            }}
            onRenameBookmark={onRenameBookmark}
            onDeleteBookmark={onDeleteBookmark}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PinsManagerInner({
  bookmarks,
  connections,
  activeConnectionId,
  activeBucket,
  activePrefix,
  onJumpBookmark,
  onRenameBookmark,
  onDeleteBookmark,
  onClose,
}: Omit<PinsManagerDialogProps, "open" | "onOpenChange"> & { onClose: () => void }) {
  const [filter, setFilter] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);

  const connMap = useMemo(() => {
    const map = new Map<string, ConnectionDto>();

    for (const c of connections) {
      map.set(c.id, c);
    }

    return map;
  }, [connections]);

  const grouped = useMemo<ConnectionPinGroup[]>(() => {
    const q = filter.trim().toLowerCase();
    const byConn = new Map<string, Map<string, BookmarkDto[]>>();

    for (const bm of bookmarks) {
      const conn = connMap.get(bm.connectionId) ?? null;
      const connName = conn?.name ?? "Unknown connection";

      if (q) {
        const hay = `${bm.label} ${bm.bucket} ${bm.prefix} ${connName}`.toLowerCase();

        if (!hay.includes(q)) continue;
      }

      let byBucket = byConn.get(bm.connectionId);

      if (!byBucket) {
        byBucket = new Map<string, BookmarkDto[]>();
        byConn.set(bm.connectionId, byBucket);
      }

      const list = byBucket.get(bm.bucket) ?? [];
      list.push(bm);
      byBucket.set(bm.bucket, list);
    }

    const result: ConnectionPinGroup[] = [];

    for (const [connectionId, byBucket] of byConn.entries()) {
      const conn = connMap.get(connectionId) ?? null;
      const buckets: BucketPinGroup[] = [];

      for (const [bucket, pins] of byBucket.entries()) {
        buckets.push({ bucket, pins });
      }

      buckets.sort((a, b) => a.bucket.localeCompare(b.bucket));
      result.push({
        connectionId,
        connection: conn,
        connectionName: conn?.name ?? "Unknown connection",
        buckets,
      });
    }

    result.sort((a, b) => {
      if (a.connectionId === activeConnectionId && b.connectionId !== activeConnectionId) {
        return -1;
      }

      if (b.connectionId === activeConnectionId && a.connectionId !== activeConnectionId) {
        return 1;
      }

      return a.connectionName.localeCompare(b.connectionName);
    });

    return result;
  }, [bookmarks, connMap, filter, activeConnectionId]);

  const handleSaveEdit = async (e?: FormEvent) => {
    if (e) e.preventDefault();

    if (!editingId) return;
    const trimmed = editingLabel.trim();

    if (!trimmed) return;
    setSavingId(editingId);

    try {
      await onRenameBookmark(editingId, trimmed);
      setEditingId(null);
      setEditingLabel("");
    } finally {
      setSavingId(null);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-base font-bold">
          Manage pinned folders
        </DialogTitle>
        <DialogDescription className="text-xs">
          {bookmarks.length} pinned {bookmarks.length === 1 ? "location" : "locations"} organized by
          connection and bucket.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3 p-5">
        {bookmarks.length > 0 && (
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              mono
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter pins by label, bucket, or path..."
              className="pl-8"
              aria-label="Filter pinned folders"
            />
          </div>
        )}

        <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
          {bookmarks.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center font-mono text-xs text-muted-foreground">
              No pinned folders yet. Click the star next to any bucket or folder path to pin it.
            </div>
          ) : grouped.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center font-mono text-xs text-muted-foreground">
              No pinned folders match "{filter.trim()}".
            </div>
          ) : (
            grouped.map((connGroup) => (
              <div key={connGroup.connectionId} className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-1">
                  <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] font-medium text-foreground">
                    {connGroup.connection ? (
                      <ProviderLogo
                        provider={connGroup.connection.provider}
                        className="h-3.5 w-3.5 shrink-0"
                      />
                    ) : (
                      <HardDrive className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate">{connGroup.connectionName}</span>
                  </div>
                  {connGroup.connectionId === activeConnectionId && (
                    <Badge variant="signal" className="shrink-0">
                      Active
                    </Badge>
                  )}
                </div>

                <div className="space-y-2">
                  {connGroup.buckets.map((bucketGroup) => (
                    <div
                      key={`${connGroup.connectionId}:${bucketGroup.bucket}`}
                      className="overflow-hidden rounded-lg border border-border bg-muted/20"
                    >
                      <div className="flex items-center justify-between border-b border-border/70 bg-muted/40 px-3 py-1.5 font-mono text-[11px] text-foreground">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Folder strokeWidth={1.5} className="h-3.5 w-3.5 shrink-0 text-primary" />
                          <span className="truncate font-medium">{bucketGroup.bucket}</span>
                        </div>
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {bucketGroup.pins.length} {bucketGroup.pins.length === 1 ? "pin" : "pins"}
                        </span>
                      </div>

                      <div className="divide-y divide-border/60">
                        {bucketGroup.pins.map((bm) => {
                          const isCurrent =
                            bm.connectionId === activeConnectionId &&
                            bm.bucket === activeBucket &&
                            bm.prefix === activePrefix;

                          const isEditing = editingId === bm.id;
                          const cleanPrefix = bm.prefix.replace(/^\/+|\/+$/g, "");

                          return (
                            <div
                              key={bm.id}
                              className="flex items-center justify-between gap-2 px-3 py-2"
                            >
                              {isEditing ? (
                                <form
                                  onSubmit={handleSaveEdit}
                                  className="flex min-w-0 flex-1 items-center gap-1.5"
                                >
                                  <Input
                                    mono
                                    autoFocus
                                    value={editingLabel}
                                    onChange={(e) => setEditingLabel(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Escape") {
                                        e.stopPropagation();
                                        setEditingId(null);
                                        setEditingLabel("");
                                      }
                                    }}
                                    maxLength={80}
                                    aria-label="Pin label"
                                    className="h-7 text-xs"
                                  />
                                  <Button
                                    type="submit"
                                    variant="signal"
                                    size="icon-xs"
                                    disabled={savingId === bm.id || !editingLabel.trim()}
                                    aria-label="Save pin name"
                                  >
                                    <Check className="h-3 w-3" />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    onClick={() => {
                                      setEditingId(null);
                                      setEditingLabel("");
                                    }}
                                    aria-label="Cancel rename"
                                  >
                                    <X className="h-3 w-3" />
                                  </Button>
                                </form>
                              ) : (
                                <>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <Star
                                        strokeWidth={1.5}
                                        className="h-3 w-3 shrink-0 fill-primary text-primary"
                                      />
                                      <span className="truncate font-mono text-xs font-medium text-foreground">
                                        {bm.label}
                                      </span>
                                      {isCurrent && (
                                        <Badge variant="concrete" className="shrink-0">
                                          Open
                                        </Badge>
                                      )}
                                    </div>
                                    <div className="mt-0.5 truncate pl-4.5 font-mono text-[10.5px] text-muted-foreground">
                                      {cleanPrefix ? `${cleanPrefix}/` : "bucket root"}
                                    </div>
                                  </div>

                                  <div className="flex shrink-0 items-center gap-1">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="xs"
                                      onClick={() => onJumpBookmark(bm)}
                                    >
                                      <span>Open</span>
                                      <ArrowUpRight className="h-3 w-3" />
                                    </Button>
                                    <HintTooltip content="Rename pin">
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-xs"
                                        aria-label={`Rename ${bm.label}`}
                                        onClick={() => {
                                          setEditingId(bm.id);
                                          setEditingLabel(bm.label);
                                        }}
                                      >
                                        <Pencil className="h-3 w-3" />
                                      </Button>
                                    </HintTooltip>
                                    <HintTooltip content="Unpin">
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-xs"
                                        className="text-muted-foreground hover:text-destructive"
                                        aria-label={`Unpin ${bm.label}`}
                                        onClick={() => void onDeleteBookmark(bm.id)}
                                      >
                                        <Trash2 className="h-3 w-3" />
                                      </Button>
                                    </HintTooltip>
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          Close
        </Button>
      </DialogFooter>
    </>
  );
}
