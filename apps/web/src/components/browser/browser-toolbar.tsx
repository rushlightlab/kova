import { Download, FolderPlus, Link2, RefreshCw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { HintTooltip } from "@/components/ui/tooltip";
import { FILE_CATEGORIES, type FileCategoryFilter } from "@/lib/browser-rows";
import { cn } from "@/lib/utils";

export interface BrowserToolbarProps {
  filterInputRef: React.RefObject<HTMLInputElement | null>;
  filterText: string;
  onFilterTextChange: (value: string) => void;
  typeFilter: FileCategoryFilter;
  onTypeFilterChange: (value: FileCategoryFilter) => void;
  selectedCount: number;
  allSelected: boolean;
  onSelectAll: (checked: boolean) => void;
  onDownloadZip: () => void;
  onDeleteSelected: () => void;
  indexedCount: number;
  reindexing: boolean;
  onReindex: () => void;
  onNewFolder: () => void;
  folderShared: boolean;
  onShareFolder: () => void;
  refreshing: boolean;
  onRefresh: () => void;
}

export function BrowserToolbar({
  filterInputRef,
  filterText,
  onFilterTextChange,
  typeFilter,
  onTypeFilterChange,
  selectedCount,
  allSelected,
  onSelectAll,
  onDownloadZip,
  onDeleteSelected,
  indexedCount,
  reindexing,
  onReindex,
  onNewFolder,
  folderShared,
  onShareFolder,
  refreshing,
  onRefresh,
}: BrowserToolbarProps) {
  return (
    <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3 sm:px-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Checkbox
          aria-label="Select all items"
          checked={allSelected}
          onCheckedChange={(checked) => onSelectAll(Boolean(checked))}
        />
        {selectedCount > 0 ? (
          <div className="flex items-center gap-1.5">
            <Badge variant="signal" className="h-7 px-2">
              {selectedCount} selected
            </Badge>
            <Button variant="outline" size="xs" className="h-7 px-2.5" onClick={onDownloadZip}>
              <Download strokeWidth={1.5} className="h-3 w-3" />
              <span>ZIP</span>
            </Button>
            <Button
              variant="destructive"
              size="xs"
              className="h-7 px-2.5"
              onClick={onDeleteSelected}
            >
              <Trash2 strokeWidth={1.5} className="h-3 w-3" />
              <span>Delete</span>
            </Button>
          </div>
        ) : (
          <Input
            ref={filterInputRef}
            mono
            value={filterText}
            onChange={(e) => onFilterTextChange(e.target.value)}
            placeholder="Filter files & folders (/)"
            aria-label="Filter files and folders"
            className="h-7 min-w-0 flex-1 text-[11px] sm:w-44 sm:flex-none"
          />
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <HintTooltip content="Index this bucket for instant ⌘ + K search" wrapDisabled={reindexing}>
          <button
            type="button"
            disabled={reindexing}
            onClick={onReindex}
            className="hidden h-7 items-center gap-1.5 rounded-md border border-input bg-background px-2 font-mono text-[10px] text-muted-foreground transition-colors hover:border-primary hover:text-foreground xl:flex"
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                indexedCount > 0 ? "bg-emerald-500" : "bg-muted-foreground/40",
              )}
            />
            <span>
              {reindexing
                ? "Indexing..."
                : indexedCount > 0
                  ? `${indexedCount} indexed`
                  : "Index search"}
            </span>
            <RefreshCw
              strokeWidth={1.5}
              className={cn("h-2.5 w-2.5", reindexing && "animate-spin")}
            />
          </button>
        </HintTooltip>
        <div className="hidden h-7 items-center gap-0.5 rounded-md border border-input bg-background p-0.5 md:flex">
          {FILE_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => onTypeFilterChange(cat)}
              className={cn(
                "flex h-full items-center rounded px-2 font-mono text-[10px] capitalize transition-colors",
                typeFilter === cat
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {cat}
            </button>
          ))}
        </div>
        <Button variant="outline" size="xs" className="h-7 px-2.5" onClick={onNewFolder}>
          <FolderPlus strokeWidth={1.5} className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Folder</span>
        </Button>
        <Button
          variant={folderShared ? "signal" : "outline"}
          size="xs"
          className="h-7 px-2.5"
          onClick={onShareFolder}
        >
          <Link2 strokeWidth={1.5} className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{folderShared ? "Shared" : "Share"}</span>
        </Button>
        <HintTooltip content={refreshing ? "Refreshing..." : "Refresh"} wrapDisabled={refreshing}>
          <Button
            variant="ghost"
            size="icon-xs"
            className="h-7 w-7"
            aria-label="Refresh"
            disabled={refreshing}
            onClick={onRefresh}
          >
            <RefreshCw
              strokeWidth={1.5}
              className={cn("h-3.5 w-3.5", refreshing && "animate-spin")}
            />
          </Button>
        </HintTooltip>
      </div>
    </div>
  );
}
