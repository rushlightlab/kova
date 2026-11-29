import { useMemo, useState } from "react";
import {
  AudioPreview,
  BinaryPreview,
  FontPreview,
  ImagePreview,
  VideoPreview,
} from "@/components/browser/preview/media-previews";
import { detectPreviewKind, getExt } from "@/components/browser/preview/preview-kind";
import type { PreviewRendererProps } from "@/components/browser/preview/preview-shared";
import { TextPreview } from "@/components/browser/preview/text-preview";
import {
  ArchivePreview,
  DecodedImagePreview,
  DocxPreview,
  Model3dPreview,
  ParquetPreview,
  PdfPreview,
  SpreadsheetPreview,
  SqlitePreview,
} from "@/components/browser/preview/viewer-previews";
import type { ObjectHeadDto } from "@/lib/api";
import { formatBytes } from "@/lib/uploader";

export interface ObjectPreviewProps {
  connectionId: string;
  bucket: string;
  objectKey: string;
  head: ObjectHeadDto;
  /** Latest preview URL; refreshed in the background before it expires. */
  previewUrl: string | null;
  canEdit?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved: () => void;
}

/** Picks the renderer for an object by file extension and Content-Type. */
export function ObjectPreview({
  connectionId,
  bucket,
  objectKey,
  head,
  previewUrl,
  canEdit = true,
  onDirtyChange,
  onSaved,
}: ObjectPreviewProps) {
  const kind = useMemo(
    () => detectPreviewKind(objectKey, head.contentType),
    [objectKey, head.contentType],
  );

  // Renderers that read the whole file keep the first URL, so a background refresh
  // never reloads them; streaming media switch to the fresh URL only if needed.
  const [firstUrl, setFirstUrl] = useState(previewUrl);

  if (!firstUrl && previewUrl) setFirstUrl(previewUrl);

  if (!previewUrl || !firstUrl) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 text-center font-mono text-xs text-muted-foreground">
        Loading preview...
      </div>
    );
  }

  const filename = objectKey.split("/").pop() ?? objectKey;

  const props: PreviewRendererProps = {
    previewUrl: firstUrl,
    objectKey,
    filename,
    ext: getExt(objectKey),
    size: head.size,
    modalTitle: `${filename} · ${formatBytes(head.size)}`,
  };

  switch (kind) {
    case "image":
      return <ImagePreview {...props} />;
    case "heic":
    case "tiff":
      return <DecodedImagePreview {...props} format={kind} />;
    case "video":
      return <VideoPreview {...props} latestUrl={previewUrl} />;
    case "audio":
      return <AudioPreview {...props} latestUrl={previewUrl} />;
    case "pdf":
      return <PdfPreview {...props} />;
    case "archive":
      return <ArchivePreview {...props} />;
    case "spreadsheet":
      return <SpreadsheetPreview {...props} />;
    case "docx":
      return <DocxPreview {...props} />;
    case "parquet":
      return <ParquetPreview {...props} />;
    case "sqlite":
      return <SqlitePreview {...props} />;
    case "model3d":
      return <Model3dPreview {...props} />;
    case "font":
      return <FontPreview {...props} />;
    case "markdown":
    case "csv":
    case "html":
    case "json":
    case "text":
      return (
        <TextPreview
          {...props}
          kind={kind}
          connectionId={connectionId}
          bucket={bucket}
          head={head}
          latestUrl={previewUrl}
          canEdit={canEdit}
          onDirtyChange={onDirtyChange}
          onSaved={onSaved}
        />
      );
    case "binary":
      return <BinaryPreview {...props} contentType={head.contentType} />;
  }
}
