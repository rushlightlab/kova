import { useCallback, useState } from "react";
import { readStorageItem, writeStorageItem } from "@/lib/storage";

const INSPECTOR_WIDTH_STORAGE_KEY = "kova:inspector-width";

export const DEFAULT_INSPECTOR_WIDTH = 420;

function readSavedWidth(): number {
  const saved = Number(readStorageItem(INSPECTOR_WIDTH_STORAGE_KEY));

  return Number.isFinite(saved) && saved >= 300 && saved <= 900 ? saved : DEFAULT_INSPECTOR_WIDTH;
}

/** Drag-to-resize state for the docked inspector, persisted per browser. */
export function useInspectorResize() {
  const [width, setWidth] = useState<number>(readSavedWidth);
  const [resizing, setResizing] = useState(false);

  const startResize = useCallback(
    (startX: number) => {
      setResizing(true);
      const startWidth = width;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      let latestWidth = startWidth;

      const updateWidth = (clientX: number) => {
        const maxWidth = Math.max(360, Math.min(880, Math.floor(window.innerWidth * 0.65)));
        latestWidth = Math.max(300, Math.min(maxWidth, startWidth + (startX - clientX)));
        setWidth(latestWidth);
      };

      const onPointerMove = (ev: PointerEvent) => updateWidth(ev.clientX);
      const onMouseMove = (ev: MouseEvent) => updateWidth(ev.clientX);

      const onEnd = () => {
        setResizing(false);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("mouseup", onEnd);
        writeStorageItem(INSPECTOR_WIDTH_STORAGE_KEY, String(Math.round(latestWidth)));
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("mouseup", onEnd);
    },
    [width],
  );

  const resetWidth = useCallback(() => {
    setWidth(DEFAULT_INSPECTOR_WIDTH);
    writeStorageItem(INSPECTOR_WIDTH_STORAGE_KEY, String(DEFAULT_INSPECTOR_WIDTH));
  }, []);

  return { width, resizing, startResize, resetWidth };
}
