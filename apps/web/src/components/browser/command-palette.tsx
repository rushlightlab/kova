import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { FileText, HardDrive, Moon, Settings, Star, Sun, Upload } from "lucide-react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  searchApi,
  type AuthUserDto,
  type BookmarkDto,
  type ConnectionDto,
  type SearchHitDto,
} from "@/lib/api";
import { useTheme } from "@/lib/theme";
import { formatBytes } from "@/lib/uploader";

export function CommandPalette({
  open,
  onOpenChange,
  user,
  connections,
  bookmarks,
  onSelectConnection,
  onJumpBookmark,
  onJumpSearchHit,
  onTriggerUpload,
  onManagePins,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: AuthUserDto;
  connections: ConnectionDto[];
  bookmarks: BookmarkDto[];
  onSelectConnection: (connId: string) => void;
  onJumpBookmark: (bm: BookmarkDto) => void;
  onJumpSearchHit: (hit: SearchHitDto) => void;
  onTriggerUpload: () => void;
  onManagePins?: () => void;
}) {
  const navigate = useNavigate();
  const { resolved, toggleTheme } = useTheme();
  const [query, setQuery] = useState("");

  const searchQuery = useQuery({
    queryKey: ["search", query],
    queryFn: () => searchApi.query({ q: query, limit: 15 }),
    enabled: open && query.trim().length >= 2,
  });

  const hits = searchQuery.data?.hits ?? [];
  const connectionNames = new Map(connections.map((c) => [c.id, c.name]));

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder="Search indexed files, switch connections, or run a command..."
      />
      <CommandList>
        <CommandEmpty className="py-6 text-center font-mono text-xs text-muted-foreground">
          No results found.
        </CommandEmpty>

        {hits.length > 0 && (
          <CommandGroup heading="Indexed Files (FTS5)">
            {hits.map((hit) => (
              <CommandItem
                key={`${hit.connectionId}:${hit.bucket}:${hit.key}`}
                value={`file ${hit.bucket}/${hit.key}`}
                onSelect={() => {
                  onOpenChange(false);
                  onJumpSearchHit(hit);
                }}
              >
                <FileText strokeWidth={1.5} className="h-3.5 w-3.5 text-primary" />
                <span className="truncate font-mono text-xs">
                  {hit.bucket}/{hit.key}
                </span>
                <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                  {formatBytes(hit.size)}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {bookmarks.length > 0 && (
          <CommandGroup heading="Pinned Folders">
            {bookmarks.map((bm) => {
              const connName = connectionNames.get(bm.connectionId);

              const locationLabel =
                connections.length > 1 && connName
                  ? `${connName} · ${bm.bucket}/${bm.prefix}`
                  : `${bm.bucket}/${bm.prefix}`;

              return (
                <CommandItem
                  key={bm.id}
                  value={`pin ${bm.label} ${connName ?? ""} ${bm.bucket} ${bm.prefix}`}
                  onSelect={() => {
                    onOpenChange(false);
                    onJumpBookmark(bm);
                  }}
                >
                  <Star strokeWidth={1.5} className="h-3.5 w-3.5 text-primary" />
                  <span className="font-mono text-xs">{bm.label}</span>
                  <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                    {locationLabel}
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}

        {connections.length > 0 && (
          <CommandGroup heading="Switch Connection">
            {connections.map((conn) => (
              <CommandItem
                key={conn.id}
                value={`connection ${conn.name} ${conn.provider}`}
                onSelect={() => {
                  onOpenChange(false);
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
              onOpenChange(false);
              onTriggerUpload();
            }}
          >
            <Upload strokeWidth={1.5} className="h-3.5 w-3.5" />
            <span>Upload files to current folder</span>
          </CommandItem>
          {bookmarks.length > 0 && onManagePins && (
            <CommandItem
              onSelect={() => {
                onOpenChange(false);
                onManagePins();
              }}
            >
              <Star strokeWidth={1.5} className="h-3.5 w-3.5" />
              <span>Manage pinned folders</span>
            </CommandItem>
          )}
          <CommandItem
            onSelect={() => {
              onOpenChange(false);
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
              onOpenChange(false);
              void navigate({
                to: "/settings/$tab",
                params: {
                  tab: user.role === "admin" ? "connections" : "profile",
                },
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
