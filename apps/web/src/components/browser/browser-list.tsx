import { useEffect } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Download, Folder, Link2 } from "lucide-react";
import type { BrowserItemRow, BrowserRowHandlers } from "@/components/browser/row-types";
import { FileTypeIcon } from "@/components/browser/file-icon";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { HintTooltip } from "@/components/ui/tooltip";
import { useMoveDropTarget } from "@/hooks/use-move-drop-target";
import type { SortColumn, SortDirection } from "@/lib/browser-rows";
import { setMoveDragKeys } from "@/lib/move-drag";
import { formatBytes, formatShortDate } from "@/lib/uploader";
import { cn } from "@/lib/utils";

export const LIST_ROW_HEIGHT = 38;

/** Start loading the next page when the viewport is this many rows from the end. */
export const NEAR_END_ROWS = 40;

const SORT_LABELS: Record<SortColumn, string> = {
  name: "Name",
  size: "Size",
  modified: "Modified",
};

export interface SortState {
  sortBy: SortColumn;
  sortDir: SortDirection;
  onToggleSort: (column: SortColumn) => void;
}

/** One sortable column header; the arrow sits on the side facing the column alignment. */
export function SortHeaderButton({
  column,
  sort,
  align = "start",
  highlightActive = false,
  className,
}: {
  column: SortColumn;
  sort: SortState;
  align?: "start" | "end";
  highlightActive?: boolean;
  className?: string;
}) {
  const active = sort.sortBy === column;

  const arrow = active ? (
    sort.sortDir === "asc" ? (
      <ArrowUp className="h-3 w-3 text-foreground" />
    ) : (
      <ArrowDown className="h-3 w-3 text-foreground" />
    )
  ) : null;

  return (
    <button
      type="button"
      onClick={() => sort.onToggleSort(column)}
      aria-pressed={active}
      className={cn(
        "flex items-center gap-1 transition-colors hover:text-foreground",
        align === "end" && "justify-end text-right",
        highlightActive && active && "text-foreground",
        className,
      )}
    >
      {align === "end" && arrow}
      <span>{SORT_LABELS[column]}</span>
      {align === "start" && arrow}
    </button>
  );
}

export function BrowserListHeader({ sort }: { sort: SortState }) {
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-border bg-muted/35 px-3.5 py-1.5 font-mono text-[10px] font-medium tracking-wider text-muted-foreground uppercase select-none">
      <div className="w-4 shrink-0" />
      <SortHeaderButton column="name" sort={sort} className="min-w-0 flex-1 text-left" />
      <SortHeaderButton column="size" sort={sort} align="end" className="w-20" />
      <SortHeaderButton column="modified" sort={sort} align="end" className="hidden w-32 sm:flex" />
      <div className="w-16 shrink-0" />
    </div>
  );
}

export function BrowserGridSortBar({ sort, itemCount }: { sort: SortState; itemCount: number }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-muted/35 px-3.5 py-1.5 font-mono text-[10px] font-medium tracking-wider text-muted-foreground uppercase select-none">
      <div className="flex items-center gap-3">
        <span className="text-muted-foreground/70">Sort</span>
        <SortHeaderButton column="name" sort={sort} highlightActive />
        <SortHeaderButton column="size" sort={sort} highlightActive />
        <SortHeaderButton column="modified" sort={sort} highlightActive />
      </div>
      <span>
        {itemCount} {itemCount === 1 ? "item" : "items"}
      </span>
    </div>
  );
}

export interface BrowserListViewProps extends BrowserRowHandlers {
  rows: BrowserItemRow[];
  scrollElement: HTMLDivElement | null;
  selectedKeys: Set<string>;
  sharedKeys: Set<string>;
  inspectedKey: string | null;
}

/** Virtualized list view of folders and files. */
export function BrowserListView({
  rows,
  scrollElement,
  selectedKeys,
  sharedKeys,
  inspectedKey,
  focusedIndex = -1,
  onNearEnd,
  ...handlers
}: BrowserListViewProps) {
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => LIST_ROW_HEIGHT,
    overscan: 12,
  });

  const lastRenderedIndex = rowVirtualizer.getVirtualItems().at(-1)?.index ?? -1;

  useEffect(() => {
    if (onNearEnd && rows.length > 0 && lastRenderedIndex >= rows.length - NEAR_END_ROWS) {
      onNearEnd();
    }
  }, [onNearEnd, lastRenderedIndex, rows.length]);

  useEffect(() => {
    if (focusedIndex >= 0 && focusedIndex < rows.length) {
      rowVirtualizer.scrollToIndex(focusedIndex, { align: "auto" });
    }
  }, [focusedIndex, rows.length, rowVirtualizer]);

  return (
    <div
      style={{
        height: `${rowVirtualizer.getTotalSize()}px`,
        position: "relative",
        width: "100%",
      }}
    >
      {rowVirtualizer.getVirtualItems().map((vRow) => {
        const item = rows[vRow.index]!;

        return (
          <BrowserListRow
            key={item.key}
            item={item}
            index={vRow.index}
            top={vRow.start}
            height={vRow.size}
            checked={selectedKeys.has(item.key)}
            shared={sharedKeys.has(item.key)}
            focused={vRow.index === focusedIndex}
            inspected={item.kind === "file" && inspectedKey === item.key}
            handlers={handlers}
          />
        );
      })}
    </div>
  );
}

interface BrowserListRowProps {
  item: BrowserItemRow;
  index: number;
  top: number;
  height: number;
  checked: boolean;
  shared: boolean;
  focused: boolean;
  inspected: boolean;
  handlers: Omit<BrowserRowHandlers, "focusedIndex" | "onNearEnd">;
}

function BrowserListRow({
  item,
  index,
  top,
  height,
  checked,
  shared,
  focused,
  inspected,
  handlers,
}: BrowserListRowProps) {
  const { over, dropProps } = useMoveDropTarget(
    item.key,
    item.kind === "folder" ? handlers.onMoveDrop : undefined,
  );

  const dragKeys = handlers.getDragKeys?.(item) ?? null;

  const sharedBadge = shared && (
    <Badge variant="signal" className="shrink-0">
      <Link2 className="h-2.5 w-2.5" />
      Shared
    </Badge>
  );

  const onOpenClick = (e: React.MouseEvent) => {
    if (handlers.onRowClick) handlers.onRowClick(item, index, e);
    else handlers.onOpenItem(item);
  };

  return (
    <div
      data-focused={focused || undefined}
      draggable={Boolean(dragKeys)}
      onDragStart={(e) => {
        if (dragKeys) setMoveDragKeys(e.dataTransfer, dragKeys);
      }}
      {...dropProps}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: `${height}px`,
        transform: `translateY(${top}px)`,
      }}
      className={cn(
        "flex items-center gap-3 border-b border-border/60 px-3.5 text-xs hover:bg-muted/60",
        checked && "bg-primary/5",
        !checked && inspected && "bg-muted/50",
        focused && "shadow-[inset_2px_0_0_var(--primary)] ring-1 ring-ring/40 ring-inset",
        over && "bg-accent outline-1 outline-primary outline-dashed -outline-offset-2",
      )}
    >
      <Checkbox
        aria-label={`Select ${item.name}`}
        checked={checked}
        onClick={(e) => handlers.onCheckboxClick?.(item, index, e)}
        onCheckedChange={(v) => handlers.onToggleSelect(item.key, Boolean(v))}
      />
      {item.kind === "folder" ? (
        <button
          type="button"
          data-row-open
          onClick={onOpenClick}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left font-mono text-xs font-medium text-foreground outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Folder strokeWidth={1.5} className="h-4 w-4 shrink-0 text-primary" />
          <span className="truncate">{item.name}/</span>
          {item.itemCount !== null && (
            <span className="shrink-0 font-mono text-[10px] font-normal text-muted-foreground">
              {item.itemCount} {item.itemCount === 1 ? "item" : "items"}
            </span>
          )}
          {sharedBadge}
        </button>
      ) : (
        <button
          type="button"
          data-row-open
          onClick={onOpenClick}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left font-mono text-xs outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
        >
          <FileTypeIcon filename={item.name} size="sm" />
          <span className="truncate">{item.name}</span>
          {sharedBadge}
        </button>
      )}
      <div className="w-20 text-right font-mono text-[11px] text-muted-foreground">
        {item.size !== null ? formatBytes(item.size) : "—"}
      </div>
      <div className="hidden w-32 text-right font-mono text-[10.5px] text-muted-foreground sm:block">
        {item.modifiedLabel ?? formatShortDate(item.lastModified)}
      </div>
      <div className="flex w-16 items-center justify-end gap-0.5">
        {item.kind === "file" ? (
          <HintTooltip content="Download">
            <button
              type="button"
              onClick={() => handlers.onDownloadFile(item.key)}
              aria-label={`Download ${item.name}`}
              className="rounded p-1 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Download strokeWidth={1.5} className="h-3.5 w-3.5" />
            </button>
          </HintTooltip>
        ) : (
          <>
            {handlers.onDownloadFolder && (
              <HintTooltip content="Download folder as ZIP">
                <button
                  type="button"
                  onClick={() => handlers.onDownloadFolder?.(item.key)}
                  aria-label={`Download ${item.name} as ZIP`}
                  className="rounded p-1 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Download strokeWidth={1.5} className="h-3.5 w-3.5" />
                </button>
              </HintTooltip>
            )}
            {handlers.onShareFolder && (
              <HintTooltip content={shared ? "Manage share & passcode" : "Share folder"}>
                <button
                  type="button"
                  onClick={() => handlers.onShareFolder?.(item.key)}
                  aria-label={shared ? `Manage share for ${item.name}` : `Share ${item.name}`}
                  className="rounded p-1 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Link2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                </button>
              </HintTooltip>
            )}
          </>
        )}
      </div>
    </div>
  );
}
