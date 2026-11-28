import { useState, type DragEvent } from "react";
import { isMoveDrag, readMoveDragKeys } from "@/lib/move-drag";

export type MoveDropHandler = (targetPrefix: string, keys: string[]) => void;

/**
 * Makes a folder row or breadcrumb segment accept rows dragged inside the browser.
 * OS file drags pass through untouched so the page-level upload drop still works.
 */
export function useMoveDropTarget(targetPrefix: string, onMoveDrop: MoveDropHandler | undefined) {
  const [over, setOver] = useState(false);

  if (!onMoveDrop) return { over: false, dropProps: {} };

  const dropProps = {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!isMoveDrag(e.dataTransfer)) return;

      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";

      if (!over) setOver(true);
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;

      setOver(false);
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      if (!isMoveDrag(e.dataTransfer)) return;

      e.preventDefault();
      e.stopPropagation();
      setOver(false);

      const keys = readMoveDragKeys(e.dataTransfer).filter((k) => k !== targetPrefix);

      if (keys.length > 0) onMoveDrop(targetPrefix, keys);
    },
  };

  return { over, dropProps };
}
