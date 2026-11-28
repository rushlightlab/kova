import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileTypeIcon } from "@/components/browser/file-icon";
import type { BrowserItemRow } from "@/components/browser/row-types";
import type { ConnectionDto } from "@/lib/api";
import { extOf } from "@/lib/browser-rows";
import { previewUrlQueryOptions } from "@/lib/queries";

/** Grid card height when cards carry a preview area. */
export const GRID_THUMB_CARD_HEIGHT = 196;

const THUMBNAIL_EXTS = new Set(["png", "jpg", "jpeg", "webp", "avif", "gif", "svg", "bmp", "ico"]);

/** Skip thumbnails for very large images; the full file would be downloaded. */
const MAX_THUMBNAIL_BYTES = 15 * 1024 * 1024;

export function hasThumbnail(item: BrowserItemRow): boolean {
  return (
    item.kind === "file" &&
    THUMBNAIL_EXTS.has(extOf(item.key)) &&
    (item.size ?? 0) <= MAX_THUMBNAIL_BYTES
  );
}

/** True once the element has scrolled near the viewport (stays true afterwards). */
function useNearViewport<T extends Element>() {
  const ref = useRef<T>(null);
  // Without IntersectionObserver (old browsers, tests) load right away.
  const [seen, setSeen] = useState(() => !("IntersectionObserver" in window));

  useEffect(() => {
    const el = ref.current;

    if (!el || seen) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );

    observer.observe(el);

    return () => observer.disconnect();
  }, [seen]);

  return { ref, seen };
}

/**
 * Preview area of a grid card. Images load lazily from a short-lived preview URL
 * once the card nears the viewport; SVGs only ever render through `<img>`.
 * Other files show their type icon.
 */
export function GridThumbnail({
  connection,
  bucket,
  item,
}: {
  connection: ConnectionDto;
  bucket: string;
  item: BrowserItemRow;
}) {
  const wantsImage = hasThumbnail(item);
  const { ref, seen } = useNearViewport<HTMLDivElement>();
  const [failed, setFailed] = useState(false);

  const urlQuery = useQuery({
    ...previewUrlQueryOptions(connection, bucket, item.key),
    enabled: wantsImage && seen && !failed,
  });

  const url = urlQuery.data?.url;

  return (
    <div
      ref={ref}
      className="flex h-full w-full items-center justify-center bg-muted/50 bg-[repeating-linear-gradient(45deg,transparent_0_8px,color-mix(in_srgb,var(--border)_35%,transparent)_8px_16px)]"
    >
      {wantsImage && url && !failed ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : wantsImage && !failed ? (
        <div className="h-full w-full animate-pulse bg-muted" aria-hidden />
      ) : (
        <FileTypeIcon filename={item.name} size="md" />
      )}
    </div>
  );
}
