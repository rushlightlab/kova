import { useRef } from "react";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  FileUp,
  FolderUp,
  LayoutGrid,
  List,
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
}: {
  bucket: string | null;
  prefix: string;
  isPinned: boolean;
  onNavigate: (prefix: string) => void;
  onTogglePin: () => void;
  /** Rows dropped on a segment are moved into that folder. */
  onMoveDrop?: MoveDropHandler;
}) {
  const segments = prefix.split("/").filter(Boolean);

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
      <Button variant="outline" size="toolbar" type="button" onClick={onOpenSearch}>
        <Search strokeWidth={1.5} className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Search</span>
        <ShortcutKbd keys={["⌘", "K"]} className="hidden sm:inline-flex" />
      </Button>

      <ToggleGroup
        type="single"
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
        <HintTooltip content={uploadDisabledReason} wrapDisabled={uploadDisabled}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="signal"
              size="sm"
              type="button"
              aria-label="Upload"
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
