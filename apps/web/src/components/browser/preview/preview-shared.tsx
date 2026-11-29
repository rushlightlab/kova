import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function ViewerFallback({ label, full = false }: { label: string; full?: boolean }) {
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

export function FullscreenDialog({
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

/** Props every preview renderer receives from the dispatcher. */
export interface PreviewRendererProps {
  previewUrl: string;
  objectKey: string;
  filename: string;
  ext: string;
  size: number;
  /** "name · size" title for the fullscreen dialog. */
  modalTitle: string;
}
