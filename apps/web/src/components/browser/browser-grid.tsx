import { useEffect, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Download, Folder, Link2 } from "lucide-react";
import { FileTypeIcon } from "@/components/browser/file-icon";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { HintTooltip } from "@/components/ui/tooltip";
import { formatBytes, formatShortDate } from "@/lib/uploader";
import { cn } from "@/lib/utils";

export interface BrowserItemRow {
  kind: "folder" | "file";
  key: string;
  name: string;
  size: number | null;
  itemCount: number | null;
  lastModified: string | null;
  modifiedMs?: number;
  modifiedLabel?: string;
}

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

export interface VirtualizedBrowserGridProps {
  rows: BrowserItemRow[];
  scrollElement: HTMLDivElement | null;
  selectedKeys: Set<string>;
  sharedKeys: Set<string>;
  inspectedKey: string | null;
  onToggleSelect: (key: string, checked: boolean) => void;
  onOpenItem: (item: BrowserItemRow) => void;
  onDownloadFile: (key: string) => void;
  onShareFolder?: (key: string) => void;
  /** Called while the last rendered card row is close to the end of the loaded rows. */
  onNearEnd?: () => void;
  initialRect?: { width: number; height: number };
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
  onToggleSelect,
  onOpenItem,
  onDownloadFile,
  onShareFolder,
  onNearEnd,
  initialRect,
}: VirtualizedBrowserGridProps) {
  const [containerWidth, setContainerWidth] = useState<number>(
    () => scrollElement?.clientWidth || initialRect?.width || 0,
  );

  useEffect(() => {
    if (!scrollElement) return;

    const updateWidth = () => {
      const next = scrollElement.clientWidth;

      if (next > 0) {
        setContainerWidth(next);
      }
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

  const gridVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollElement,
    estimateSize: () => GRID_CARD_HEIGHT,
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
            {rowItems.map((item) => {
              const checked = selectedKeys.has(item.key);
              const isShared = sharedKeys.has(item.key);
              const isInspected = item.kind === "file" && inspectedKey === item.key;

              return (
                <div
                  key={item.key}
                  onClick={() => onOpenItem(item)}
                  className={cn(
                    "flex h-full cursor-pointer flex-col justify-between rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/50 hover:bg-muted/40",
                    checked && "border-primary/60 bg-primary/5",
                    !checked && isInspected && "border-primary/50 bg-muted/40",
                  )}
                >
                  <div className="flex h-7 items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div onClick={(e) => e.stopPropagation()} className="flex items-center">
                        <Checkbox
                          aria-label={`Select ${item.name}`}
                          checked={checked}
                          onCheckedChange={(v) => onToggleSelect(item.key, Boolean(v))}
                        />
                      </div>
                      {item.kind === "folder" ? (
                        <Folder strokeWidth={1.5} className="h-5 w-5 shrink-0 text-primary" />
                      ) : (
                        <FileTypeIcon filename={item.name} size="md" />
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {isShared && (
                        <Badge variant="signal" className="shrink-0">
                          <Link2 className="h-2.5 w-2.5" />
                          Shared
                        </Badge>
                      )}
                      {item.kind === "folder" && onShareFolder && (
                        <HintTooltip
                          content={isShared ? "Manage share & passcode" : "Share folder"}
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onShareFolder(item.key);
                            }}
                            aria-label={isShared ? "Manage share" : "Share folder"}
                            className="rounded p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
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
                              onDownloadFile(item.key);
                            }}
                            aria-label="Download"
                            className="rounded p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                          >
                            <Download strokeWidth={1.5} className="h-3.5 w-3.5" />
                          </button>
                        </HintTooltip>
                      )}
                    </div>
                  </div>

                  <div className="mt-2 flex min-w-0 items-baseline gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenItem(item);
                      }}
                      className="min-w-0 truncate text-left font-mono text-xs font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none"
                    >
                      {item.kind === "folder" ? `${item.name}/` : item.name}
                    </button>
                    {item.kind === "folder" && item.itemCount !== null && (
                      <span className="shrink-0 font-mono text-[10px] font-normal text-muted-foreground">
                        {item.itemCount} {item.itemCount === 1 ? "item" : "items"}
                      </span>
                    )}
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/60 pt-2 font-mono text-[10.5px] text-muted-foreground tabular-nums">
                    <span className="truncate">
                      {item.size !== null ? formatBytes(item.size) : "—"}
                    </span>
                    <span className="shrink-0">
                      {item.modifiedLabel ?? formatShortDate(item.lastModified)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
