import { useEffect, useState } from "react";
import { unzipSync, strFromU8 } from "fflate";
import { File, Folder, Maximize2, Archive, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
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
  const [entries, setEntries] = useState<ZipEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ZipEntry | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelected(null);

    if (size > MAX_ZIP_BYTES) {
      setError(`Archive is ${formatBytes(size)} (inline inspection is capped at 25 MB).`);
      setLoading(false);
      return;
    }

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
        setEntries(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to inspect archive");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [url, size]);

  if (loading) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Inspecting archive...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        {error}
      </div>
    );
  }

  const fileEntries = entries.filter((e) => !e.isDir);
  const totalUncompressed = fileEntries.reduce((sum, e) => sum + e.size, 0);

  if (selected) {
    const ext = selected.path.split(".").pop()?.toLowerCase() ?? "";
    const canText = TEXT_PREVIEW_EXTS.has(ext) && selected.size <= 512 * 1024;
    return (
      <div
        className={`flex flex-col overflow-hidden rounded-lg border border-border bg-card ${fullscreen ? "h-full" : "max-h-80"}`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setSelected(null)}
              title="Back to archive"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </Button>
            <span className="truncate font-mono text-[11px]">{selected.path}</span>
          </div>
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            {formatBytes(selected.size)}
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {canText ? (
            <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">
              {strFromU8(selected.data)}
            </pre>
          ) : (
            <div className="font-mono text-xs text-muted-foreground">
              Binary entry ({formatBytes(selected.size)}). Download the archive to extract this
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
          <Button variant="ghost" size="icon-xs" onClick={onExpand} title="Expand fullscreen">
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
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
                onClick={() => clickable && setSelected(entry)}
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
