import type { ReactNode } from "react";
import { HintTooltip } from "@/components/ui/tooltip";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

export interface InspectorPanelProps {
  /** Docked beside the list (desktop) or in a drawer (tablet and phone). */
  docked: boolean;
  /** Phone: the drawer becomes a bottom sheet. */
  mobile?: boolean;
  objectKey: string;
  width: number;
  resizing: boolean;
  onStartResize: (clientX: number) => void;
  onResetWidth: () => void;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Hosts the one inspector element in either layout, so desktop and drawer
 * modes can never drift apart.
 */
export function InspectorPanel({
  docked,
  mobile = false,
  objectKey,
  width,
  resizing,
  onStartResize,
  onResetWidth,
  onClose,
  children,
}: InspectorPanelProps) {
  if (!docked) {
    return (
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <SheetContent
          side={mobile ? "bottom" : "right"}
          showCloseButton={false}
          className={
            mobile ? "h-[88dvh] gap-0 overflow-hidden rounded-t-2xl p-0" : "w-full p-0 sm:max-w-md"
          }
        >
          {mobile && (
            <div className="flex shrink-0 justify-center pt-2" aria-hidden>
              <div className="h-1 w-10 rounded-full bg-border" />
            </div>
          )}
          <SheetHeader className="sr-only">
            <SheetTitle>Object inspector</SheetTitle>
            <SheetDescription>Preview and edit metadata for {objectKey}</SheetDescription>
          </SheetHeader>
          {children}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <>
      <HintTooltip content="Drag to resize · Double-click to reset" side="left">
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize inspector panel"
          onPointerDown={(e) => {
            e.preventDefault();
            onStartResize(e.clientX);
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            onStartResize(e.clientX);
          }}
          onDoubleClick={onResetWidth}
          className={cn(
            "group relative z-20 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-l border-border bg-transparent transition-colors hover:bg-primary/25",
            resizing && "bg-primary/30",
          )}
        >
          <div
            className={cn(
              "h-8 w-0.5 rounded-full bg-border transition-colors group-hover:bg-primary",
              resizing && "bg-primary",
            )}
          />
        </div>
      </HintTooltip>
      <aside
        style={{ width: `${width}px` }}
        className={cn(
          "relative h-full shrink-0 overflow-hidden bg-background",
          resizing && "pointer-events-none select-none",
        )}
      >
        {children}
      </aside>
    </>
  );
}
