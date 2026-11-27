import { useEffect, useState } from "react";
import mammoth from "mammoth/mammoth.browser";
import DOMPurify from "dompurify";
import { FileText, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import { formatBytes } from "@/lib/uploader";

const MAX_DOCX_BYTES = 20 * 1024 * 1024;

export default function DocxViewer({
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
  const tooLarge = size > MAX_DOCX_BYTES;

  const [state, setState] = useState<{
    url: string | null;
    html: string | null;
    error: string | null;
  }>({ url: null, html: null, error: null });

  useEffect(() => {
    if (tooLarge) return;
    let cancelled = false;

    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        return res.arrayBuffer();
      })
      .then((arrayBuffer) => mammoth.convertToHtml({ arrayBuffer }))
      .then((result) => {
        if (!cancelled) {
          setState({ url, html: DOMPurify.sanitize(result.value), error: null });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            url,
            html: null,
            error: err instanceof Error ? err.message : "Failed to render DOCX",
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
        Document is {formatBytes(size)} (inline preview is capped at 20 MB).
      </div>
    );
  }

  if (state.url !== url) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Rendering document...
      </div>
    );
  }

  if (state.error || state.html === null) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        {state.error ?? "Unable to preview document"}
      </div>
    );
  }

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-lg border border-border bg-card ${fullscreen ? "h-full" : "max-h-80"}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
        <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          <FileText className="h-3.5 w-3.5 text-foreground" />
          <span>Word Document</span>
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
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <div
          className={`prose prose-sm dark:prose-invert ${fullscreen ? "mx-auto max-w-3xl" : "max-w-none text-xs"}`}
          dangerouslySetInnerHTML={{ __html: state.html }}
        />
      </div>
    </div>
  );
}
