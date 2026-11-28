import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, Loader2 } from "lucide-react";
import type { SortState } from "@/components/browser/browser-list";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  FILE_CATEGORIES,
  type FileCategoryFilter,
  type FolderSummary,
  type SortColumn,
} from "@/lib/browser-rows";
import { formatBytes } from "@/lib/uploader";
import { cn } from "@/lib/utils";

const countFormatter = new Intl.NumberFormat();

function plural(count: number, word: string): string {
  return `${countFormatter.format(count)} ${word}${count === 1 ? "" : "s"}`;
}

/** Folder totals ("1 folder · 2 files · 29 KB") plus paging progress, as inline text. */
export function FolderSummaryText({ summary }: { summary: FolderSummary }) {
  const { totalObjects, totalBytes, hasMore } = summary;

  const headline =
    totalObjects !== null
      ? `${plural(totalObjects, "object")} · ${formatBytes(totalBytes ?? 0)}`
      : `${plural(summary.folderCount, "folder")} · ${plural(summary.fileCount, "file")} · ${formatBytes(summary.loadedBytes)}`;

  return (
    <>
      <span className="whitespace-nowrap text-foreground">{headline}</span>
      {hasMore && (
        <span className="truncate">
          {totalObjects !== null
            ? `Loaded ${countFormatter.format(Math.min(summary.loadedObjects, totalObjects))} of ${countFormatter.format(totalObjects)}`
            : "More items to load"}
        </span>
      )}
    </>
  );
}

/**
 * Totals and type filters as their own row. Used on narrower panes; wide panes show the
 * same content inline in the toolbar instead (see `className`).
 */
export function FolderSummaryBar({
  summary,
  children,
  className,
}: {
  summary: FolderSummary;
  /** Extra controls on the right (type filters). */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 border-b border-border px-3.5 py-1.5 font-mono text-[11px] text-muted-foreground",
        className,
      )}
      aria-label="Folder summary"
    >
      <FolderSummaryText summary={summary} />
      {children && (
        <div className="flex min-w-0 basis-full items-center sm:ml-auto sm:basis-auto">
          {children}
        </div>
      )}
    </div>
  );
}

/** Type filters with loaded counts; scrolls horizontally on narrow screens. */
export function TypeFilterGroup({
  value,
  counts,
  onChange,
}: {
  value: FileCategoryFilter;
  counts: Record<FileCategoryFilter, number>;
  onChange: (value: FileCategoryFilter) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      onValueChange={(next) => {
        const match = FILE_CATEGORIES.find((c) => c === next);

        if (match) onChange(match);
      }}
      aria-label="Filter by file type"
      className="flex max-w-full gap-0.5 overflow-x-auto rounded-md border border-input bg-background p-0.5 [scrollbar-width:none]"
    >
      {FILE_CATEGORIES.map((category) => (
        <ToggleGroupItem
          key={category}
          value={category}
          className="h-6 shrink-0 gap-1 rounded px-2 font-mono text-[10px] capitalize text-muted-foreground data-[state=on]:bg-foreground data-[state=on]:text-background"
        >
          <span>{category}</span>
          <span className="tabular-nums opacity-70">{countFormatter.format(counts[category])}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Footer under the list: loads the next page automatically, with a button as a fallback. */
export function LoadMoreFooter({
  summary,
  loading,
  onLoadMore,
}: {
  summary: FolderSummary;
  loading: boolean;
  onLoadMore: () => void;
}) {
  if (!summary.hasMore) return null;

  const remaining =
    summary.totalObjects !== null
      ? Math.max(0, summary.totalObjects - summary.loadedObjects)
      : null;

  return (
    <div className="flex flex-wrap items-center justify-center gap-2.5 p-3 text-center font-mono text-[11px] text-muted-foreground">
      {loading ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Loading more…</span>
        </>
      ) : (
        <>
          <span>
            {remaining
              ? `Scroll to load the next ${countFormatter.format(remaining)}`
              : "Scroll to load more"}
          </span>
          <span aria-hidden>·</span>
          <Button variant="outline" size="xs" onClick={onLoadMore}>
            Load more
          </Button>
        </>
      )}
    </div>
  );
}

/** Short totals for the phone caption: skips zero counts ("1 folder · 4.0 MB"). */
export function compactFolderSummary(summary: FolderSummary): string {
  if (summary.totalObjects !== null) {
    return `${plural(summary.totalObjects, "object")} · ${formatBytes(summary.totalBytes ?? 0)}`;
  }

  const parts: string[] = [];

  if (summary.folderCount > 0) parts.push(plural(summary.folderCount, "folder"));

  if (summary.fileCount > 0) parts.push(plural(summary.fileCount, "file"));

  if (parts.length === 0) return "Empty folder";

  parts.push(formatBytes(summary.loadedBytes));

  return parts.join(" · ");
}

const MOBILE_SORT_COLUMNS: ReadonlyArray<{ column: SortColumn; label: string }> = [
  { column: "name", label: "Name" },
  { column: "size", label: "Size" },
  { column: "modified", label: "Modified" },
];

/**
 * Phone layout: one scrolling chip row with the type filters that have files here (plus
 * the active one), and a sort chip on the right. Replaces the summary row and column header.
 */
export function MobileFilterChips({
  value,
  counts,
  onChange,
  sort,
}: {
  value: FileCategoryFilter;
  counts: Record<FileCategoryFilter, number>;
  onChange: (value: FileCategoryFilter) => void;
  sort: SortState;
}) {
  const visible = FILE_CATEGORIES.filter(
    (category) => category === "all" || category === value || counts[category] > 0,
  );

  const activeLabel = MOBILE_SORT_COLUMNS.find((c) => c.column === sort.sortBy)?.label ?? "Name";

  const DirIcon = sort.sortDir === "asc" ? ArrowUp : ArrowDown;

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
      <ToggleGroup
        type="single"
        value={value}
        onValueChange={(next) => {
          const match = FILE_CATEGORIES.find((c) => c === next);

          if (match) onChange(match);
        }}
        aria-label="Filter by file type"
        className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none]"
      >
        {visible.map((category) => (
          <ToggleGroupItem
            key={category}
            value={category}
            className="h-7 shrink-0 gap-1 rounded-full border border-input px-2.5 font-mono text-[11px] capitalize text-muted-foreground data-[state=on]:border-foreground data-[state=on]:bg-foreground data-[state=on]:text-background"
          >
            <span>{category}</span>
            <span className="tabular-nums opacity-70">
              {countFormatter.format(counts[category])}
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="h-7 shrink-0 gap-1 px-2 font-mono text-[11px] text-muted-foreground"
            aria-label={`Sort by ${activeLabel}, ${sort.sortDir === "asc" ? "ascending" : "descending"}`}
          >
            <span>{activeLabel}</span>
            <DirIcon className="h-3 w-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          {MOBILE_SORT_COLUMNS.map(({ column, label }) => {
            const active = sort.sortBy === column;

            return (
              <DropdownMenuItem key={column} onSelect={() => sort.onToggleSort(column)}>
                <Check className={cn("h-3.5 w-3.5", active ? "opacity-100" : "opacity-0")} />
                <span className="flex-1">{label}</span>
                {active && (
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {sort.sortDir === "asc" ? "↑ tap to flip" : "↓ tap to flip"}
                  </span>
                )}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
