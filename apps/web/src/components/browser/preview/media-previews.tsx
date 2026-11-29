import { useEffect, useState } from "react";
import { Maximize2 } from "lucide-react";
import { toast } from "sonner";
import {
  FullscreenDialog,
  type PreviewRendererProps,
} from "@/components/browser/preview/preview-shared";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import { formatBytes } from "@/lib/uploader";

/**
 * Keeps playing from the URL it started with; if that URL has expired (the media
 * element errors on a later range request), resumes from the refreshed URL at
 * the same position.
 */
function useResumableMediaSrc(initialUrl: string, latestUrl: string) {
  const [src, setSrc] = useState(initialUrl);

  const onError = (e: React.SyntheticEvent<HTMLMediaElement>) => {
    if (latestUrl === src) return;

    const media = e.currentTarget;
    const resumeAt = media.currentTime;
    const wasPlaying = !media.paused;

    setSrc(latestUrl);
    media.addEventListener(
      "loadedmetadata",
      () => {
        media.currentTime = resumeAt;

        if (wasPlaying) void media.play().catch(() => {});
      },
      { once: true },
    );
  };

  return { src, onError };
}

export function VideoPreview({
  previewUrl,
  latestUrl,
}: PreviewRendererProps & { latestUrl: string }) {
  const media = useResumableMediaSrc(previewUrl, latestUrl);

  return (
    <video
      controls
      preload="metadata"
      src={media.src}
      onError={media.onError}
      className="max-h-72 w-full rounded-lg border border-border bg-black"
    />
  );
}

export function AudioPreview({
  previewUrl,
  latestUrl,
}: PreviewRendererProps & { latestUrl: string }) {
  const media = useResumableMediaSrc(previewUrl, latestUrl);

  return (
    <div className="rounded-lg border border-border bg-muted/40 p-3">
      <audio controls src={media.src} onError={media.onError} className="w-full" />
    </div>
  );
}

/** Live specimen via the FontFace API. */
export function FontPreview({ previewUrl }: PreviewRendererProps) {
  const [fontFamily, setFontFamily] = useState<string | null>(null);

  useEffect(() => {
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
  }, [previewUrl]);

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

/**
 * Images, including SVG, always render through `<img>` so embedded scripts never run.
 * Proxied SVGs are re-wrapped as a typed blob because the proxy may not send image/svg+xml.
 */
export function ImagePreview({ previewUrl, ext, objectKey, modalTitle }: PreviewRendererProps) {
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const needsProxySvgBlob = ext === "svg" && previewUrl.startsWith("/");

  const [svgState, setSvgState] = useState<{ src: string; blobUrl: string | null }>({
    src: "",
    blobUrl: null,
  });

  useEffect(() => {
    if (!needsProxySvgBlob) return;

    let cancelled = false;
    let createdUrl: string | null = null;
    const controller = new AbortController();

    fetch(previewUrl, { credentials: "include", signal: controller.signal })
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((buf) => {
        if (cancelled) return;

        const blob = new Blob([buf], { type: "image/svg+xml" });
        createdUrl = URL.createObjectURL(blob);
        setSvgState({ src: previewUrl, blobUrl: createdUrl });
      })
      .catch(() => {
        if (!cancelled) setSvgState({ src: previewUrl, blobUrl: null });
      });

    return () => {
      cancelled = true;
      controller.abort();

      if (createdUrl) URL.revokeObjectURL(createdUrl);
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
          decoding="async"
          onClick={() => setFullscreenOpen(true)}
          className="max-h-72 max-w-full cursor-zoom-in rounded object-contain"
        />
        <HintTooltip content="View fullscreen">
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            onClick={() => setFullscreenOpen(true)}
            aria-label="View fullscreen"
            className="absolute top-2 right-2 opacity-80 hover:opacity-100"
          >
            <Maximize2 className="h-3 w-3" />
          </Button>
        </HintTooltip>
      </div>

      <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
        <div className="flex h-full items-center justify-center overflow-auto bg-muted/30 p-4">
          <img
            src={effectiveUrl}
            alt={objectKey}
            decoding="async"
            className="max-h-full max-w-full rounded object-contain"
          />
        </div>
      </FullscreenDialog>
    </>
  );
}

function formatHexDump(buf: Uint8Array): string {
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

  return lines.join("\n");
}

/** Metadata card for files with no viewer, plus an optional 1 KB hex peek. */
export function BinaryPreview({
  previewUrl,
  size,
  contentType,
}: PreviewRendererProps & { contentType: string }) {
  const [hexPeek, setHexPeek] = useState<string | null>(null);

  const handleHexPeek = async () => {
    try {
      const res = await fetch(previewUrl, { headers: { Range: "bytes=0-1023" } });

      setHexPeek(formatHexDump(new Uint8Array(await res.arrayBuffer())));
    } catch {
      toast.error("Hex peek failed");
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3.5">
      <div className="font-mono text-xs text-muted-foreground">
        Binary file · {contentType} · {formatBytes(size)}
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
