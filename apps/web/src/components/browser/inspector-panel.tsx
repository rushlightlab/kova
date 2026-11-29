import { useEffect, useState, type ReactNode } from "react";
import { HintTooltip } from "@/components/ui/tooltip";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

/** Open/close slide for the docked panel; matches the drawer's feel without dragging on. */
export const INSPECTOR_SLIDE_MS = 220;

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

export interface InspectorPanelProps {
  /** Whether a file is being inspected. The panel stays mounted to animate closing. */
  open: boolean;
  /** Docked beside the list (desktop) or in a drawer (tablet and phone). */
  docked: boolean;
  /**
   * How the docked panel opens and closes. `resize` animates its width so the list narrows
   * with it (cheap for text rows). `overlay` gives the list its final width at once and slides
   * the panel over it, so heavier layouts (grid cards, thumbnails) re-layout only once.
   */
  motion?: "resize" | "overlay";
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
  open,
  docked,
  motion = "resize",
  mobile = false,
  objectKey,
  width,
  resizing,
  onStartResize,
  onResetWidth,
  onClose,
  children,
}: InspectorPanelProps) {
  // Keeps the last inspector on screen while the panel slides or fades shut.
  const [kept, setKept] = useState<{ content: ReactNode; key: string } | null>(() =>
    open ? { content: children, key: objectKey } : null,
  );

  if (open && (kept?.content !== children || kept?.key !== objectKey)) {
    setKept({ content: children, key: objectKey });
  }

  useEffect(() => {
    if (open) return;

    const timer = window.setTimeout(
      () => setKept(null),
      prefersReducedMotion() ? 0 : INSPECTOR_SLIDE_MS + 80,
    );

    return () => window.clearTimeout(timer);
  }, [open]);

  const content = open ? children : kept?.content;
  const shownKey = open ? objectKey : (kept?.key ?? objectKey);

  if (!docked) {
    return (
      <Sheet
        open={open}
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
            <SheetDescription>Preview and edit metadata for {shownKey}</SheetDescription>
          </SheetHeader>
          {content}
        </SheetContent>
      </Sheet>
    );
  }

  const overlay = motion === "overlay";

  // The outer box reserves the panel's space in the layout; the panel inside keeps its full
  // width, anchored to the right edge, so its contents never reflow while it moves.
  //  - resize: the box's width animates and clips the panel as it grows or shrinks.
  //  - overlay: the box jumps to its final width and the panel slides over the list.
  return (
    <div
      inert={!open}
      style={{ width: open ? `${width + 6}px` : "0px" }}
      className={cn(
        "relative z-10 h-full shrink-0",
        overlay
          ? "overflow-visible"
          : "overflow-hidden transition-[width] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
        resizing && "transition-none",
      )}
    >
      <div
        style={{ width: `${width + 6}px` }}
        className={cn(
          "absolute inset-y-0 right-0 flex bg-background duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          overlay ? "transition-[translate,opacity]" : "transition-opacity",
          open ? "opacity-100" : "opacity-0",
          overlay && (open ? "translate-x-0" : "translate-x-full"),
        )}
      >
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
              "group/handle relative z-20 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-l border-border bg-transparent transition-colors hover:bg-primary/25",
              resizing && "bg-primary/30",
            )}
          >
            <div
              className={cn(
                "h-8 w-0.5 rounded-full bg-border transition-colors group-hover/handle:bg-primary",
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
          {content}
        </aside>
      </div>
    </div>
  );
}
