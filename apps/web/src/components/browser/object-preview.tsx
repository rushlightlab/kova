import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import Papa from "papaparse";
import {
  AlertTriangle,
  Code2,
  Columns2,
  Eye,
  FileCode2,
  GitBranch,
  Globe,
  Maximize2,
  Save,
} from "lucide-react";
import { toast } from "sonner";
import { MarkdownPreview } from "@/components/browser/markdown-preview";
import { Button } from "@/components/ui/button";
import { ShortcutKbd } from "@/components/ui/kbd";
import { HintTooltip } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError, objectsApi, type ObjectHeadDto } from "@/lib/api";
import { formatBytes } from "@/lib/uploader";
import { JsonTreeViewer } from "@/components/browser/viewers/json-tree-viewer";

const LazyPdfViewer = lazy(() => import("@/components/browser/pdf-viewer"));
const LazyArchiveViewer = lazy(() => import("@/components/browser/viewers/archive-viewer"));
const LazySpreadsheetViewer = lazy(() => import("@/components/browser/viewers/spreadsheet-viewer"));
const LazyDocxViewer = lazy(() => import("@/components/browser/viewers/docx-viewer"));
const LazyParquetViewer = lazy(() => import("@/components/browser/viewers/parquet-viewer"));
const LazySqliteViewer = lazy(() => import("@/components/browser/viewers/sqlite-viewer"));

const LazyDecodedImageViewer = lazy(
  () => import("@/components/browser/viewers/decoded-image-viewer"),
);

const LazyModel3dViewer = lazy(() => import("@/components/browser/viewers/model-3d-viewer"));

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "avif", "gif", "ico", "bmp", "svg"]);
const HEIC_EXTS = new Set(["heic", "heif"]);
const TIFF_EXTS = new Set(["tif", "tiff"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "m4v", "ogv"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "weba", "wma"]);
const FONT_EXTS = new Set(["woff2", "woff", "ttf", "otf"]);
const ARCHIVE_EXTS = new Set(["zip"]);
const SPREADSHEET_EXTS = new Set(["xlsx", "xls", "ods"]);
const DOCX_EXTS = new Set(["docx"]);
const PARQUET_EXTS = new Set(["parquet"]);
const SQLITE_EXTS = new Set(["sqlite", "sqlite3", "db"]);
const MODEL_3D_EXTS = new Set(["glb", "gltf", "stl", "obj"]);
const CSV_EXTS = new Set(["csv", "tsv"]);
const MD_EXTS = new Set(["md", "mdx"]);
const HTML_EXTS = new Set(["html", "htm"]);

const TEXT_CODE_EXTS = new Set([
  "json",
  "jsonc",
  "jsonl",
  "ndjson",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "yaml",
  "yml",
  "toml",
  "ini",
  "env",
  "conf",
  "cfg",
  "properties",
  "sql",
  "graphql",
  "gql",
  "xml",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "bat",
  "cmd",
  "py",
  "go",
  "rs",
  "php",
  "java",
  "kt",
  "kts",
  "swift",
  "rb",
  "lua",
  "zig",
  "r",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "dart",
  "scala",
  "ex",
  "exs",
  "erl",
  "hs",
  "ml",
  "groovy",
  "gradle",
  "svelte",
  "vue",
  "astro",
  "prisma",
  "tf",
  "hcl",
  "proto",
  "cmake",
  "nix",
  "diff",
  "patch",
  "srt",
  "vtt",
  "dockerfile",
  "makefile",
  "license",
  "gitignore",
  "dockerignore",
  "editorconfig",
  "txt",
  "log",
]);

const MAX_AUTO_TEXT_BYTES = 2 * 1024 * 1024; // 2 MB auto-load cap

type PreviewKind =
  | "image"
  | "heic"
  | "tiff"
  | "video"
  | "audio"
  | "pdf"
  | "font"
  | "archive"
  | "spreadsheet"
  | "docx"
  | "parquet"
  | "sqlite"
  | "model3d"
  | "markdown"
  | "csv"
  | "html"
  | "json"
  | "text"
  | "binary";

function getExt(key: string): string {
  const filename = key.split("/").pop()?.toLowerCase() ?? "";

  if (filename.startsWith(".") && !filename.slice(1).includes(".")) {
    return filename.slice(1);
  }

  return filename.includes(".") ? filename.split(".").pop()! : filename;
}

function detectPreviewKind(key: string, contentType: string): PreviewKind {
  const ext = getExt(key);
  const mime = contentType.toLowerCase();

  if (HEIC_EXTS.has(ext) || mime === "image/heic" || mime === "image/heif") return "heic";

  if (TIFF_EXTS.has(ext) || mime === "image/tiff") return "tiff";

  if (IMAGE_EXTS.has(ext) || mime.startsWith("image/")) return "image";

  if (VIDEO_EXTS.has(ext) || mime.startsWith("video/")) return "video";

  if (AUDIO_EXTS.has(ext) || mime.startsWith("audio/")) return "audio";

  if (ext === "pdf" || mime === "application/pdf") return "pdf";

  if (FONT_EXTS.has(ext) || mime.startsWith("font/")) return "font";

  if (ARCHIVE_EXTS.has(ext) || mime === "application/zip") return "archive";

  if (
    SPREADSHEET_EXTS.has(ext) ||
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mime === "application/vnd.ms-excel" ||
    mime === "application/vnd.oasis.opendocument.spreadsheet"
  ) {
    return "spreadsheet";
  }

  if (
    DOCX_EXTS.has(ext) ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "docx";
  }

  if (PARQUET_EXTS.has(ext) || mime === "application/vnd.apache.parquet") return "parquet";

  if (
    SQLITE_EXTS.has(ext) ||
    mime === "application/vnd.sqlite3" ||
    mime === "application/x-sqlite3"
  ) {
    return "sqlite";
  }

  if (
    MODEL_3D_EXTS.has(ext) ||
    mime === "model/gltf-binary" ||
    mime === "model/gltf+json" ||
    mime === "model/stl"
  ) {
    return "model3d";
  }

  if (MD_EXTS.has(ext) || mime === "text/markdown") return "markdown";

  if (CSV_EXTS.has(ext) || mime === "text/csv") return "csv";

  if (HTML_EXTS.has(ext) || mime === "text/html") return "html";

  if (ext === "json" || mime === "application/json") return "json";

  if (TEXT_CODE_EXTS.has(ext) || mime.startsWith("text/")) return "text";

  return "binary";
}

function ViewerFallback({ label, full = false }: { label: string; full?: boolean }) {
  return (
    <div
      className={`flex items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground ${
        full ? "h-full" : "h-56"
      }`}
    >
      {label}
    </div>
  );
}

function FullscreenDialog({
  open,
  onOpenChange,
  title,
  headerActions,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  headerActions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[92vh] w-[95vw] max-w-none flex-col sm:max-w-none">
        <DialogHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 py-3 pr-12">
          <DialogTitle className="min-w-0 truncate font-mono text-xs font-medium">
            {title}
          </DialogTitle>
          {headerActions && <div className="flex shrink-0 items-center gap-2">{headerActions}</div>}
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-hidden p-3">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

export function ObjectPreview({
  connectionId,
  bucket,
  objectKey,
  head,
  previewUrl,
  onSaved,
}: {
  connectionId: string;
  bucket: string;
  objectKey: string;
  head: ObjectHeadDto;
  previewUrl: string | null;
  onSaved: () => void;
}) {
  const kind = useMemo(
    () => detectPreviewKind(objectKey, head.contentType),
    [objectKey, head.contentType],
  );

  const ext = useMemo(() => getExt(objectKey), [objectKey]);

  const [loadedText, setLoadedText] = useState<{ url: string | null; content: string | null }>({
    url: null,
    content: null,
  });

  const [draft, setDraft] = useState<string>("");
  const [isEditing, setIsEditing] = useState(false);
  const [fullscreenSplit, setFullscreenSplit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [hexPeek, setHexPeek] = useState<string | null>(null);
  const [fontFamily, setFontFamily] = useState<string | null>(null);
  const [peekingRange, setPeekingRange] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [jsonMode, setJsonMode] = useState<"tree" | "raw">("tree");
  const [htmlMode, setHtmlMode] = useState<"rendered" | "source">("rendered");

  const filename = objectKey.split("/").pop() ?? objectKey;
  const modalTitle = `${filename} · ${formatBytes(head.size)}`;

  const isTextLike =
    kind === "markdown" || kind === "csv" || kind === "html" || kind === "json" || kind === "text";

  const shouldAutoLoadText =
    Boolean(previewUrl) && isTextLike && (kind === "csv" || head.size <= MAX_AUTO_TEXT_BYTES);

  const textContent = loadedText.url === previewUrl ? loadedText.content : null;
  const loadingText = shouldAutoLoadText && loadedText.url !== previewUrl;

  // Load text/CSV/JSON/HTML/Markdown (respecting 2 MB cap; CSV uses 1 MB Range peek)
  useEffect(() => {
    if (!previewUrl || !shouldAutoLoadText) return;

    let cancelled = false;

    const headers: HeadersInit =
      kind === "csv" && head.size > 1024 * 1024 ? { Range: "bytes=0-1048575" } : {};

    fetch(previewUrl, { headers })
      .then((res) => res.text())
      .then((txt) => {
        if (!cancelled) {
          setLoadedText({ url: previewUrl, content: txt });
          setDraft(txt);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadedText({ url: previewUrl, content: null });
      });

    return () => {
      cancelled = true;
    };
  }, [previewUrl, shouldAutoLoadText, kind, head.size]);

  // Load FontFace specimen for font files
  useEffect(() => {
    if (!previewUrl || kind !== "font") return;
    let cancelled = false;
    const fam = `KovaSpecimen_${Date.now()}`;
    const face = new FontFace(fam, `url(${previewUrl})`);
    face
      .load()
      .then((loaded) => {
        if (!cancelled) {
          document.fonts.add(loaded);
          setFontFamily(fam);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [previewUrl, kind]);

  const handlePeek256Kb = async () => {
    if (!previewUrl) return;
    setPeekingRange(true);

    try {
      const res = await fetch(previewUrl, {
        headers: { Range: "bytes=0-262143" },
      });

      const txt = await res.text();
      setLoadedText({ url: previewUrl, content: txt });
      setDraft(txt);
    } catch {
      toast.error("Failed to fetch range preview");
    } finally {
      setPeekingRange(false);
    }
  };

  const handleHexPeek = async () => {
    if (!previewUrl) return;

    try {
      const res = await fetch(previewUrl, {
        headers: { Range: "bytes=0-1023" },
      });

      const buf = new Uint8Array(await res.arrayBuffer());
      const lines: string[] = [];

      for (let i = 0; i < buf.length; i += 16) {
        const slice = buf.slice(i, i + 16);

        const hex = Array.from(slice)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(" ")
          .padEnd(47, " ");

        const ascii = Array.from(slice)
          .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : "."))
          .join("");

        lines.push(`${i.toString(16).padStart(4, "0")}  ${hex}  ${ascii}`);
      }

      setHexPeek(lines.join("\n"));
    } catch {
      toast.error("Hex peek failed");
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setConflictError(null);

    try {
      await objectsApi.saveContent({
        connectionId,
        bucket,
        key: objectKey,
        content: draft,
        contentType: head.contentType || "text/plain; charset=utf-8",
        ifMatch: head.etag,
      });
      setLoadedText({ url: previewUrl, content: draft });

      if (!fullscreenSplit) {
        setIsEditing(false);
      }

      toast.success("Saved changes");
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 412) {
        setConflictError(err.message);
      } else {
        toast.error(err instanceof ApiError ? err.message : "Save failed");
      }
    } finally {
      setSaving(false);
    }
  };

  // Cmd/Ctrl+S shortcut while editing
  useEffect(() => {
    if (!isEditing) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (!previewUrl) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 text-center font-mono text-xs text-muted-foreground">
        Loading preview...
      </div>
    );
  }

  // Images (SVG rendered strictly via <img> or object URL from safe bytes to prevent script execution)
  if (kind === "image") {
    return (
      <ImageObjectPreview
        previewUrl={previewUrl}
        ext={ext}
        objectKey={objectKey}
        modalTitle={modalTitle}
        fullscreenOpen={fullscreenOpen}
        onFullscreenChange={setFullscreenOpen}
      />
    );
  }

  // HEIC / TIFF client-decoded images
  if (kind === "heic" || kind === "tiff") {
    return (
      <>
        <Suspense fallback={<ViewerFallback label={`Loading ${kind.toUpperCase()} decoder...`} />}>
          <LazyDecodedImageViewer
            url={previewUrl}
            format={kind}
            alt={objectKey}
            onExpand={() => setFullscreenOpen(true)}
          />
        </Suspense>
        <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
          <Suspense
            fallback={<ViewerFallback label={`Loading ${kind.toUpperCase()} decoder...`} full />}
          >
            <LazyDecodedImageViewer url={previewUrl} format={kind} alt={objectKey} fullscreen />
          </Suspense>
        </FullscreenDialog>
      </>
    );
  }

  if (kind === "video") {
    return (
      <video
        controls
        preload="metadata"
        src={previewUrl}
        className="max-h-72 w-full rounded-lg border border-border bg-black"
      />
    );
  }

  if (kind === "audio") {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-3">
        <audio controls src={previewUrl} className="w-full" />
      </div>
    );
  }

  if (kind === "pdf") {
    return (
      <>
        <Suspense fallback={<ViewerFallback label="Loading PDF viewer..." />}>
          <LazyPdfViewer
            url={previewUrl}
            filename={filename}
            onExpand={() => setFullscreenOpen(true)}
          />
        </Suspense>
        <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
          <Suspense fallback={<ViewerFallback label="Loading PDF viewer..." full />}>
            <LazyPdfViewer url={previewUrl} filename={filename} fullscreen />
          </Suspense>
        </FullscreenDialog>
      </>
    );
  }

  if (kind === "archive") {
    return (
      <>
        <Suspense fallback={<ViewerFallback label="Loading archive inspector..." />}>
          <LazyArchiveViewer
            url={previewUrl}
            size={head.size}
            onExpand={() => setFullscreenOpen(true)}
          />
        </Suspense>
        <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
          <Suspense fallback={<ViewerFallback label="Loading archive inspector..." full />}>
            <LazyArchiveViewer url={previewUrl} size={head.size} fullscreen />
          </Suspense>
        </FullscreenDialog>
      </>
    );
  }

  if (kind === "spreadsheet") {
    return (
      <>
        <Suspense fallback={<ViewerFallback label="Loading spreadsheet viewer..." />}>
          <LazySpreadsheetViewer
            url={previewUrl}
            size={head.size}
            onExpand={() => setFullscreenOpen(true)}
          />
        </Suspense>
        <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
          <Suspense fallback={<ViewerFallback label="Loading spreadsheet viewer..." full />}>
            <LazySpreadsheetViewer url={previewUrl} size={head.size} fullscreen />
          </Suspense>
        </FullscreenDialog>
      </>
    );
  }

  if (kind === "docx") {
    return (
      <>
        <Suspense fallback={<ViewerFallback label="Loading document viewer..." />}>
          <LazyDocxViewer
            url={previewUrl}
            size={head.size}
            onExpand={() => setFullscreenOpen(true)}
          />
        </Suspense>
        <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
          <Suspense fallback={<ViewerFallback label="Loading document viewer..." full />}>
            <LazyDocxViewer url={previewUrl} size={head.size} fullscreen />
          </Suspense>
        </FullscreenDialog>
      </>
    );
  }

  if (kind === "parquet") {
    return (
      <>
        <Suspense fallback={<ViewerFallback label="Loading Parquet viewer..." />}>
          <LazyParquetViewer
            url={previewUrl}
            size={head.size}
            onExpand={() => setFullscreenOpen(true)}
          />
        </Suspense>
        <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
          <Suspense fallback={<ViewerFallback label="Loading Parquet viewer..." full />}>
            <LazyParquetViewer url={previewUrl} size={head.size} fullscreen />
          </Suspense>
        </FullscreenDialog>
      </>
    );
  }

  if (kind === "sqlite") {
    return (
      <>
        <Suspense fallback={<ViewerFallback label="Loading SQLite viewer..." />}>
          <LazySqliteViewer
            url={previewUrl}
            size={head.size}
            onExpand={() => setFullscreenOpen(true)}
          />
        </Suspense>
        <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
          <Suspense fallback={<ViewerFallback label="Loading SQLite viewer..." full />}>
            <LazySqliteViewer url={previewUrl} size={head.size} fullscreen />
          </Suspense>
        </FullscreenDialog>
      </>
    );
  }

  if (kind === "model3d") {
    const modelExt: "glb" | "gltf" | "stl" | "obj" =
      ext === "glb" || ext === "gltf" || ext === "stl" || ext === "obj" ? ext : "glb";

    return (
      <>
        <Suspense fallback={<ViewerFallback label="Loading 3D viewer..." />}>
          <LazyModel3dViewer
            url={previewUrl}
            ext={modelExt}
            onExpand={() => setFullscreenOpen(true)}
          />
        </Suspense>
        <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
          <Suspense fallback={<ViewerFallback label="Loading 3D viewer..." full />}>
            <LazyModel3dViewer url={previewUrl} ext={modelExt} fullscreen />
          </Suspense>
        </FullscreenDialog>
      </>
    );
  }

  if (kind === "font") {
    return (
      <div
        className="space-y-2 rounded-lg border border-border bg-card p-4"
        style={fontFamily ? { fontFamily } : undefined}
      >
        <div className="text-2xl">The quick brown fox jumps over the lazy dog.</div>
        <div className="text-sm text-muted-foreground">
          ABCDEFGHIJKLMNOPQRSTUVWXYZ · abcdefghijklmnopqrstuvwxyz · 0123456789
        </div>
      </div>
    );
  }

  if (isTextLike) {
    if (textContent === null && head.size > MAX_AUTO_TEXT_BYTES && kind !== "csv") {
      return (
        <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-4 text-center">
          <div className="font-mono text-xs text-muted-foreground">
            Large text file ({formatBytes(head.size)}) — auto-load paused to keep the browser fast.
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={peekingRange}
            onClick={() => void handlePeek256Kb()}
          >
            {peekingRange ? "Loading..." : "Peek first 256 KB"}
          </Button>
        </div>
      );
    }

    if (loadingText || textContent === null) {
      return (
        <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
          Loading file content...
        </div>
      );
    }

    const canEdit = head.size <= MAX_AUTO_TEXT_BYTES;

    const canSplit = canEdit && (kind === "markdown" || kind === "html");
    const hasUnsavedChanges = isEditing && draft !== textContent;

    const renderTextPreview = (expanded: boolean, sourceOverride?: string) => {
      const activeText = sourceOverride ?? textContent;

      if (kind === "markdown") {
        return <MarkdownPreview content={activeText} isMdx={ext === "mdx"} expanded={expanded} />;
      }

      if (kind === "csv") {
        return <CsvTablePreview raw={activeText} fullscreen={expanded} />;
      }

      if (kind === "html" && htmlMode === "rendered") {
        return (
          <iframe
            title={filename}
            sandbox=""
            srcDoc={activeText}
            className={`w-full rounded-lg border border-border bg-white ${
              expanded ? "h-full" : "h-72"
            }`}
          />
        );
      }

      if (kind === "json" && jsonMode === "tree") {
        return <JsonTreeViewer raw={activeText} fullscreen={expanded} />;
      }

      if (kind === "json") {
        return (
          <pre
            className={`${
              expanded ? "" : "max-h-72 rounded-lg border border-border bg-muted/40 p-3"
            } overflow-auto font-mono text-[11px] leading-relaxed`}
          >
            {tryPrettyJson(activeText)}
          </pre>
        );
      }

      return (
        <pre
          className={`${
            expanded ? "" : "max-h-72 rounded-lg border border-border bg-muted/40 p-3"
          } overflow-auto font-mono text-[11px] leading-relaxed`}
        >
          {activeText}
        </pre>
      );
    };

    const segmentBtnClass = (active: boolean) =>
      `inline-flex h-6 items-center gap-1.5 rounded-sm px-2.5 font-sans text-xs font-medium transition-colors ${
        active
          ? "bg-background text-foreground shadow-xs"
          : "text-muted-foreground hover:text-foreground"
      }`;

    const fullscreenActions = (
      <>
        <div
          role="tablist"
          aria-label="Preview mode"
          className="inline-flex h-7 items-center rounded-md border border-border bg-muted/60 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={!isEditing}
            onClick={() => {
              setIsEditing(false);
              setFullscreenSplit(false);
            }}
            className={segmentBtnClass(!isEditing)}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>Preview</span>
          </button>
          {canEdit && (
            <button
              type="button"
              role="tab"
              aria-selected={isEditing && !fullscreenSplit}
              onClick={() => {
                setIsEditing(true);
                setFullscreenSplit(false);
              }}
              className={segmentBtnClass(isEditing && !fullscreenSplit)}
            >
              <FileCode2 className="h-3.5 w-3.5" />
              <span>Edit</span>
            </button>
          )}
          {canSplit && (
            <button
              type="button"
              role="tab"
              aria-selected={isEditing && fullscreenSplit}
              onClick={() => {
                setIsEditing(true);
                setFullscreenSplit(true);
              }}
              className={segmentBtnClass(isEditing && fullscreenSplit)}
            >
              <Columns2 className="h-3.5 w-3.5" />
              <span>Split</span>
            </button>
          )}
        </div>
        {!isEditing && kind === "json" && (
          <HintTooltip content={jsonMode === "tree" ? "Show raw JSON" : "Show interactive tree"}>
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => setJsonMode((m) => (m === "tree" ? "raw" : "tree"))}
            >
              {jsonMode === "tree" ? (
                <Code2 className="h-3.5 w-3.5" />
              ) : (
                <GitBranch className="h-3.5 w-3.5" />
              )}
              <span>{jsonMode === "tree" ? "Raw" : "Tree"}</span>
            </Button>
          </HintTooltip>
        )}
        {!isEditing && kind === "html" && (
          <HintTooltip
            content={htmlMode === "rendered" ? "Show HTML source" : "Show rendered preview"}
          >
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => setHtmlMode((m) => (m === "rendered" ? "source" : "rendered"))}
            >
              {htmlMode === "rendered" ? (
                <Code2 className="h-3.5 w-3.5" />
              ) : (
                <Globe className="h-3.5 w-3.5" />
              )}
              <span>{htmlMode === "rendered" ? "Source" : "Render"}</span>
            </Button>
          </HintTooltip>
        )}
        {isEditing && (
          <Button
            variant="default"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? "Saving..." : "Save"}</span>
            {hasUnsavedChanges && !saving && (
              <span
                aria-label="Unsaved changes"
                className="size-1.5 rounded-full bg-primary-foreground"
              />
            )}
            {!saving && <ShortcutKbd keys={["⌘", "S"]} inverted className="ml-0.5" />}
          </Button>
        )}
      </>
    );

    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <div
              role="tablist"
              aria-label="Preview mode"
              className="inline-flex h-7 items-center rounded-md border border-border bg-muted/60 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={!isEditing}
                onClick={() => setIsEditing(false)}
                className={segmentBtnClass(!isEditing)}
              >
                <Eye className="h-3.5 w-3.5" />
                <span>Preview</span>
              </button>
              {canEdit && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={isEditing}
                  onClick={() => setIsEditing(true)}
                  className={segmentBtnClass(isEditing)}
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  <span>Edit</span>
                </button>
              )}
            </div>
            {!isEditing && kind === "json" && (
              <HintTooltip
                content={jsonMode === "tree" ? "Show raw JSON" : "Show interactive tree"}
              >
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  onClick={() => setJsonMode((m) => (m === "tree" ? "raw" : "tree"))}
                >
                  {jsonMode === "tree" ? (
                    <Code2 className="h-3.5 w-3.5" />
                  ) : (
                    <GitBranch className="h-3.5 w-3.5" />
                  )}
                  <span>{jsonMode === "tree" ? "Raw" : "Tree"}</span>
                </Button>
              </HintTooltip>
            )}
            {!isEditing && kind === "html" && (
              <HintTooltip
                content={htmlMode === "rendered" ? "Show HTML source" : "Show rendered preview"}
              >
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  onClick={() => setHtmlMode((m) => (m === "rendered" ? "source" : "rendered"))}
                >
                  {htmlMode === "rendered" ? (
                    <Code2 className="h-3.5 w-3.5" />
                  ) : (
                    <Globe className="h-3.5 w-3.5" />
                  )}
                  <span>{htmlMode === "rendered" ? "Source" : "Render"}</span>
                </Button>
              </HintTooltip>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {isEditing && (
              <Button
                variant="default"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                <Save className="h-3.5 w-3.5" />
                <span>{saving ? "Saving..." : "Save"}</span>
                {hasUnsavedChanges && !saving && (
                  <span
                    aria-label="Unsaved changes"
                    className="size-1.5 rounded-full bg-primary-foreground"
                  />
                )}
                {!saving && <ShortcutKbd keys={["⌘", "S"]} inverted className="ml-0.5" />}
              </Button>
            )}
            <HintTooltip content="Expand fullscreen">
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                className="size-7"
                onClick={() => setFullscreenOpen(true)}
                aria-label="Expand fullscreen"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </Button>
            </HintTooltip>
          </div>
        </div>

        <FullscreenDialog
          open={fullscreenOpen}
          onOpenChange={(open) => {
            setFullscreenOpen(open);

            if (!open) setFullscreenSplit(false);
          }}
          title={modalTitle}
          headerActions={fullscreenActions}
        >
          <div className="flex h-full flex-col gap-2">
            {conflictError && (
              <div className="flex shrink-0 items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 font-mono text-[11px] text-destructive">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{conflictError}</span>
              </div>
            )}
            {isEditing && fullscreenSplit && canSplit ? (
              <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-2">
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  spellCheck={false}
                  aria-label="File editor"
                  className="h-full w-full resize-none rounded-lg border border-input bg-muted/30 p-4 font-mono text-xs leading-relaxed outline-none focus:border-ring"
                />
                <div className="min-h-0 overflow-auto rounded-lg border border-border bg-card p-4">
                  {kind === "html" ? (
                    <iframe
                      title={filename}
                      sandbox=""
                      srcDoc={draft}
                      className="h-full w-full rounded bg-white"
                    />
                  ) : (
                    renderTextPreview(true, draft)
                  )}
                </div>
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto p-1">
                {isEditing ? (
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    spellCheck={false}
                    aria-label="File editor"
                    className="h-full w-full resize-none rounded-lg border border-input bg-muted/30 p-4 font-mono text-xs leading-relaxed outline-none focus:border-ring"
                  />
                ) : (
                  renderTextPreview(true)
                )}
              </div>
            )}
          </div>
        </FullscreenDialog>

        {conflictError && (
          <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 font-mono text-[11px] text-destructive">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{conflictError}</span>
          </div>
        )}

        {isEditing ? (
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            className="h-72 w-full resize-y rounded-lg border border-input bg-muted/30 p-3 font-mono text-xs leading-relaxed outline-none focus:border-ring"
          />
        ) : (
          renderTextPreview(false)
        )}
      </div>
    );
  }

  // Binary fallback + optional 1 KB hex peek
  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3.5">
      <div className="font-mono text-xs text-muted-foreground">
        Binary file · {head.contentType} · {formatBytes(head.size)}
      </div>
      {hexPeek ? (
        <pre className="max-h-56 overflow-auto rounded bg-background p-2 font-mono text-[10px] leading-snug">
          {hexPeek}
        </pre>
      ) : (
        <Button variant="outline" size="xs" onClick={() => void handleHexPeek()}>
          Peek first 1 KB (Hex)
        </Button>
      )}
    </div>
  );
}

function ImageObjectPreview({
  previewUrl,
  ext,
  objectKey,
  modalTitle,
  fullscreenOpen,
  onFullscreenChange,
}: {
  previewUrl: string;
  ext: string;
  objectKey: string;
  modalTitle: string;
  fullscreenOpen: boolean;
  onFullscreenChange: (open: boolean) => void;
}) {
  const needsProxySvgBlob = ext === "svg" && previewUrl.startsWith("/");

  const [svgState, setSvgState] = useState<{ src: string; blobUrl: string | null }>({
    src: "",
    blobUrl: null,
  });

  useEffect(() => {
    if (!needsProxySvgBlob) return;
    let cancelled = false;
    let createdUrl: string | null = null;

    fetch(previewUrl, { credentials: "include" })
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((buf) => {
        if (cancelled) return;
        const blob = new Blob([buf], { type: "image/svg+xml" });
        createdUrl = URL.createObjectURL(blob);
        setSvgState({ src: previewUrl, blobUrl: createdUrl });
      })
      .catch(() => {
        if (!cancelled) {
          setSvgState({ src: previewUrl, blobUrl: null });
        }
      });

    return () => {
      cancelled = true;

      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [previewUrl, needsProxySvgBlob]);

  const effectiveUrl = needsProxySvgBlob
    ? svgState.src === previewUrl
      ? svgState.blobUrl
      : null
    : previewUrl;

  if (!effectiveUrl) {
    return (
      <div className="flex h-44 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Loading image...
      </div>
    );
  }

  return (
    <>
      <div className="group relative flex items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40 p-2">
        <img
          src={effectiveUrl}
          alt={objectKey}
          onClick={() => onFullscreenChange(true)}
          className="max-h-72 max-w-full cursor-zoom-in rounded object-contain"
        />
        <HintTooltip content="View fullscreen">
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            onClick={() => onFullscreenChange(true)}
            aria-label="View fullscreen"
            className="absolute top-2 right-2 opacity-80 hover:opacity-100"
          >
            <Maximize2 className="h-3 w-3" />
          </Button>
        </HintTooltip>
      </div>

      <FullscreenDialog open={fullscreenOpen} onOpenChange={onFullscreenChange} title={modalTitle}>
        <div className="flex h-full items-center justify-center overflow-auto bg-muted/30 p-4">
          <img
            src={effectiveUrl}
            alt={objectKey}
            className="max-h-full max-w-full rounded object-contain"
          />
        </div>
      </FullscreenDialog>
    </>
  );
}

function tryPrettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function CsvTablePreview({ raw, fullscreen = false }: { raw: string; fullscreen?: boolean }) {
  const parsed = useMemo(
    () =>
      Papa.parse<string[]>(raw, {
        preview: fullscreen ? 500 : 50,
        skipEmptyLines: true,
      }),
    [raw, fullscreen],
  );

  const rows = parsed.data;

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-border p-3 font-mono text-xs text-muted-foreground">
        Empty CSV
      </div>
    );
  }

  const [header, ...body] = rows;

  return (
    <div
      className={`${fullscreen ? "h-full" : "max-h-72"} overflow-auto rounded-lg border border-border`}
    >
      <table className="w-full border-collapse font-mono text-[10.5px]">
        <thead className="sticky top-0 bg-muted">
          <tr>
            {header!.map((cell, i) => (
              <th key={i} className="border-b border-border px-2 py-1.5 text-left font-medium">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rIdx) => (
            <tr key={rIdx} className="border-b border-border/50">
              {row.map((cell, cIdx) => (
                <td key={cIdx} className="px-2 py-1 text-muted-foreground">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
