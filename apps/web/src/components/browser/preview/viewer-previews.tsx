import { lazy, Suspense, useState, type ComponentType, type LazyExoticComponent } from "react";
import {
  FullscreenDialog,
  ViewerFallback,
  type PreviewRendererProps,
} from "@/components/browser/preview/preview-shared";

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

interface SizedViewerProps {
  url: string;
  size: number;
  fullscreen?: boolean;
  onExpand?: () => void;
}

/**
 * Inline viewer plus the same viewer in a fullscreen dialog, for the lazily
 * loaded document/data viewers that share the `{ url, size }` contract.
 */
function SizedViewerPreview({
  Viewer,
  loadingLabel,
  previewUrl,
  size,
  modalTitle,
}: {
  Viewer: LazyExoticComponent<ComponentType<SizedViewerProps>>;
  loadingLabel: string;
  previewUrl: string;
  size: number;
  modalTitle: string;
}) {
  const [fullscreenOpen, setFullscreenOpen] = useState(false);

  return (
    <>
      <Suspense fallback={<ViewerFallback label={loadingLabel} />}>
        <Viewer url={previewUrl} size={size} onExpand={() => setFullscreenOpen(true)} />
      </Suspense>
      <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
        <Suspense fallback={<ViewerFallback label={loadingLabel} full />}>
          <Viewer url={previewUrl} size={size} fullscreen />
        </Suspense>
      </FullscreenDialog>
    </>
  );
}

export function ArchivePreview({ previewUrl, size, modalTitle }: PreviewRendererProps) {
  return (
    <SizedViewerPreview
      Viewer={LazyArchiveViewer}
      loadingLabel="Loading archive inspector..."
      previewUrl={previewUrl}
      size={size}
      modalTitle={modalTitle}
    />
  );
}

export function SpreadsheetPreview({ previewUrl, size, modalTitle }: PreviewRendererProps) {
  return (
    <SizedViewerPreview
      Viewer={LazySpreadsheetViewer}
      loadingLabel="Loading spreadsheet viewer..."
      previewUrl={previewUrl}
      size={size}
      modalTitle={modalTitle}
    />
  );
}

export function DocxPreview({ previewUrl, size, modalTitle }: PreviewRendererProps) {
  return (
    <SizedViewerPreview
      Viewer={LazyDocxViewer}
      loadingLabel="Loading document viewer..."
      previewUrl={previewUrl}
      size={size}
      modalTitle={modalTitle}
    />
  );
}

export function ParquetPreview({ previewUrl, size, modalTitle }: PreviewRendererProps) {
  return (
    <SizedViewerPreview
      Viewer={LazyParquetViewer}
      loadingLabel="Loading Parquet viewer..."
      previewUrl={previewUrl}
      size={size}
      modalTitle={modalTitle}
    />
  );
}

export function SqlitePreview({ previewUrl, size, modalTitle }: PreviewRendererProps) {
  return (
    <SizedViewerPreview
      Viewer={LazySqliteViewer}
      loadingLabel="Loading SQLite viewer..."
      previewUrl={previewUrl}
      size={size}
      modalTitle={modalTitle}
    />
  );
}

export function PdfPreview({ previewUrl, filename, modalTitle }: PreviewRendererProps) {
  const [fullscreenOpen, setFullscreenOpen] = useState(false);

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

export function DecodedImagePreview({
  previewUrl,
  objectKey,
  modalTitle,
  format,
}: PreviewRendererProps & { format: "heic" | "tiff" }) {
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const loadingLabel = `Loading ${format.toUpperCase()} decoder...`;

  return (
    <>
      <Suspense fallback={<ViewerFallback label={loadingLabel} />}>
        <LazyDecodedImageViewer
          url={previewUrl}
          format={format}
          alt={objectKey}
          onExpand={() => setFullscreenOpen(true)}
        />
      </Suspense>
      <FullscreenDialog open={fullscreenOpen} onOpenChange={setFullscreenOpen} title={modalTitle}>
        <Suspense fallback={<ViewerFallback label={loadingLabel} full />}>
          <LazyDecodedImageViewer url={previewUrl} format={format} alt={objectKey} fullscreen />
        </Suspense>
      </FullscreenDialog>
    </>
  );
}

export function Model3dPreview({ previewUrl, ext, modalTitle }: PreviewRendererProps) {
  const [fullscreenOpen, setFullscreenOpen] = useState(false);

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
