import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { FILE_CATEGORIES, type FileCategoryFilter, type FolderSummary } from "@/lib/browser-rows";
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
