import { useEffect, useState } from "react";
import { unzipSync, strFromU8 } from "fflate";
import { File, Folder, Maximize2, Archive, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import { formatBytes } from "@/lib/uploader";

interface ZipEntry {
  path: string;
  size: number;
  isDir: boolean;
  data: Uint8Array;
}

const MAX_ZIP_BYTES = 25 * 1024 * 1024; // 25 MB safety cap

const TEXT_PREVIEW_EXTS = new Set([
  "txt",
  "md",
  "json",
  "yaml",
  "yml",
  "xml",
  "csv",
  "tsv",
  "log",
  "js",
  "ts",
  "tsx",
  "jsx",
  "html",
  "css",
  "py",
  "go",
  "rs",
  "sh",
  "toml",
  "ini",
  "sql",
]);

export default function ArchiveViewer({
  url,
  size,
  fullscreen = false,
  onExpand,
}: {
  url: string;
  size: number;
  fullscreen?: boolean;
  onExpand?: () => void;
}) {
  const tooLarge = size > MAX_ZIP_BYTES;

  const [state, setState] = useState<{
    url: string | null;
    entries: ZipEntry[];
    error: string | null;
  }>({ url: null, entries: [], error: null });

  const [selected, setSelected] = useState<{ url: string; entry: ZipEntry } | null>(null);

  useEffect(() => {
    if (tooLarge) return;
    let cancelled = false;

    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        return res.arrayBuffer();
      })
      .then((buf) => {
        if (cancelled) return;
        const unzipped = unzipSync(new Uint8Array(buf));

        const list: ZipEntry[] = Object.entries(unzipped)
          .map(([path, data]) => ({
            path,
            size: data.byteLength,
            isDir: path.endsWith("/"),
            data,
          }))
          .sort((a, b) => a.path.localeCompare(b.path));

        setState({ url, entries: list, error: null });
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            url,
            entries: [],
            error: err instanceof Error ? err.message : "Failed to inspect archive",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [url, tooLarge]);

  if (tooLarge) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        Archive is {formatBytes(size)} (inline inspection is capped at 25 MB).
      </div>
    );
  }

  if (state.url !== url) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Inspecting archive...
      </div>
    );
  }

  if (state.error) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        {state.error}
      </div>
    );
  }

  const entries = state.entries;
  const activeEntry = selected?.url === url ? selected.entry : null;
  const fileEntries = entries.filter((e) => !e.isDir);
  const totalUncompressed = fileEntries.reduce((sum, e) => sum + e.size, 0);

  if (activeEntry) {
    const ext = activeEntry.path.split(".").pop()?.toLowerCase() ?? "";
    const canText = TEXT_PREVIEW_EXTS.has(ext) && activeEntry.size <= 512 * 1024;

    return (
      <div
        className={`flex flex-col overflow-hidden rounded-lg border border-border bg-card ${fullscreen ? "h-full" : "max-h-80"}`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <HintTooltip content="Back to archive">
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setSelected(null)}
                aria-label="Back to archive"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </Button>
            </HintTooltip>
            <span className="truncate font-mono text-[11px]">{activeEntry.path}</span>
          </div>
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            {formatBytes(activeEntry.size)}
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {canText ? (
            <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">
              {strFromU8(activeEntry.data)}
            </pre>
          ) : (
            <div className="font-mono text-xs text-muted-foreground">
              Binary entry ({formatBytes(activeEntry.size)}). Download the archive to extract this
              file.
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-lg border border-border bg-card ${fullscreen ? "h-full" : "max-h-80"}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
        <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          <Archive className="h-3.5 w-3.5 text-foreground" />
          <span>
            {fileEntries.length} {fileEntries.length === 1 ? "file" : "files"} ·{" "}
            {formatBytes(totalUncompressed)} uncompressed
          </span>
        </div>
        {!fullscreen && onExpand && (
          <HintTooltip content="Expand fullscreen">
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={onExpand}
              aria-label="Expand fullscreen"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>
        )}
      </div>
      <div className="min-h-0 flex-1 divide-y divide-border/50 overflow-auto">
        {entries.length === 0 ? (
          <div className="p-4 text-center font-mono text-xs text-muted-foreground">
            Empty archive
          </div>
        ) : (
          entries.map((entry) => {
            const ext = entry.path.split(".").pop()?.toLowerCase() ?? "";

            const clickable =
              !entry.isDir && TEXT_PREVIEW_EXTS.has(ext) && entry.size <= 512 * 1024;

            return (
              <div
                key={entry.path}
                onClick={() => clickable && setSelected({ url, entry })}
                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 font-mono text-[11px] ${
                  clickable ? "cursor-pointer hover:bg-muted/60" : ""
                }`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  {entry.isDir ? (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                  ) : (
                    <File className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">{entry.path}</span>
                </div>
                {!entry.isDir && (
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {formatBytes(entry.size)}
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
