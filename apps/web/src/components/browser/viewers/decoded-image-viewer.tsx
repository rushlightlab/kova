import { useEffect, useState } from "react";
import { Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";

export default function DecodedImageViewer({
  url,
  format,
  alt,
  fullscreen = false,
  onExpand,
}: {
  url: string;
  format: "heic" | "tiff";
  alt: string;
  fullscreen?: boolean;
  onExpand?: () => void;
}) {
  const loadKey = `${url}::${format}`;

  const [state, setState] = useState<{
    key: string | null;
    src: string | null;
    error: string | null;
  }>({ key: null, src: null, error: null });

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    const controller = new AbortController();

    async function decode() {
      const res = await fetch(url, { signal: controller.signal });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      if (format === "heic") {
        const { default: heic2any } = await import("heic2any");
        const blob = await res.blob();
        const converted = await heic2any({ blob, toType: "image/png" });
        const outBlob = Array.isArray(converted) ? converted[0]! : converted;
        objectUrl = URL.createObjectURL(outBlob);

        if (!cancelled) setState({ key: loadKey, src: objectUrl, error: null });
      } else {
        const { default: UTIF } = await import("utif2");
        const buf = await res.arrayBuffer();
        const ifds = UTIF.decode(buf);

        if (ifds.length === 0) throw new Error("Empty TIFF image");
        UTIF.decodeImage(buf, ifds[0]!);
        const rgba = UTIF.toRGBA8(ifds[0]!);
        const canvas = document.createElement("canvas");
        canvas.width = ifds[0]!.width;
        canvas.height = ifds[0]!.height;
        const ctx = canvas.getContext("2d");

        if (!ctx) throw new Error("Canvas context unavailable");
        const imgData = ctx.createImageData(canvas.width, canvas.height);
        imgData.data.set(rgba);
        ctx.putImageData(imgData, 0, 0);
        const dataUrl = canvas.toDataURL("image/png");

        if (!cancelled) setState({ key: loadKey, src: dataUrl, error: null });
      }
    }

    decode().catch((err) => {
      if (!cancelled) {
        setState({
          key: loadKey,
          src: null,
          error:
            err instanceof Error ? err.message : `Failed to decode ${format.toUpperCase()} image`,
        });
      }
    });

    return () => {
      cancelled = true;
      controller.abort();

      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, format, loadKey]);

  if (state.key !== loadKey) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Decoding {format.toUpperCase()} image...
      </div>
    );
  }

  if (state.error || !state.src) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        {state.error ?? `Unable to decode ${format.toUpperCase()} image`}
      </div>
    );
  }

  return (
    <div
      className={`group relative flex items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40 p-2 ${
        fullscreen ? "h-full" : ""
      }`}
    >
      <img
        src={state.src}
        alt={alt}
        decoding="async"
        onClick={() => !fullscreen && onExpand?.()}
        className={`${
          fullscreen ? "max-h-full" : "max-h-72 cursor-zoom-in"
        } max-w-full rounded object-contain`}
      />
      {!fullscreen && onExpand && (
        <HintTooltip content="View fullscreen">
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            onClick={onExpand}
            aria-label="View fullscreen"
            className="absolute top-2 right-2 opacity-80 hover:opacity-100"
          >
            <Maximize2 className="h-3 w-3" />
          </Button>
        </HintTooltip>
      )}
    </div>
  );
}
