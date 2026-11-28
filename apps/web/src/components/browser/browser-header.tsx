import { useRef, type ReactNode } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Eye,
  FileUp,
  FolderUp,
  LayoutGrid,
  List,
  RefreshCw,
  Search,
  Star,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ShortcutKbd } from "@/components/ui/kbd";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { HintTooltip } from "@/components/ui/tooltip";
import { useMoveDropTarget, type MoveDropHandler } from "@/hooks/use-move-drop-target";
import type { UploadSource } from "@/hooks/use-uploads";
import { cn } from "@/lib/utils";

export type BrowserViewMode = "list" | "grid";

/** One breadcrumb segment; also a drop target for moving dragged rows into that folder. */
function BreadcrumbSegment({
  label,
  target,
  current,
  root,
  onNavigate,
  onMoveDrop,
}: {
  label: string;
  target: string;
  current: boolean;
  root: boolean;
  onNavigate: (prefix: string) => void;
  onMoveDrop?: MoveDropHandler;
}) {
  // Dropping onto the folder you're already in would be a no-op.
  const { over, dropProps } = useMoveDropTarget(target, current ? undefined : onMoveDrop);

  return (
    <button
      type="button"
      onClick={() => onNavigate(target)}
      aria-current={current ? "page" : undefined}
      {...dropProps}
      className={cn(
        "truncate rounded px-1 py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring",
        root
          ? "font-medium text-foreground hover:text-primary"
          : "text-muted-foreground hover:text-foreground",
        current && !root && "text-foreground",
        over && "bg-accent text-primary outline-1 outline-primary outline-dashed",
      )}
    >
      {label}
    </button>
  );
}

export function BrowserBreadcrumbs({
  bucket,
  prefix,
  isPinned,
  onNavigate,
  onTogglePin,
  onMoveDrop,
  collapsed = false,
  caption,
}: {
  bucket: string | null;
  prefix: string;
  isPinned: boolean;
  onNavigate: (prefix: string) => void;
  onTogglePin: () => void;
  /** Rows dropped on a segment are moved into that folder. */
  onMoveDrop?: MoveDropHandler;
  /** Phone layout: `←  …/current` instead of the full path. */
  collapsed?: boolean;
  /** Small second line under the path (phone layout: folder totals and index status). */
  caption?: ReactNode;
}) {
  const path = (
    <BreadcrumbPath
      bucket={bucket}
      prefix={prefix}
      isPinned={isPinned}
      onNavigate={onNavigate}
      onTogglePin={onTogglePin}
      onMoveDrop={onMoveDrop}
      collapsed={collapsed}
    />
  );

  if (!caption) return path;

  return (
    <div className="flex min-w-0 flex-col justify-center">
      {path}
      <div className="flex min-w-0 items-center gap-1.5 truncate pl-1 font-mono text-[10px] leading-tight text-muted-foreground">
        {caption}
      </div>
    </div>
  );
}

function BreadcrumbPath({
  bucket,
  prefix,
  isPinned,
  onNavigate,
  onTogglePin,
  onMoveDrop,
  collapsed,
}: {
  bucket: string | null;
  prefix: string;
  isPinned: boolean;
  onNavigate: (prefix: string) => void;
  onTogglePin: () => void;
  onMoveDrop?: MoveDropHandler;
  collapsed: boolean;
}) {
  const segments = prefix.split("/").filter(Boolean);

  if (collapsed && bucket && segments.length > 0) {
    const parent = segments.length > 1 ? `${segments.slice(0, -1).join("/")}/` : "";

    return (
      <nav aria-label="Folder path" className="flex min-w-0 items-center gap-1 font-mono text-xs">
        <Button
          variant="ghost"
          size="icon-sm"
          className="h-7 w-7 shrink-0"
          aria-label={`Back to ${parent ? (segments.at(-2) ?? bucket) : bucket}`}
          onClick={() => onNavigate(parent)}
        >
          <ArrowLeft strokeWidth={1.5} className="h-3.5 w-3.5" />
        </Button>
        <span className="shrink-0 text-muted-foreground" aria-hidden>
          …/
        </span>
        <span className="min-w-0 truncate font-medium text-foreground" aria-current="page">
          {segments.at(-1)}
        </span>
      </nav>
    );
  }

  return (
    <nav aria-label="Folder path" className="flex min-w-0 items-center gap-0.5 font-mono text-xs">
      {bucket ? (
        <>
          <BreadcrumbSegment
            label={bucket}
            target=""
            root
            current={prefix === ""}
            onNavigate={onNavigate}
            onMoveDrop={onMoveDrop}
          />
          {segments.map((seg, idx) => {
            const target = `${segments.slice(0, idx + 1).join("/")}/`;

            return (
              <span key={target} className="flex min-w-0 items-center gap-0.5">
                <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                <BreadcrumbSegment
                  label={seg}
                  target={target}
                  root={false}
                  current={target === prefix}
                  onNavigate={onNavigate}
                  onMoveDrop={onMoveDrop}
                />
              </span>
            );
          })}
          <HintTooltip content={isPinned ? "Unpin folder" : "Pin folder"}>
            <button
              type="button"
              onClick={onTogglePin}
              aria-label={isPinned ? "Unpin folder" : "Pin folder"}
              className="ml-1 rounded p-1 text-muted-foreground transition-transform outline-none active:scale-125 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Star
                strokeWidth={1.5}
                className={cn("h-3.5 w-3.5", isPinned && "fill-primary text-primary")}
              />
            </button>
          </HintTooltip>
        </>
      ) : (
        <span className="text-muted-foreground">Workspace</span>
      )}
    </nav>
  );
}

export interface BrowserHeaderActionsProps {
  viewMode: BrowserViewMode;
  onViewModeChange: (mode: BrowserViewMode) => void;
  onOpenSearch: () => void;
  inspectorOpen: boolean;
  /** First file in the folder, opened when the inspector toggle is pressed. */
  firstFileKey: string | null;
  onToggleInspector: () => void;
  uploadDisabled: boolean;
  /** Why upload is unavailable (shown as a tooltip), or null. */
  uploadDisabledReason: string | null;
  onUpload: (files: UploadSource) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  /** Phone layout: icon-only search; view toggle, inspector and upload move elsewhere. */
  compact?: boolean;
  /** Bucket search index status; the button re-indexes the whole bucket. Hidden on phones. */
  index?: IndexStatusButtonProps;
}

export interface IndexStatusButtonProps {
  indexedCount: number;
  reindexing: boolean;
  onReindex: () => void;
}

/** Search index status for the current bucket (indexing is per bucket, not per folder). */
export function IndexStatusButton({ indexedCount, reindexing, onReindex }: IndexStatusButtonProps) {
  const label = reindexing
    ? "Indexing..."
    : indexedCount > 0
      ? `${indexedCount.toLocaleString()} indexed`
      : "Index search";

  return (
    <HintTooltip
      content={
        indexedCount > 0
          ? `${label} in this bucket. Click to re-index for ⌘ + K search.`
          : "Index this bucket for instant ⌘ + K search"
      }
      wrapDisabled={reindexing}
    >
      <button
        type="button"
        disabled={reindexing}
        onClick={onReindex}
        aria-label={indexedCount > 0 ? `${label}. Re-index bucket` : "Index bucket for search"}
        className="hidden h-8 items-center gap-1.5 rounded-md border border-input bg-background px-2.5 font-mono text-[10.5px] text-muted-foreground transition-colors hover:border-primary hover:text-foreground disabled:opacity-70 md:flex"
      >
        <span
          aria-hidden
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            indexedCount > 0 ? "bg-emerald-500" : "bg-muted-foreground/40",
          )}
        />
        <span className="hidden whitespace-nowrap lg:inline">{label}</span>
        <RefreshCw
          aria-hidden
          strokeWidth={1.5}
          className={cn("h-3 w-3", reindexing && "animate-spin")}
        />
      </button>
    </HintTooltip>
  );
}

export function BrowserHeaderActions({
  viewMode,
  onViewModeChange,
  onOpenSearch,
  inspectorOpen,
  firstFileKey,
  onToggleInspector,
  uploadDisabled,
  uploadDisabledReason,
  onUpload,
  fileInputRef,
  compact = false,
  index,
}: BrowserHeaderActionsProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const canInspect = Boolean(inspectorOpen || firstFileKey);

  const inspectLabel = inspectorOpen
    ? "Close inspector"
    : firstFileKey
      ? "Open file inspector & preview"
      : "No files in this folder to preview";

  const onPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) {
      onUpload(e.target.files);
      e.target.value = "";
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {index && !compact && <IndexStatusButton {...index} />}

      <Button
        variant="outline"
        size="toolbar"
        type="button"
        aria-label="Search"
        onClick={onOpenSearch}
      >
        <Search strokeWidth={1.5} className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Search</span>
        <ShortcutKbd keys={["⌘", "K"]} className="hidden sm:inline-flex" />
      </Button>

      <ToggleGroup
        type="single"
        hidden={compact}
        value={viewMode}
        onValueChange={(v) => {
          if (v === "list" || v === "grid") onViewModeChange(v);
        }}
        className="h-8 rounded-md border border-input bg-background p-0.5"
      >
        <ToggleGroupItem
          value="list"
          aria-label="List view"
          className="h-7 w-7 p-0 data-[state=on]:bg-foreground data-[state=on]:text-background"
        >
          <List strokeWidth={1.5} className="h-3.5 w-3.5" />
        </ToggleGroupItem>
        <ToggleGroupItem
          value="grid"
          aria-label="Grid view"
          className="h-7 w-7 p-0 data-[state=on]:bg-foreground data-[state=on]:text-background"
        >
          <LayoutGrid strokeWidth={1.5} className="h-3.5 w-3.5" />
        </ToggleGroupItem>
      </ToggleGroup>

      <HintTooltip content={inspectLabel} wrapDisabled={!canInspect}>
        <Button
          hidden={compact}
          variant={inspectorOpen ? "ink" : "outline"}
          size="icon-sm"
          type="button"
          disabled={!canInspect}
          aria-label={inspectLabel}
          onClick={onToggleInspector}
        >
          <Eye strokeWidth={1.5} className="h-3.5 w-3.5" />
        </Button>
      </HintTooltip>

      <DropdownMenu>
        <HintTooltip content={compact ? null : uploadDisabledReason} wrapDisabled={uploadDisabled}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="signal"
              size="sm"
              type="button"
              aria-label="Upload"
              hidden={compact}
              disabled={uploadDisabled}
            >
              <Upload strokeWidth={1.5} className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Upload</span>
              <ChevronDown strokeWidth={1.5} className="h-3 w-3 opacity-80" />
            </Button>
          </DropdownMenuTrigger>
        </HintTooltip>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>
            <FileUp className="h-3.5 w-3.5" />
            <span>Upload files</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => folderInputRef.current?.click()}>
            <FolderUp className="h-3.5 w-3.5" />
            <span>Upload folder</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        aria-label="Upload files"
        onChange={onPicked}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        // SAFETY: webkitdirectory and directory are standard browser folder-picker attributes omitted from React's InputHTMLAttributes.
        {...({
          webkitdirectory: "",
          directory: "",
        } as React.InputHTMLAttributes<HTMLInputElement>)}
        className="hidden"
        aria-label="Upload folder"
        onChange={onPicked}
      />
    </div>
  );
}
