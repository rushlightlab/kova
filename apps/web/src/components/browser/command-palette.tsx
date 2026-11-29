import { useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Clock, Folder, HardDrive, Moon, Settings, Star, Sun, Upload } from "lucide-react";
import { toast } from "sonner";
import { FileTypeIcon } from "@/components/browser/file-icon";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  searchApi,
  type AuthUserDto,
  type BookmarkDto,
  type ConnectionDto,
  type SearchHitDto,
} from "@/lib/api";
import { parentPrefixOf } from "@/lib/browser-rows";
import { readRecentFiles, type RecentFile } from "@/lib/recent-files";
import { useTheme } from "@/lib/theme";
import { formatBytes } from "@/lib/uploader";

export const SEARCH_DEBOUNCE_MS = 150;

type SearchScope = "bucket" | "all";

/** Splits `text` around case-insensitive matches of `query` for highlighting. */
export function splitMatches(text: string, query: string): Array<{ text: string; match: boolean }> {
  const q = query.trim().toLowerCase();

  if (!q) return [{ text, match: false }];

  const parts: Array<{ text: string; match: boolean }> = [];
  const lower = text.toLowerCase();
  let cursor = 0;

  while (cursor < text.length) {
    const at = lower.indexOf(q, cursor);

    if (at === -1) break;

    if (at > cursor) parts.push({ text: text.slice(cursor, at), match: false });

    parts.push({ text: text.slice(at, at + q.length), match: true });
    cursor = at + q.length;
  }

  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });

  return parts;
}

function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {splitMatches(text, query).map((part, i) =>
        part.match ? (
          <mark key={i} className="rounded-sm bg-primary/20 px-px text-foreground">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

/** Folders among the hits whose own path matches the query (e.g. `docs/invoices/` for "invoice"). */
export function matchingFolders(hits: readonly SearchHitDto[], query: string): SearchHitDto[] {
  const q = query.trim().toLowerCase();
  const seen = new Map<string, SearchHitDto>();

  if (!q) return [];

  for (const hit of hits) {
    const folder = parentPrefixOf(hit.key);
    const id = `${hit.connectionId}\n${hit.bucket}\n${folder}`;

    if (folder && folder.toLowerCase().includes(q) && !seen.has(id)) {
      seen.set(id, { ...hit, key: folder, size: 0 });
    }
  }

  return [...seen.values()];
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: AuthUserDto;
  connections: ConnectionDto[];
  bookmarks: BookmarkDto[];
  activeConnectionId: string | null;
  activeBucket: string | null;
  onSelectConnection: (connId: string) => void;
  onJumpBookmark: (bm: BookmarkDto) => void;
  /** Opens the exact file (its folder, with the file in the inspector). */
  onJumpSearchHit: (hit: SearchHitDto) => void;
  /** Opens a folder without selecting a file. */
  onOpenFolder: (connectionId: string, bucket: string, prefix: string) => void;
  onTriggerUpload: () => void;
  onManagePins?: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  user,
  connections,
  bookmarks,
  activeConnectionId,
  activeBucket,
  onSelectConnection,
  onJumpBookmark,
  onJumpSearchHit,
  onOpenFolder,
  onTriggerUpload,
  onManagePins,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const { resolved, toggleTheme } = useTheme();
  const [query, setQuery] = useState("");
  const canScopeToBucket = Boolean(activeConnectionId && activeBucket);
  const [scope, setScope] = useState<SearchScope>(canScopeToBucket ? "bucket" : "all");
  const [recent] = useState<RecentFile[]>(() => readRecentFiles(user.id));
  const shiftRef = useRef(false);
  const debouncedQuery = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS);
  const bucketScoped = scope === "bucket" && canScopeToBucket;

  const searchQuery = useQuery({
    queryKey: [
      "search",
      bucketScoped ? activeConnectionId : null,
      bucketScoped ? activeBucket : null,
      debouncedQuery,
    ],
    queryFn: () =>
      searchApi.query({
        q: debouncedQuery,
        limit: 25,
        connectionId: bucketScoped ? (activeConnectionId ?? undefined) : undefined,
        bucket: bucketScoped ? (activeBucket ?? undefined) : undefined,
      }),
    enabled: open && debouncedQuery.length >= 2,
  });

  const hits = searchQuery.data?.hits ?? [];
  const folders = matchingFolders(hits, debouncedQuery);
  const connectionNames = new Map(connections.map((c) => [c.id, c.name]));

  const searching =
    query.trim().length >= 2 && (query.trim() !== debouncedQuery || searchQuery.isFetching);

  const close = () => onOpenChange(false);

  const openHit = (hit: SearchHitDto) => {
    close();

    if (shiftRef.current) onOpenFolder(hit.connectionId, hit.bucket, parentPrefixOf(hit.key));
    else onJumpSearchHit(hit);
  };

  const locationLabel = (connectionId: string, bucket: string, key: string) => {
    const connName = connectionNames.get(connectionId);

    return connections.length > 1 && connName
      ? `${connName} · ${bucket}/${key}`
      : `${bucket}/${key}`;
  };

  // Shift+Enter opens the containing folder; ⌘/Ctrl+C copies the highlighted result's key.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    shiftRef.current = e.shiftKey;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
      const input = e.target instanceof HTMLInputElement ? e.target : null;

      if (input && input.selectionStart !== input.selectionEnd) return;

      const copyValue = e.currentTarget
        .querySelector('[cmdk-item][data-selected="true"]')
        ?.getAttribute("data-copy");

      if (!copyValue) return;

      e.preventDefault();
      void navigator.clipboard
        .writeText(copyValue)
        .then(() => toast.success("Copied key"))
        .catch(() => toast.error("Could not copy to the clipboard"));
    }
  };

  const hitRow = (hit: SearchHitDto, kind: "file" | "folder" | "recent") => {
    const name = hit.key.replace(/\/$/, "").split("/").pop() || hit.key;

    return (
      <CommandItem
        key={`${kind}:${hit.connectionId}:${hit.bucket}:${hit.key}`}
        value={`${kind} ${hit.connectionId} ${hit.bucket}/${hit.key}`}
        data-copy={hit.key}
        onSelect={() => {
          if (kind === "folder") {
            close();
            onOpenFolder(hit.connectionId, hit.bucket, hit.key);
          } else {
            openHit(hit);
          }
        }}
      >
        {kind === "folder" ? (
          <Folder strokeWidth={1.5} className="h-3.5 w-3.5 shrink-0 text-primary" />
        ) : (
          <FileTypeIcon filename={name} size="sm" className="shrink-0" />
        )}
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-mono text-xs">
            <Highlighted text={name} query={debouncedQuery} />
          </span>
          <span className="truncate font-mono text-[10px] text-muted-foreground">
            <Highlighted
              text={locationLabel(hit.connectionId, hit.bucket, hit.key)}
              query={debouncedQuery}
            />
          </span>
        </span>
        {kind === "file" && (
          <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">
            {formatBytes(hit.size)}
          </span>
        )}
        {kind === "recent" && <Clock className="ml-auto h-3 w-3 shrink-0 text-muted-foreground" />}
      </CommandItem>
    );
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      commandProps={{ onKeyDown, onPointerDown: () => (shiftRef.current = false) }}
    >
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder="Search indexed files, switch connections, or run a command..."
      />
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5 font-mono text-[10px] text-muted-foreground">
        <ToggleGroup
          type="single"
          value={bucketScoped ? "bucket" : "all"}
          onValueChange={(v) => {
            if (v === "bucket" || v === "all") setScope(v);
          }}
          aria-label="Search scope"
          className="h-6 rounded-md border border-input p-0.5"
        >
          <ToggleGroupItem
            value="bucket"
            disabled={!canScopeToBucket}
            className="h-5 rounded px-2 text-[10px] data-[state=on]:bg-foreground data-[state=on]:text-background"
          >
            This bucket
          </ToggleGroupItem>
          <ToggleGroupItem
            value="all"
            className="h-5 rounded px-2 text-[10px] data-[state=on]:bg-foreground data-[state=on]:text-background"
          >
            All indexed
          </ToggleGroupItem>
        </ToggleGroup>
        <span className="hidden sm:inline">↵ open · ⇧↵ folder · ⌘C copy key</span>
      </div>
      <CommandList>
        {!searching && (
          <CommandEmpty className="py-6 text-center font-mono text-xs text-muted-foreground">
            No results found.
          </CommandEmpty>
        )}

        {searching && hits.length === 0 && (
          <div role="status" className="px-4 py-2 font-mono text-[11px] text-muted-foreground">
            Searching…
          </div>
        )}

        {hits.length > 0 && (
          <CommandGroup heading="Files">{hits.map((hit) => hitRow(hit, "file"))}</CommandGroup>
        )}

        {folders.length > 0 && (
          <CommandGroup heading="Folders">
            {folders.map((hit) => hitRow(hit, "folder"))}
          </CommandGroup>
        )}

        {recent.length > 0 && (
          <CommandGroup heading="Recent">
            {recent.map((r) =>
              hitRow(
                {
                  connectionId: r.connectionId,
                  bucket: r.bucket,
                  key: r.key,
                  size: 0,
                  etag: null,
                  lastModified: r.openedAt,
                },
                "recent",
              ),
            )}
          </CommandGroup>
        )}

        {bookmarks.length > 0 && (
          <CommandGroup heading="Pinned Folders">
            {bookmarks.map((bm) => (
              <CommandItem
                key={bm.id}
                value={`pin ${bm.label} ${connectionNames.get(bm.connectionId) ?? ""} ${bm.bucket} ${bm.prefix}`}
                data-copy={bm.prefix}
                onSelect={() => {
                  close();
                  onJumpBookmark(bm);
                }}
              >
                <Star strokeWidth={1.5} className="h-3.5 w-3.5 text-primary" />
                <span className="font-mono text-xs">{bm.label}</span>
                <span className="ml-auto truncate font-mono text-[10px] text-muted-foreground">
                  {locationLabel(bm.connectionId, bm.bucket, bm.prefix)}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {connections.length > 0 && (
          <CommandGroup heading="Switch Connection">
            {connections.map((conn) => (
              <CommandItem
                key={conn.id}
                value={`connection ${conn.name} ${conn.provider}`}
                onSelect={() => {
                  close();
                  onSelectConnection(conn.id);
                }}
              >
                <HardDrive strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span className="font-mono text-xs">{conn.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        <CommandSeparator />
        <CommandGroup heading="Actions">
          <CommandItem
            onSelect={() => {
              close();
              onTriggerUpload();
            }}
          >
            <Upload strokeWidth={1.5} className="h-3.5 w-3.5" />
            <span>Upload files to current folder</span>
          </CommandItem>
          {bookmarks.length > 0 && onManagePins && (
            <CommandItem
              onSelect={() => {
                close();
                onManagePins();
              }}
            >
              <Star strokeWidth={1.5} className="h-3.5 w-3.5" />
              <span>Manage pinned folders</span>
            </CommandItem>
          )}
          <CommandItem
            onSelect={() => {
              close();
              toggleTheme();
            }}
          >
            {resolved === "dark" ? (
              <Sun strokeWidth={1.5} className="h-3.5 w-3.5" />
            ) : (
              <Moon strokeWidth={1.5} className="h-3.5 w-3.5" />
            )}
            <span>Switch to {resolved === "dark" ? "Light" : "Dark"} mode</span>
          </CommandItem>
          <CommandItem
            onSelect={() => {
              close();
              void navigate({
                to: "/settings/$tab",
                params: { tab: user.role === "admin" ? "connections" : "profile" },
              });
            }}
          >
            <Settings strokeWidth={1.5} className="h-3.5 w-3.5" />
            <span>Open Settings</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
