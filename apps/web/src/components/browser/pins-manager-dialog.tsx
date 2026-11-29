import { useMemo, useState, type FormEvent } from "react";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowUpRight,
  Check,
  GripVertical,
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
import { cn } from "@/lib/utils";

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
  /** Pins in sidebar order. */
  bookmarks: BookmarkDto[];
  connections: ConnectionDto[];
  activeConnectionId: string | null;
  activeBucket: string | null;
  activePrefix: string;
  onJumpBookmark: (bm: BookmarkDto) => void;
  onRenameBookmark: (id: string, label: string) => Promise<void> | void;
  onDeleteBookmark: (id: string) => Promise<void> | void;
  /** Saves a new order (every pin id, top to bottom). */
  onReorderBookmarks: (ids: string[]) => Promise<void> | void;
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
  onReorderBookmarks,
}: PinsManagerDialogProps) {
  // Escape cancels a keyboard drag; it shouldn't also close the dialog.
  const [dragging, setDragging] = useState(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-xl"
        onEscapeKeyDown={(e) => {
          if (dragging) e.preventDefault();
        }}
      >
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
            onReorderBookmarks={onReorderBookmarks}
            onDraggingChange={setDragging}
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
  onReorderBookmarks,
  onDraggingChange,
  onClose,
}: Omit<PinsManagerDialogProps, "open" | "onOpenChange"> & {
  onDraggingChange: (dragging: boolean) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const connMap = useMemo(() => {
    const map = new Map<string, ConnectionDto>();

    for (const c of connections) {
      map.set(c.id, c);
    }

    return map;
  }, [connections]);

  const query = filter.trim().toLowerCase();

  const visible = query
    ? bookmarks.filter((bm) => {
        const connName = connMap.get(bm.connectionId)?.name ?? "";

        return `${bm.label} ${bm.bucket} ${bm.prefix} ${connName}`.toLowerCase().includes(query);
      })
    : bookmarks;

  // Reordering a filtered subset would be ambiguous, so it's only offered on the full list.
  const canReorder = !query && bookmarks.length > 1;

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    onDraggingChange(false);

    if (!over || active.id === over.id) return;

    const ids = bookmarks.map((bm) => bm.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));

    if (from < 0 || to < 0) return;

    void onReorderBookmarks(arrayMove(ids, from, to));
  };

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

  const cancelEdit = () => {
    setEditingId(null);
    setEditingLabel("");
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-base font-bold">
          Manage pinned folders
        </DialogTitle>
        <DialogDescription className="text-xs">
          {bookmarks.length} pinned {bookmarks.length === 1 ? "location" : "locations"}
          {bookmarks.length > 1 && ". Drag to change their order in the sidebar."}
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

        <div className="max-h-[55vh] overflow-y-auto pr-1">
          {bookmarks.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center font-mono text-xs text-muted-foreground">
              No pinned folders yet. Click the star next to any bucket or folder path to pin it.
            </div>
          ) : visible.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center font-mono text-xs text-muted-foreground">
              No pinned folders match "{filter.trim()}".
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragStart={() => onDraggingChange(true)}
              onDragCancel={() => onDraggingChange(false)}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={visible.map((bm) => bm.id)}
                strategy={verticalListSortingStrategy}
              >
                <ul
                  aria-label="Pinned folders"
                  className="divide-y divide-border/60 rounded-lg border border-border bg-muted/20"
                >
                  {visible.map((bm) => (
                    <SortablePinRow
                      key={bm.id}
                      bm={bm}
                      connection={connMap.get(bm.connectionId) ?? null}
                      sortable={canReorder}
                      isCurrent={
                        bm.connectionId === activeConnectionId &&
                        bm.bucket === activeBucket &&
                        bm.prefix === activePrefix
                      }
                      editing={editingId === bm.id}
                      editingLabel={editingLabel}
                      saving={savingId === bm.id}
                      onEditingLabelChange={setEditingLabel}
                      onStartEdit={() => {
                        setEditingId(bm.id);
                        setEditingLabel(bm.label);
                      }}
                      onCancelEdit={cancelEdit}
                      onSaveEdit={handleSaveEdit}
                      onOpen={() => onJumpBookmark(bm)}
                      onDelete={() => void onDeleteBookmark(bm.id)}
                    />
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
          )}
          {query && bookmarks.length > 1 && visible.length > 0 && (
            <p className="mt-2 px-1 font-mono text-[10.5px] text-muted-foreground">
              Clear the filter to reorder pins.
            </p>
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

interface SortablePinRowProps {
  bm: BookmarkDto;
  connection: ConnectionDto | null;
  /** False while the list is filtered (or has one pin): no drag handle. */
  sortable: boolean;
  isCurrent: boolean;
  editing: boolean;
  editingLabel: string;
  saving: boolean;
  onEditingLabelChange: (value: string) => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSaveEdit: (e?: FormEvent) => void;
  onOpen: () => void;
  onDelete: () => void;
}

function SortablePinRow({
  bm,
  connection,
  sortable,
  isCurrent,
  editing,
  editingLabel,
  saving,
  onEditingLabelChange,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onOpen,
  onDelete,
}: SortablePinRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: bm.id, disabled: !sortable });

  const { fullPath } = formatBookmarkContext(bm, connection?.name ?? "Unknown connection", true);

  return (
    <li
      ref={setNodeRef}
      style={{
        // Vertical list: ignore sideways pointer movement.
        transform: CSS.Translate.toString(transform ? { ...transform, x: 0 } : null),
        transition,
      }}
      className={cn(
        "relative flex items-center justify-between gap-2 py-2 pr-3 pl-1.5 first:rounded-t-lg last:rounded-b-lg",
        isDragging && "z-10 rounded-lg bg-muted shadow-md ring-1 ring-border",
      )}
    >
      {sortable ? (
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Reorder ${bm.label}`}
          className="flex h-7 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
      ) : (
        <span className="w-5 shrink-0" aria-hidden />
      )}

      {editing ? (
        <form onSubmit={onSaveEdit} className="flex min-w-0 flex-1 items-center gap-1.5">
          <Input
            mono
            autoFocus
            value={editingLabel}
            onChange={(e) => onEditingLabelChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                onCancelEdit();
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
            disabled={saving || !editingLabel.trim()}
            aria-label="Save pin name"
          >
            <Check className="h-3 w-3" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onCancelEdit}
            aria-label="Cancel rename"
          >
            <X className="h-3 w-3" />
          </Button>
        </form>
      ) : (
        <>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <Star strokeWidth={1.5} className="h-3 w-3 shrink-0 fill-primary text-primary" />
              <span className="truncate font-mono text-xs font-medium text-foreground">
                {bm.label}
              </span>
              {isCurrent && (
                <Badge variant="concrete" className="shrink-0">
                  Open
                </Badge>
              )}
            </div>
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 pl-4.5 font-mono text-[10.5px] text-muted-foreground">
              {connection ? (
                <ProviderLogo provider={connection.provider} className="h-3 w-3 shrink-0" />
              ) : (
                <HardDrive className="h-3 w-3 shrink-0" />
              )}
              <span className="truncate">{fullPath}</span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button type="button" variant="outline" size="xs" onClick={onOpen}>
              <span>Open</span>
              <ArrowUpRight className="h-3 w-3" />
            </Button>
            <HintTooltip content="Rename pin">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Rename ${bm.label}`}
                onClick={onStartEdit}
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
                onClick={onDelete}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </HintTooltip>
          </div>
        </>
      )}
    </li>
  );
}
