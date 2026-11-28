import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FolderSummary } from "@/lib/browser-rows";
import { formatBytes } from "@/lib/uploader";

const countFormatter = new Intl.NumberFormat();

function plural(count: number, word: string): string {
  return `${countFormatter.format(count)} ${word}${count === 1 ? "" : "s"}`;
}

/** Object count, total size and paging progress for the open folder. */
export function FolderSummaryBar({
  summary,
  children,
}: {
  summary: FolderSummary;
  /** Extra controls on the right (type filters). */
  children?: ReactNode;
}) {
  const { totalObjects, totalBytes, hasMore } = summary;

  const headline =
    totalObjects !== null
      ? `${plural(totalObjects, "object")} · ${formatBytes(totalBytes ?? 0)}`
      : `${plural(summary.folderCount, "folder")} · ${plural(summary.fileCount, "file")} · ${formatBytes(summary.loadedBytes)}`;

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 border-b border-border px-3.5 py-1.5 font-mono text-[11px] text-muted-foreground"
      aria-label="Folder summary"
    >
      <span className="text-foreground">{headline}</span>
      {hasMore && (
        <span>
          {totalObjects !== null
            ? `Loaded ${countFormatter.format(Math.min(summary.loadedObjects, totalObjects))} of ${countFormatter.format(totalObjects)}`
            : "More items to load"}
        </span>
      )}
      {children && <div className="ml-auto flex min-w-0 items-center">{children}</div>}
    </div>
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
