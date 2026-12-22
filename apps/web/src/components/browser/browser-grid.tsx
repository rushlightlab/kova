import { useEffect, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Download, Folder, Link2 } from "lucide-react";
import { BreakableText } from "@/components/breakable-text";
import { FileTypeIcon } from "@/components/browser/file-icon";
import type { BrowserItemRow, BrowserRowHandlers } from "@/components/browser/row-types";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { HintTooltip, OverflowTooltip } from "@/components/ui/tooltip";
import { useMoveDropTarget } from "@/hooks/use-move-drop-target";
import { setMoveDragKeys } from "@/lib/move-drag";
import { formatBytes, formatShortDate } from "@/lib/uploader";
import { cn } from "@/lib/utils";

export type { BrowserItemRow } from "@/components/browser/row-types";

export const GRID_CARD_HEIGHT = 120;
export const GRID_ROW_GAP = 10;
export const GRID_PADDING = 16;

const GRID_BREAKPOINTS: ReadonlyArray<readonly [number, number]> = [
  [440, 1],
  [680, 2],
  [920, 3],
  [1180, 4],
  [1460, 5],
];

/**
 * Computes responsive grid columns from the scroll container's live width so
 * virtualized rows reflow smoothly when sidebars or the inspector resize.
 */
export function computeGridColumns(width: number): number {
  if (width <= 0) return 4;

  for (const [maxWidth, cols] of GRID_BREAKPOINTS) {
    if (width < maxWidth) return cols;
  }

  return 6;
}

export interface VirtualizedBrowserGridProps extends BrowserRowHandlers {
  rows: BrowserItemRow[];
  scrollElement: HTMLDivElement | null;
  selectedKeys: Set<string>;
  sharedKeys: Set<string>;
  inspectedKey: string | null;
  initialRect?: { width: number; height: number };
  /** Reports the current column count (for ↑/↓ keyboard movement). */
  onColumnCountChange?: (columns: number) => void;
  /** Optional preview drawn in place of the file icon (image thumbnails). */
  renderThumbnail?: (item: BrowserItemRow) => ReactNode;
  /** Card height; taller when thumbnails are shown. */
  cardHeight?: number;
}

/**
 * Virtualized object browser grid that renders only visible rows of cards while
 * maintaining feature parity with the list view.
 */
export function VirtualizedBrowserGrid({
  rows,
  scrollElement,
  selectedKeys,
  sharedKeys,
  inspectedKey,
  initialRect,
  onColumnCountChange,
  renderThumbnail,
  cardHeight = GRID_CARD_HEIGHT,
  focusedIndex = -1,
  onNearEnd,
  ...handlers
}: VirtualizedBrowserGridProps) {
  const [containerWidth, setContainerWidth] = useState<number>(
    () => scrollElement?.clientWidth || initialRect?.width || 0,
  );

  useEffect(() => {
    if (!scrollElement) return;

    const updateWidth = () => {
      const next = scrollElement.clientWidth;

      if (next > 0) setContainerWidth(next);
    };

    updateWidth();

    if (!("ResizeObserver" in window)) return;

    const observer = new window.ResizeObserver(updateWidth);
    observer.observe(scrollElement);

    return () => observer.disconnect();
  }, [scrollElement]);

  const effectiveWidth =
    containerWidth > 0 ? containerWidth : scrollElement?.clientWidth || initialRect?.width || 0;

  const columnCount = computeGridColumns(effectiveWidth);
  const rowCount = Math.ceil(rows.length / columnCount);

  useEffect(() => {
    onColumnCountChange?.(columnCount);
  }, [columnCount, onColumnCountChange]);

  const gridVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollElement,
    estimateSize: () => cardHeight,
    gap: GRID_ROW_GAP,
    paddingStart: GRID_PADDING,
    paddingEnd: GRID_PADDING,
    overscan: 4,
    initialRect,
  });

  const virtualRows = gridVirtualizer.getVirtualItems();
  const lastRenderedRow = virtualRows.at(-1)?.index ?? -1;

  useEffect(() => {
    if (onNearEnd && rowCount > 0 && lastRenderedRow >= rowCount - 8) onNearEnd();
  }, [onNearEnd, lastRenderedRow, rowCount]);

  useEffect(() => {
    if (focusedIndex >= 0 && focusedIndex < rows.length) {
      gridVirtualizer.scrollToIndex(Math.floor(focusedIndex / columnCount), { align: "auto" });
    }
  }, [focusedIndex, rows.length, columnCount, gridVirtualizer]);

  return (
    <div
      style={{
        height: `${gridVirtualizer.getTotalSize()}px`,
        position: "relative",
        width: "100%",
      }}
    >
      {virtualRows.map((vRow) => {
        const startIdx = vRow.index * columnCount;
        const rowItems = rows.slice(startIdx, startIdx + columnCount);

        return (
          <div
            key={vRow.key}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              height: `${vRow.size}px`,
              transform: `translateY(${vRow.start}px)`,
              gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
            }}
            className="grid gap-2.5 px-4"
          >
            {rowItems.map((item, offset) => (
              <GridCard
                key={item.key}
                item={item}
                index={startIdx + offset}
                checked={selectedKeys.has(item.key)}
                shared={sharedKeys.has(item.key)}
                focused={startIdx + offset === focusedIndex}
                inspected={item.kind === "file" && inspectedKey === item.key}
                thumbnail={
                  !renderThumbnail ? undefined : item.kind === "file" ? (
                    renderThumbnail(item)
                  ) : (
                    <div className="flex h-full items-center justify-center bg-muted/40">
                      <Folder strokeWidth={1.25} className="h-10 w-10 text-primary/80" />
                    </div>
                  )
                }
                handlers={handlers}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

interface GridCardProps {
  item: BrowserItemRow;
  index: number;
  checked: boolean;
  shared: boolean;
  focused: boolean;
  inspected: boolean;
  thumbnail: ReactNode;
  handlers: Omit<BrowserRowHandlers, "focusedIndex" | "onNearEnd">;
}

function GridCard({
  item,
  index,
  checked,
  shared,
  focused,
  inspected,
  thumbnail,
  handlers,
}: GridCardProps) {
  const { over, dropProps } = useMoveDropTarget(
    item.key,
    item.kind === "folder" ? handlers.onMoveDrop : undefined,
  );

  const dragKeys = handlers.getDragKeys?.(item) ?? null;
  const displayName = item.kind === "folder" ? `${item.name}/` : item.name;

  const onOpenClick = (e: React.MouseEvent) => {
    if (handlers.onRowClick) handlers.onRowClick(item, index, e);
    else handlers.onOpenItem(item);
  };

  return (
    <div
      onClick={onOpenClick}
      data-focused={focused || undefined}
      draggable={Boolean(dragKeys)}
      onDragStart={(e) => {
        if (dragKeys) setMoveDragKeys(e.dataTransfer, dragKeys);
      }}
      {...dropProps}
      className={cn(
        "flex h-full cursor-pointer flex-col justify-between overflow-hidden rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/50 hover:bg-muted/40",
        "has-[[data-row-open]:focus-visible]:ring-2 has-[[data-row-open]:focus-visible]:ring-ring",
        checked && "border-primary/60 bg-primary/5",
        !checked && inspected && "border-primary/50 bg-muted/40",
        focused && "ring-2 ring-ring/60",
        over && "border-dashed border-primary bg-accent",
      )}
    >
      <div className="flex h-7 shrink-0 items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div onClick={(e) => e.stopPropagation()} className="flex items-center">
            <Checkbox
              aria-label={`Select ${item.name}`}
              checked={checked}
              onClick={(e) => handlers.onCheckboxClick?.(item, index, e)}
              onCheckedChange={(v) => handlers.onToggleSelect(item.key, Boolean(v))}
            />
          </div>
          {!thumbnail &&
            (item.kind === "folder" ? (
              <Folder strokeWidth={1.5} className="h-5 w-5 shrink-0 text-primary" />
            ) : (
              <FileTypeIcon filename={item.name} size="md" />
            ))}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {shared && (
            <Badge variant="signal" className="shrink-0">
              <Link2 className="h-2.5 w-2.5" />
              Shared
            </Badge>
          )}
          {item.kind === "folder" && handlers.onDownloadFolder && (
            <HintTooltip content="Download folder as ZIP">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handlers.onDownloadFolder?.(item.key);
                }}
                aria-label={`Download ${item.name} as ZIP`}
                className="rounded p-1 text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Download strokeWidth={1.5} className="h-3.5 w-3.5" />
              </button>
            </HintTooltip>
          )}
          {item.kind === "folder" && handlers.onShareFolder && (
            <HintTooltip content={shared ? "Manage share & passcode" : "Share folder"}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handlers.onShareFolder?.(item.key);
                }}
                aria-label={shared ? "Manage share" : "Share folder"}
                className="rounded p-1 text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Link2 strokeWidth={1.5} className="h-3.5 w-3.5" />
              </button>
            </HintTooltip>
          )}
          {item.kind === "file" && (
            <HintTooltip content="Download">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handlers.onDownloadFile(item.key);
                }}
                aria-label="Download"
                className="rounded p-1 text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Download strokeWidth={1.5} className="h-3.5 w-3.5" />
              </button>
            </HintTooltip>
          )}
        </div>
      </div>

      {thumbnail && (
        <div className="mt-2 min-h-0 flex-1 overflow-hidden rounded-md">{thumbnail}</div>
      )}

      <div className="mt-2 flex min-w-0 shrink-0 items-baseline gap-1.5">
        <OverflowTooltip
          content={<BreakableText text={displayName} />}
          className="max-w-sm font-mono"
        >
          <button
            type="button"
            data-row-open
            onClick={(e) => {
              e.stopPropagation();
              onOpenClick(e);
            }}
            className="min-w-0 truncate rounded-sm text-left font-mono text-xs font-medium text-foreground transition-colors outline-none hover:text-primary"
          >
            {displayName}
          </button>
        </OverflowTooltip>
        {item.kind === "folder" && item.itemCount !== null && (
          <span className="shrink-0 font-mono text-[10px] font-normal text-muted-foreground">
            {item.itemCount} {item.itemCount === 1 ? "item" : "items"}
          </span>
        )}
      </div>

      <div className="mt-2 flex shrink-0 items-center justify-between gap-2 border-t border-border/60 pt-2 font-mono text-[10.5px] text-muted-foreground tabular-nums">
        <span className="truncate">{item.size !== null ? formatBytes(item.size) : "—"}</span>
        <span className="shrink-0">{item.modifiedLabel ?? formatShortDate(item.lastModified)}</span>
      </div>
    </div>
  );
}
