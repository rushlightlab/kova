import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Maximize2,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

// Bundle worker locally with Vite (works 100% offline / air-gapped)
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

export interface PdfViewerProps {
  url: string;
  filename: string;
  fullscreen?: boolean;
  onExpand?: () => void;
}

function isSameOriginUrl(rawUrl: string): boolean {
  if (rawUrl.startsWith("/")) return true;

  try {
    return new URL(rawUrl, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

function buildDownloadUrl(rawUrl: string): string {
  if (!rawUrl.startsWith("/api/objects/proxy")) return rawUrl;

  return rawUrl.includes("download=")
    ? rawUrl
    : `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}download=1`;
}

export default function PdfViewer({ url, filename, fullscreen = false, onExpand }: PdfViewerProps) {
  const [docState, setDocState] = useState<{
    url: string | null;
    doc: PDFDocumentProxy | null;
    numPages: number;
    fallbackIframe: boolean;
  }>({ url: null, doc: null, numPages: 0, fallbackIframe: false });

  const [pageState, setPageState] = useState<{ url: string; page: number }>({ url, page: 1 });
  const [scale, setScale] = useState(fullscreen ? 1.25 : 0.85);
  const [rotation, setRotation] = useState(0);
  const [fitWidth, setFitWidth] = useState(true);
  const [scrollMode, setScrollMode] = useState<"single" | "all">(fullscreen ? "all" : "single");
  const containerRef = useRef<HTMLDivElement>(null);

  const loading = docState.url !== url;
  const pdfDoc = docState.url === url ? docState.doc : null;
  const numPages = docState.url === url ? docState.numPages : 0;
  const fallbackIframe = docState.url === url ? docState.fallbackIframe : false;
  const pageNum = pageState.url === url ? pageState.page : 1;

  const setPageNum = useCallback(
    (next: number | ((prev: number) => number)) => {
      setPageState((prev) => {
        const base = prev.url === url ? prev.page : 1;
        const page = next instanceof Function ? next(base) : next;

        return { url, page };
      });
    },
    [url],
  );

  useEffect(() => {
    let cancelled = false;

    const loadingTask = pdfjsLib.getDocument({
      url,
      withCredentials: url.startsWith("/"),
    });

    loadingTask.promise
      .then((doc) => {
        if (cancelled) {
          void loadingTask.destroy();

          return;
        }

        setDocState({ url, doc, numPages: doc.numPages, fallbackIframe: false });
      })
      .catch(() => {
        if (!cancelled) {
          // If direct S3 URL lacks CORS for XHR/fetch, fall back cleanly to native iframe
          setDocState({ url, doc: null, numPages: 0, fallbackIframe: true });
        }
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [url]);

  // Keyboard navigation in fullscreen mode
  useEffect(() => {
    if (!fullscreen || scrollMode !== "single" || numPages <= 1) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        setPageNum((p) => Math.max(1, p - 1));
      } else if (e.key === "ArrowRight") {
        setPageNum((p) => Math.min(numPages, p + 1));
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen, scrollMode, numPages, setPageNum]);

  if (fallbackIframe) {
    if (isSameOriginUrl(url)) {
      const downloadUrl = buildDownloadUrl(url);

      return (
        <div className="flex h-56 flex-col items-center justify-center gap-3 rounded-lg border border-border bg-muted/40 p-5 text-center">
          <div className="font-display text-xs font-bold text-foreground">
            Inline PDF preview unavailable
          </div>
          <p className="max-w-xs font-mono text-[10.5px] text-muted-foreground">
            This file could not be parsed as a valid PDF by PDF.js. Download it directly to inspect
            it safely outside Kova.
          </p>
          <a
            href={downloadUrl}
            download={filename}
            className="inline-flex items-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 font-mono text-xs text-foreground hover:border-primary hover:text-primary"
          >
            <span>Download file</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      );
    }

    return (
      <div className="flex h-full flex-col gap-2">
        <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
          <span>Native PDF viewer (enable Proxy or CORS for PDF.js controls)</span>
          <div className="flex items-center gap-2">
            {onExpand && !fullscreen && (
              <button
                type="button"
                onClick={onExpand}
                className="inline-flex items-center gap-1 text-foreground hover:text-primary"
              >
                <Maximize2 className="h-3 w-3" />
                <span>Fullscreen</span>
              </button>
            )}
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-primary hover:underline"
            >
              <span>New tab</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
        <iframe
          src={url}
          title={filename}
          className={cn(
            "w-full rounded-lg border border-border bg-white",
            fullscreen ? "flex-1" : "h-96",
          )}
        />
      </div>
    );
  }

  const pagesToRender =
    scrollMode === "all"
      ? Array.from({ length: Math.min(numPages, 50) }, (_, i) => i + 1)
      : [pageNum];

  return (
    <div
      className={cn(
        "flex w-full max-w-full min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-muted/40",
        fullscreen ? "h-full" : "h-[440px]",
      )}
    >
      {/* Architectural PDF Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border bg-card px-2.5 py-1.5 font-mono text-[10.5px]">
        <div className="flex items-center gap-1">
          {scrollMode === "single" && numPages > 1 && (
            <>
              <HintTooltip content="Previous page" wrapDisabled={pageNum <= 1}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={pageNum <= 1}
                  onClick={() => setPageNum((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </Button>
              </HintTooltip>
              <span className="px-1 text-muted-foreground">
                {pageNum} / {numPages}
              </span>
              <HintTooltip content="Next page" wrapDisabled={pageNum >= numPages}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={pageNum >= numPages}
                  onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
                  aria-label="Next page"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </HintTooltip>
            </>
          )}
          {scrollMode === "all" && numPages > 0 && (
            <span className="px-1 text-muted-foreground">
              {numPages} {numPages === 1 ? "page" : "pages"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <HintTooltip content="Zoom out">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => {
                setFitWidth(false);
                setScale((s) => Math.max(0.4, Number((s - 0.15).toFixed(2))));
              }}
              aria-label="Zoom out"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>
          <HintTooltip content="Toggle fit width">
            <button
              type="button"
              onClick={() => setFitWidth((v) => !v)}
              className={cn(
                "rounded px-1.5 py-0.5 text-[10px] transition-colors",
                fitWidth
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {fitWidth ? "Fit" : `${Math.round(scale * 100)}%`}
            </button>
          </HintTooltip>
          <HintTooltip content="Zoom in">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => {
                setFitWidth(false);
                setScale((s) => Math.min(3, Number((s + 0.15).toFixed(2))));
              }}
              aria-label="Zoom in"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>
          <HintTooltip content="Rotate 90°">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => setRotation((r) => (r + 90) % 360)}
              aria-label="Rotate 90°"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>

          {numPages > 1 && (
            <HintTooltip content="Toggle single page / continuous scroll">
              <button
                type="button"
                onClick={() => setScrollMode((m) => (m === "single" ? "all" : "single"))}
                className="rounded border border-input bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
              >
                {scrollMode === "single" ? "1p" : "All"}
              </button>
            </HintTooltip>
          )}

          {onExpand && !fullscreen && (
            <HintTooltip content="Open fullscreen in Kova">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={onExpand}
                aria-label="Open fullscreen in Kova"
              >
                <Maximize2 className="h-3.5 w-3.5 text-primary" />
              </Button>
            </HintTooltip>
          )}
          <HintTooltip content="Open in new tab">
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              aria-label="Open in new tab"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              <ExternalLink className="h-3 w-3" />
            </a>
          </HintTooltip>
        </div>
      </div>

      {/* Rendered PDF Canvas Area */}
      <div
        ref={containerRef}
        className={cn(
          "min-h-0 min-w-0 flex-1 p-3",
          fitWidth
            ? !fullscreen && scrollMode === "single"
              ? "overflow-hidden flex items-center justify-center"
              : "overflow-y-auto overflow-x-hidden"
            : "overflow-auto",
        )}
      >
        {loading ? (
          <div className="flex h-full items-center justify-center font-mono text-xs text-muted-foreground">
            Rendering PDF...
          </div>
        ) : pdfDoc ? (
          <div
            className={cn(
              "flex flex-col items-center gap-3",
              fitWidth ? "w-full" : "w-max min-w-full",
            )}
          >
            {pagesToRender.map((p) => (
              <PdfCanvasPage
                key={`${p}-${rotation}-${fitWidth}-${scale}-${fullscreen}`}
                doc={pdfDoc}
                pageNumber={p}
                scale={scale}
                rotation={rotation}
                fitWidth={fitWidth}
                fitContain={fitWidth && !fullscreen && scrollMode === "single"}
                containerRef={containerRef}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PdfCanvasPage({
  doc,
  pageNumber,
  scale,
  rotation,
  fitWidth,
  fitContain,
  containerRef,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation: number;
  fitWidth: boolean;
  fitContain: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    doc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled || !canvasRef.current) return;
        const baseViewport = page.getViewport({ scale: 1, rotation });
        let effectiveScale = scale;

        if (fitWidth && containerRef.current) {
          const availW = Math.max(containerRef.current.clientWidth - 36, 180);
          const availH = Math.max(containerRef.current.clientHeight - 28, 180);
          const widthScale = availW / baseViewport.width;
          effectiveScale = fitContain
            ? Math.min(widthScale, availH / baseViewport.height)
            : widthScale;
        }

        const viewport = page.getViewport({ scale: effectiveScale, rotation });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const canvas = canvasRef.current;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext("2d");

        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
        });

        return renderTask.promise;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNumber, scale, rotation, fitWidth, fitContain, containerRef]);

  return <canvas ref={canvasRef} className="rounded border border-border bg-white shadow-sm" />;
}
