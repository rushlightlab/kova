import { lazy, memo, Suspense, useEffect, useMemo, useState } from "react";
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
import { MAX_AUTO_TEXT_BYTES, type PreviewKind } from "@/components/browser/preview/preview-kind";
import {
  FullscreenDialog,
  type PreviewRendererProps,
} from "@/components/browser/preview/preview-shared";
import { JsonTreeViewer } from "@/components/browser/viewers/json-tree-viewer";
import { Button } from "@/components/ui/button";
import { ShortcutKbd } from "@/components/ui/kbd";
import { HintTooltip } from "@/components/ui/tooltip";
import { ApiError, objectsApi, type ObjectHeadDto } from "@/lib/api";
import { formatBytes } from "@/lib/uploader";

const LazyMarkdownPreview = lazy(() =>
  import("@/components/browser/markdown-preview").then((m) => ({ default: m.MarkdownPreview })),
);

const LazyCsvTablePreview = lazy(() => import("@/components/browser/viewers/csv-viewer"));
const LazyCodeEditor = lazy(() => import("@/components/browser/editor/code-editor"));
const LazyDiffView = lazy(() => import("@/components/browser/editor/diff-view"));

type TextKind = Extract<PreviewKind, "markdown" | "csv" | "html" | "json" | "text">;

export interface TextPreviewProps extends PreviewRendererProps {
  kind: TextKind;
  connectionId: string;
  bucket: string;
  head: ObjectHeadDto;
  /** Freshest preview URL, used to re-read the stored version after a conflict. */
  latestUrl: string;
  canEdit: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved: () => void;
}

function PreviewLoading({ label }: { label: string }) {
  return (
    <div className="flex h-32 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
      {label}
    </div>
  );
}

const segmentBtnClass = (active: boolean) =>
  `inline-flex h-6 items-center gap-1.5 rounded-sm px-2.5 font-sans text-xs font-medium transition-colors ${
    active
      ? "bg-background text-foreground shadow-xs"
      : "text-muted-foreground hover:text-foreground"
  }`;

const editorClass =
  "w-full rounded-lg border border-input bg-muted/30 font-mono text-xs leading-relaxed outline-none focus:border-ring";

/** Text, code, Markdown, CSV, HTML and JSON preview with in-place editing. */
export function TextPreview({
  kind,
  previewUrl,
  ext,
  filename,
  modalTitle,
  connectionId,
  bucket,
  objectKey,
  head,
  latestUrl,
  canEdit: hasEditPermission,
  onDirtyChange,
  onSaved,
}: TextPreviewProps) {
  const [loadedText, setLoadedText] = useState<{ url: string | null; content: string | null }>({
    url: null,
    content: null,
  });

  const [draft, setDraft] = useState<string>("");
  const [isEditing, setIsEditing] = useState(false);
  const [fullscreenSplit, setFullscreenSplit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [compareTheirs, setCompareTheirs] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const [peekingRange, setPeekingRange] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [jsonMode, setJsonMode] = useState<"tree" | "raw">("tree");
  const [htmlMode, setHtmlMode] = useState<"rendered" | "source">("rendered");
  const shouldAutoLoadText = kind === "csv" || head.size <= MAX_AUTO_TEXT_BYTES;
  const textContent = loadedText.url === previewUrl ? loadedText.content : null;
  const loadingText = shouldAutoLoadText && loadedText.url !== previewUrl;
  const hasUnsavedChanges = isEditing && textContent !== null && draft !== textContent;

  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges);
  }, [hasUnsavedChanges, onDirtyChange]);

  // Load text/CSV/JSON/HTML/Markdown (respecting 2 MB cap; CSV uses 1 MB Range peek)
  useEffect(() => {
    if (!shouldAutoLoadText) return;

    let cancelled = false;
    const controller = new AbortController();

    const headers: HeadersInit =
      kind === "csv" && head.size > 1024 * 1024 ? { Range: "bytes=0-1048575" } : {};

    fetch(previewUrl, { headers, signal: controller.signal })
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
      controller.abort();
    };
  }, [previewUrl, shouldAutoLoadText, kind, head.size]);

  const handlePeek256Kb = async () => {
    setPeekingRange(true);

    try {
      const res = await fetch(previewUrl, { headers: { Range: "bytes=0-262143" } });
      const txt = await res.text();
      setLoadedText({ url: previewUrl, content: txt });
      setDraft(txt);
    } catch {
      toast.error("Failed to fetch range preview");
    } finally {
      setPeekingRange(false);
    }
  };

  /** Saves the draft; `force` skips the ETag check (Overwrite after a conflict). */
  const handleSave = async (force = false) => {
    setSaving(true);
    setConflictError(null);

    try {
      await objectsApi.saveContent({
        connectionId,
        bucket,
        key: objectKey,
        content: draft,
        contentType: head.contentType || "text/plain; charset=utf-8",
        ifMatch: force ? null : head.etag,
      });
      setLoadedText({ url: previewUrl, content: draft });

      if (!fullscreenSplit) setIsEditing(false);

      toast.success("Saved changes");
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 412 || err.code === "ETAG_CONFLICT")) {
        setConflictError(err.message);
      } else {
        toast.error(err instanceof ApiError ? err.message : "Save failed");
      }
    } finally {
      setSaving(false);
    }
  };

  /** Re-reads the version stored in the bucket, bypassing the HTTP cache. */
  const fetchTheirs = async (): Promise<string | null> => {
    setResolving(true);

    try {
      const res = await fetch(latestUrl, { cache: "no-store" });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      return await res.text();
    } catch {
      toast.error("Could not load the stored version of this file");

      return null;
    } finally {
      setResolving(false);
    }
  };

  const handleCompare = async () => {
    const theirs = await fetchTheirs();

    if (theirs !== null) setCompareTheirs(theirs);
  };

  const handleReloadTheirs = async () => {
    const theirs = await fetchTheirs();

    if (theirs === null) return;

    setLoadedText({ url: previewUrl, content: theirs });
    setDraft(theirs);
    setConflictError(null);
    setCompareTheirs(null);
    toast.success("Loaded the latest version");
    // Refresh HEAD so the next save checks against the version just loaded.
    onSaved();
  };

  // Cmd/Ctrl+S shortcut while editing (the editor handles it itself when focused)
  useEffect(() => {
    if (!isEditing) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  });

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

  const canEdit = hasEditPermission && head.size <= MAX_AUTO_TEXT_BYTES;
  const canSplit = canEdit && (kind === "markdown" || kind === "html");

  const renderTextPreview = (expanded: boolean, sourceOverride?: string) => {
    const activeText = sourceOverride ?? textContent;

    if (kind === "markdown") {
      return (
        <Suspense fallback={<PreviewLoading label="Loading preview..." />}>
          <LazyMarkdownPreview content={activeText} isMdx={ext === "mdx"} expanded={expanded} />
        </Suspense>
      );
    }

    if (kind === "csv") {
      return (
        <Suspense fallback={<PreviewLoading label="Parsing CSV..." />}>
          <LazyCsvTablePreview raw={activeText} fullscreen={expanded} />
        </Suspense>
      );
    }

    if (kind === "html" && htmlMode === "rendered") {
      return (
        <iframe
          title={filename}
          sandbox=""
          srcDoc={activeText}
          className={`w-full rounded-lg border border-border bg-white ${expanded ? "h-full" : "h-72"}`}
        />
      );
    }

    if (kind === "json" && jsonMode === "tree") {
      return <JsonTreeViewer raw={activeText} fullscreen={expanded} />;
    }

    if (kind === "json") return <PrettyJsonPreview raw={activeText} expanded={expanded} />;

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

  const viewToggles = !isEditing && (
    <>
      {kind === "json" && (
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
      {kind === "html" && (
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
    </>
  );

  const saveButton = isEditing && (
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
  );

  const modeTabs = (withSplit: boolean) => (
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
          aria-selected={isEditing && !(withSplit && fullscreenSplit)}
          onClick={() => {
            setIsEditing(true);
            setFullscreenSplit(false);
          }}
          className={segmentBtnClass(isEditing && !(withSplit && fullscreenSplit))}
        >
          <FileCode2 className="h-3.5 w-3.5" />
          <span>Edit</span>
        </button>
      )}
      {withSplit && canSplit && (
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
  );

  const conflictBanner = conflictError && (
    <div
      role="alert"
      className="flex shrink-0 flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 font-mono text-[11px] text-destructive"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>Someone else changed this file since you opened it (ETag doesn't match).</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          variant="outline"
          size="xs"
          disabled={resolving}
          onClick={() => void handleCompare()}
        >
          Compare
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={resolving}
          onClick={() => void handleReloadTheirs()}
        >
          Reload theirs
        </Button>
        <Button
          variant="destructive"
          size="xs"
          disabled={saving || resolving}
          onClick={() => void handleSave(true)}
        >
          Overwrite
        </Button>
      </div>
    </div>
  );

  const editor = (className: string) => (
    <Suspense
      fallback={
        <div
          className={`${editorClass} ${className} flex items-center justify-center text-muted-foreground`}
        >
          Loading editor...
        </div>
      }
    >
      <LazyCodeEditor
        value={draft}
        onChange={setDraft}
        ext={ext}
        onSave={() => void handleSave()}
        className={className}
      />
    </Suspense>
  );

  const compareDialog = (
    <FullscreenDialog
      open={compareTheirs !== null}
      onOpenChange={(open) => {
        if (!open) setCompareTheirs(null);
      }}
      title={`Compare · ${filename}`}
      headerActions={
        <>
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            disabled={resolving}
            onClick={() => void handleReloadTheirs()}
          >
            Reload theirs
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-7 text-xs"
            disabled={saving}
            onClick={() => {
              setCompareTheirs(null);
              void handleSave(true);
            }}
          >
            Overwrite with mine
          </Button>
        </>
      }
    >
      <Suspense fallback={<PreviewLoading label="Loading diff..." />}>
        <LazyDiffView theirs={compareTheirs ?? ""} yours={draft} ext={ext} />
      </Suspense>
    </FullscreenDialog>
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {modeTabs(false)}
          {viewToggles}
        </div>
        <div className="flex items-center gap-1.5">
          {saveButton}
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
        headerActions={
          <>
            {modeTabs(true)}
            {viewToggles}
            {saveButton}
          </>
        }
      >
        <div className="flex h-full flex-col gap-2">
          {conflictBanner}
          {isEditing && fullscreenSplit && canSplit ? (
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-2">
              {editor("h-full min-h-0")}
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
              {isEditing ? editor("h-full min-h-0") : renderTextPreview(true)}
            </div>
          )}
        </div>
      </FullscreenDialog>

      {conflictBanner}
      {compareDialog}

      {isEditing ? editor("h-72") : renderTextPreview(false)}
    </div>
  );
}

const PrettyJsonPreview = memo(function PrettyJsonPreview({
  raw,
  expanded,
}: {
  raw: string;
  expanded: boolean;
}) {
  const formatted = useMemo(() => tryPrettyJson(raw), [raw]);

  return (
    <pre
      className={`${
        expanded ? "" : "max-h-72 rounded-lg border border-border bg-muted/40 p-3"
      } overflow-auto font-mono text-[11px] leading-relaxed`}
    >
      {formatted}
    </pre>
  );
});

function tryPrettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
