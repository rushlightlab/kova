import {
  Archive,
  ChevronDown,
  Copy,
  Download,
  FolderDown,
  FolderPlus,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  MoreHorizontal,
  PencilLine,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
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
  /** Download the selected files and folders (plus any folders recursively). */
  onDownloadSelection: () => void;
  /** True while the server is expanding a selection and issuing the ZIP link. */
  downloadingZip?: boolean;
  /** Current folder's name, or null at the bucket root. */
  currentFolderName: string | null;
  onDownloadFolder: () => void;
  onDownloadBucket: () => void;
  onDeleteSelected: () => void;
  /** Rename/move the selection; disabled with this reason when not available. */
  onRename?: () => void;
  renameDisabledReason?: string | null;
  /** Copy the selection to another bucket or connection. */
  onCopyTo?: () => void;
  /** Bucket index status; on desktop it lives in the header, on phones in the overflow menu. */
  indexedCount: number;
  reindexing: boolean;
  onReindex: () => void;
  /** Folder totals shown inline when the pane is wide (otherwise in the summary row below). */
  summary?: ReactNode;
  /** Type filters shown inline when the pane is wide (otherwise in the summary row below). */
  filters?: ReactNode;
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
  onDownloadSelection,
  downloadingZip = false,
  currentFolderName,
  onDownloadFolder,
  onDownloadBucket,
  onDeleteSelected,
  onRename,
  renameDisabledReason = null,
  onCopyTo,
  indexedCount,
  reindexing,
  onReindex,
  summary,
  filters,
  onNewFolder,
  folderShared,
  onShareFolder,
  refreshing,
  onRefresh,
  mobile = false,
  viewMode = "list",
  onViewModeChange,
}: BrowserToolbarProps) {
  // One Download control for every scope: the selection (when any), the
  // current folder, and the whole bucket. With nothing selected at the bucket
  // root there is only one scope, so the button downloads directly.
  const downloadEntries: Array<{
    key: string;
    label: string;
    icon: ReactNode;
    onSelect: () => void;
  }> = [];

  if (selectedCount > 0) {
    downloadEntries.push({
      key: "selection",
      label: "Download selected as ZIP",
      icon: <Download strokeWidth={1.5} className="h-3.5 w-3.5" />,
      onSelect: onDownloadSelection,
    });
  }

  downloadEntries.push({
    key: "current",
    label: currentFolderName ? "Download this folder as ZIP" : "Download bucket as ZIP",
    icon: <FolderDown strokeWidth={1.5} className="h-3.5 w-3.5" />,
    onSelect: currentFolderName ? onDownloadFolder : onDownloadBucket,
  });

  if (currentFolderName) {
    downloadEntries.push({
      key: "bucket",
      label: "Download whole bucket as ZIP",
      icon: <Archive strokeWidth={1.5} className="h-3.5 w-3.5" />,
      onSelect: onDownloadBucket,
    });
  }

  const downloadButtonContent = (
    <>
      {downloadingZip ? (
        <Loader2 strokeWidth={1.5} className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <Download strokeWidth={1.5} className="h-3.5 w-3.5" />
      )}
      <span className="hidden sm:inline">Download</span>
    </>
  );

  const downloadMenuItems = downloadEntries.map((entry) => (
    <DropdownMenuItem key={entry.key} disabled={downloadingZip} onSelect={entry.onSelect}>
      {entry.icon}
      <span>{entry.label}</span>
    </DropdownMenuItem>
  ));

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
          <>
            <Input
              ref={filterInputRef}
              mono
              value={filterText}
              onChange={(e) => onFilterTextChange(e.target.value)}
              placeholder="Filter files & folders (/)"
              aria-label="Filter files and folders"
              className="h-7 min-w-0 flex-1 text-[11px] sm:w-56 sm:flex-none"
            />
            {summary && !mobile && (
              <div className="hidden min-w-0 items-center gap-3 truncate font-mono text-[11px] text-muted-foreground @5xl:flex">
                {summary}
              </div>
            )}
          </>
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
            {downloadMenuItems}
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
          {filters && <div className="hidden min-w-0 @5xl:flex">{filters}</div>}
          {downloadEntries.length === 1 ? (
            <HintTooltip content={downloadEntries[0]!.label} wrapDisabled={downloadingZip}>
              <Button
                variant="outline"
                size="xs"
                className="h-7 px-2.5"
                aria-label={downloadEntries[0]!.label}
                aria-busy={downloadingZip || undefined}
                disabled={downloadingZip}
                onClick={downloadEntries[0]!.onSelect}
              >
                {downloadButtonContent}
              </Button>
            </HintTooltip>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="xs"
                  className="h-7 px-2.5"
                  aria-label="Download"
                  aria-busy={downloadingZip || undefined}
                  disabled={downloadingZip}
                >
                  {downloadButtonContent}
                  <ChevronDown strokeWidth={1.5} className="h-3 w-3 opacity-80" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                {downloadMenuItems}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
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
