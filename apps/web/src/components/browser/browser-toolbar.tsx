import {
  Copy,
  Download,
  FolderPlus,
  LayoutGrid,
  Link2,
  List,
  MoreHorizontal,
  PencilLine,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { HintTooltip } from "@/components/ui/tooltip";
import type { BrowserPermissions } from "@/hooks/use-browser-permissions";
import { cn } from "@/lib/utils";

export interface BrowserToolbarProps {
  filterInputRef: React.RefObject<HTMLInputElement | null>;
  filterText: string;
  onFilterTextChange: (value: string) => void;
  /** Selected rows that are visible with the current filter (the ones bulk actions touch). */
  selectedCount: number;
  /** Selected rows the current filter hides; kept, but never acted on. */
  hiddenSelectedCount: number;
  allSelected: boolean;
  onSelectAll: (checked: boolean) => void;
  onClearSelection: () => void;
  permissions: BrowserPermissions;
  onDownloadZip: () => void;
  onDeleteSelected: () => void;
  /** Rename/move the selection; disabled with this reason when not available. */
  onRename?: () => void;
  renameDisabledReason?: string | null;
  /** Copy the selection to another bucket or connection. */
  onCopyTo?: () => void;
  indexedCount: number;
  reindexing: boolean;
  onReindex: () => void;
  onNewFolder: () => void;
  folderShared: boolean;
  onShareFolder: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  /** Phone layout: secondary actions move into an overflow menu. */
  mobile?: boolean;
  viewMode?: "list" | "grid";
  onViewModeChange?: (mode: "list" | "grid") => void;
}

export function BrowserToolbar({
  filterInputRef,
  filterText,
  onFilterTextChange,
  selectedCount,
  hiddenSelectedCount,
  allSelected,
  onSelectAll,
  onClearSelection,
  permissions,
  onDownloadZip,
  onDeleteSelected,
  onRename,
  renameDisabledReason = null,
  onCopyTo,
  indexedCount,
  reindexing,
  onReindex,
  onNewFolder,
  folderShared,
  onShareFolder,
  refreshing,
  onRefresh,
  mobile = false,
  viewMode = "list",
  onViewModeChange,
}: BrowserToolbarProps) {
  return (
    <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3 sm:px-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Checkbox
          aria-label="Select all items"
          checked={allSelected}
          onCheckedChange={(checked) => onSelectAll(Boolean(checked))}
        />
        {selectedCount + hiddenSelectedCount > 0 ? (
          <div className="flex min-w-0 items-center gap-1.5" aria-label="Selection actions">
            <Badge variant="signal" className="h-7 px-2">
              {selectedCount} selected
            </Badge>
            {hiddenSelectedCount > 0 && (
              <HintTooltip content="Hidden by the current filter, so bulk actions won't change them">
                <span className="hidden truncate font-mono text-[10.5px] text-muted-foreground sm:inline">
                  {hiddenSelectedCount} hidden by filter
                </span>
              </HintTooltip>
            )}
            <Button
              variant="outline"
              size="xs"
              className="h-7 px-2.5"
              disabled={selectedCount === 0}
              onClick={onDownloadZip}
            >
              <Download strokeWidth={1.5} className="h-3 w-3" />
              <span>ZIP</span>
            </Button>
            {onRename && (
              <HintTooltip
                content={renameDisabledReason ?? "Rename or move"}
                wrapDisabled={Boolean(renameDisabledReason)}
              >
                <Button
                  variant="outline"
                  size="xs"
                  className="h-7 px-2.5"
                  aria-label="Rename"
                  disabled={selectedCount === 0 || Boolean(renameDisabledReason)}
                  onClick={onRename}
                >
                  <PencilLine strokeWidth={1.5} className="h-3 w-3" />
                  <span className="hidden sm:inline">Rename</span>
                </Button>
              </HintTooltip>
            )}
            {onCopyTo && (
              <HintTooltip content="Copy to another bucket or connection">
                <Button
                  variant="outline"
                  size="xs"
                  className="h-7 px-2.5"
                  aria-label="Copy to"
                  disabled={selectedCount === 0}
                  onClick={onCopyTo}
                >
                  <Copy strokeWidth={1.5} className="h-3 w-3" />
                  <span className="hidden sm:inline">Copy to</span>
                </Button>
              </HintTooltip>
            )}
            <HintTooltip
              content={permissions.reason("delete")}
              wrapDisabled={!permissions.can("delete")}
            >
              <Button
                variant="destructive"
                size="xs"
                className="h-7 px-2.5"
                disabled={selectedCount === 0 || !permissions.can("delete")}
                onClick={onDeleteSelected}
              >
                <Trash2 strokeWidth={1.5} className="h-3 w-3" />
                <span>Delete</span>
              </Button>
            </HintTooltip>
            <HintTooltip content="Clear selection">
              <Button
                variant="ghost"
                size="icon-xs"
                className="h-7 w-7"
                aria-label="Clear selection"
                onClick={onClearSelection}
              >
                <X strokeWidth={1.5} className="h-3.5 w-3.5" />
              </Button>
            </HintTooltip>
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

      {mobile ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon-xs" className="h-7 w-7" aria-label="More actions">
              <MoreHorizontal strokeWidth={1.5} className="h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem disabled={!permissions.can("createFolder")} onSelect={onNewFolder}>
              <FolderPlus className="h-3.5 w-3.5" />
              <span>New folder</span>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!permissions.can("share")} onSelect={onShareFolder}>
              <Link2 className="h-3.5 w-3.5" />
              <span>{folderShared ? "Manage folder share" : "Share folder"}</span>
            </DropdownMenuItem>
            {onViewModeChange && (
              <DropdownMenuItem
                onSelect={() => onViewModeChange(viewMode === "list" ? "grid" : "list")}
              >
                {viewMode === "list" ? (
                  <LayoutGrid className="h-3.5 w-3.5" />
                ) : (
                  <List className="h-3.5 w-3.5" />
                )}
                <span>{viewMode === "list" ? "Grid view" : "List view"}</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={refreshing} onSelect={onRefresh}>
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Refresh</span>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={reindexing} onSelect={onReindex}>
              <Search className="h-3.5 w-3.5" />
              <span>
                {reindexing
                  ? "Indexing..."
                  : indexedCount > 0
                    ? `Re-index (${indexedCount} indexed)`
                    : "Index for search"}
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <div className="flex shrink-0 items-center gap-1.5">
          <HintTooltip
            content="Index this bucket for instant ⌘ + K search"
            wrapDisabled={reindexing}
          >
            <button
              type="button"
              disabled={reindexing}
              onClick={onReindex}
              className="hidden h-7 items-center gap-1.5 rounded-md border border-input bg-background px-2 font-mono text-[10px] text-muted-foreground transition-colors hover:border-primary hover:text-foreground md:flex"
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
          <HintTooltip
            content={permissions.reason("createFolder")}
            wrapDisabled={!permissions.can("createFolder")}
          >
            <Button
              variant="outline"
              size="xs"
              className="h-7 px-2.5"
              aria-label="New folder"
              disabled={!permissions.can("createFolder")}
              onClick={onNewFolder}
            >
              <FolderPlus strokeWidth={1.5} className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Folder</span>
            </Button>
          </HintTooltip>
          <HintTooltip
            content={permissions.reason("share")}
            wrapDisabled={!permissions.can("share")}
          >
            <Button
              variant={folderShared ? "signal" : "outline"}
              size="xs"
              className="h-7 px-2.5"
              aria-label={folderShared ? "Manage folder share" : "Share folder"}
              disabled={!permissions.can("share")}
              onClick={onShareFolder}
            >
              <Link2 strokeWidth={1.5} className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{folderShared ? "Shared" : "Share"}</span>
            </Button>
          </HintTooltip>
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
      )}
    </div>
  );
}
