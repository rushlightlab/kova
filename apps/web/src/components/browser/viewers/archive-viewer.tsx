import { useEffect, useState } from "react";
import { inflateSync, strFromU8 } from "fflate";
import { Archive, ArrowLeft, File, Folder, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import { formatBytes } from "@/lib/uploader";
import {
  httpRangeReader,
  readZipDirectory,
  readZipEntryData,
  type ZipByteReader,
  type ZipCentralEntry,
} from "@/lib/zip-directory";

/** Archives above this size are listed with HTTP Range reads instead of downloaded. */
export const RANGE_PEEK_THRESHOLD = 8 * 1024 * 1024;

const MAX_TEXT_ENTRY_BYTES = 512 * 1024;
const MAX_LISTED_ENTRIES = 2000;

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

const modifiedFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

interface LoadedArchive {
  key: string;
  /** "range": listed from the central directory only; "full": the whole file was downloaded. */
  mode: "range" | "full";
  entries: ZipCentralEntry[];
  read: ZipByteReader | null;
  error: string | null;
}

interface OpenEntry {
  key: string;
  entry: ZipCentralEntry;
  text: string | null;
  error: string | null;
}

function canPreviewText(entry: ZipCentralEntry): boolean {
  const ext = entry.name.split(".").pop()?.toLowerCase() ?? "";

  return (
    !entry.isDir &&
    !entry.encrypted &&
    (entry.method === 0 || entry.method === 8) &&
    TEXT_PREVIEW_EXTS.has(ext) &&
    entry.size <= MAX_TEXT_ENTRY_BYTES
  );
}

function memoryReader(bytes: Uint8Array): ZipByteReader {
  return async (start, end) => bytes.subarray(start, end);
}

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
  const loadKey = `${url}::${size}`;

  const [archive, setArchive] = useState<LoadedArchive>({
    key: "",
    mode: "full",
    entries: [],
    read: null,
    error: null,
  });

  const [open, setOpen] = useState<OpenEntry | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function load(): Promise<LoadedArchive> {
      if (size > RANGE_PEEK_THRESHOLD) {
        const read = httpRangeReader(url, controller.signal);
        const listing = await readZipDirectory(read, size);

        return { key: loadKey, mode: "range", entries: listing.entries, read, error: null };
      }

      const res = await fetch(url, { signal: controller.signal });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const bytes = new Uint8Array(await res.arrayBuffer());
      const read = memoryReader(bytes);
      const listing = await readZipDirectory(read, bytes.length);

      return { key: loadKey, mode: "full", entries: listing.entries, read, error: null };
    }

    load()
      .then((loaded) => {
        if (!cancelled) setArchive(loaded);
      })
      .catch((err) => {
        if (cancelled) return;

        setArchive({
          key: loadKey,
          mode: "full",
          entries: [],
          read: null,
          error: err instanceof Error ? err.message : "Failed to inspect archive",
        });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [url, size, loadKey]);

  const openEntry = async (entry: ZipCentralEntry) => {
    const read = archive.read;

    if (!read) return;

    setOpen({ key: loadKey, entry, text: null, error: null });

    try {
      const raw = await readZipEntryData(read, entry);
      const text = strFromU8(entry.method === 8 ? inflateSync(raw) : raw);

      setOpen((current) => (current?.entry === entry ? { ...current, text } : current));
    } catch (err) {
      const error = err instanceof Error ? err.message : "Could not read this entry";

      setOpen((current) => (current?.entry === entry ? { ...current, error } : current));
    }
  };

  if (archive.key !== loadKey) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Inspecting archive...
      </div>
    );
  }

  if (archive.error) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        {archive.error}
      </div>
    );
  }

  const shell = `flex flex-col overflow-hidden rounded-lg border border-border bg-card ${fullscreen ? "h-full" : "max-h-80"}`;
  const activeEntry = open?.key === loadKey ? open : null;

  if (activeEntry) {
    return (
      <div className={shell}>
        <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <HintTooltip content="Back to archive">
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setOpen(null)}
                aria-label="Back to archive"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </Button>
            </HintTooltip>
            <span className="truncate font-mono text-[11px]">{activeEntry.entry.name}</span>
          </div>
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            {formatBytes(activeEntry.entry.size)}
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {activeEntry.error ? (
            <div className="font-mono text-xs text-muted-foreground">{activeEntry.error}</div>
          ) : activeEntry.text === null ? (
            <div className="font-mono text-xs text-muted-foreground">Reading entry...</div>
          ) : (
            <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">
              {activeEntry.text}
            </pre>
          )}
        </div>
      </div>
    );
  }

  const entries = [...archive.entries].sort((a, b) => a.name.localeCompare(b.name));
  const listed = entries.slice(0, MAX_LISTED_ENTRIES);
  const fileEntries = entries.filter((e) => !e.isDir);
  const totalUncompressed = fileEntries.reduce((sum, e) => sum + e.size, 0);

  return (
    <div className={shell}>
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          <Archive className="h-3.5 w-3.5 shrink-0 text-foreground" />
          <span className="truncate">
            {fileEntries.length} {fileEntries.length === 1 ? "file" : "files"} ·{" "}
            {formatBytes(totalUncompressed)} uncompressed
            {archive.mode === "range" ? " · listed without downloading" : ""}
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
      <div className="min-h-0 flex-1 overflow-auto">
        {entries.length === 0 ? (
          <div className="p-4 text-center font-mono text-xs text-muted-foreground">
            Empty archive
          </div>
        ) : (
          <ul className="divide-y divide-border/50" aria-label="Archive contents">
            {listed.map((entry) => (
              <EntryRow
                key={`${entry.localHeaderOffset}:${entry.name}`}
                entry={entry}
                detailed={fullscreen}
                onOpen={canPreviewText(entry) ? () => void openEntry(entry) : undefined}
              />
            ))}
          </ul>
        )}
        {entries.length > listed.length && (
          <div className="border-t border-border p-2 text-center font-mono text-[10px] text-muted-foreground">
            Showing {listed.length.toLocaleString()} of {entries.length.toLocaleString()} entries
          </div>
        )}
      </div>
    </div>
  );
}

function EntryRow({
  entry,
  detailed,
  onOpen,
}: {
  entry: ZipCentralEntry;
  detailed: boolean;
  onOpen?: () => void;
}) {
  const modified = entry.modified ? modifiedFormatter.format(entry.modified) : null;

  const details = entry.isDir
    ? null
    : `${formatBytes(entry.compressedSize)} compressed${modified ? ` · ${modified}` : ""}`;

  const content = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        {entry.isDir ? (
          <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
        ) : (
          <File className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate">{entry.name}</span>
      </span>
      {!entry.isDir && (
        <span className="flex shrink-0 items-center gap-3 text-[10px] text-muted-foreground">
          {detailed && details && <span>{details}</span>}
          <span>{formatBytes(entry.size)}</span>
        </span>
      )}
    </>
  );

  const rowClass =
    "flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-[11px]";

  return (
    <li title={details ?? undefined}>
      {onOpen ? (
        <button type="button" className={`${rowClass} hover:bg-muted/60`} onClick={onOpen}>
          {content}
        </button>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
    </li>
  );
}
