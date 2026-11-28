import { useEffect, useRef } from "react";

export interface BrowserShortcutHandlers {
  onToggleCommandPalette: () => void;
  onFocusFilter: () => void;
  /** Returns true when it navigated up (so the key press is consumed). */
  onGoUp: () => boolean;
}

/**
 * Global browser shortcuts: ⌘/Ctrl+K toggles the palette, `/` focuses the filter,
 * Backspace goes up a folder.
 */
export function useBrowserShortcuts(handlers: BrowserShortcutHandlers): void {
  const handlersRef = useRef(handlers);

  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const current = handlersRef.current;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        current.onToggleCommandPalette();

        return;
      }

      const tag = e.target instanceof HTMLElement ? e.target.tagName : undefined;

      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if (e.key === "/") {
        e.preventDefault();
        current.onFocusFilter();
      } else if (e.key === "Backspace") {
        if (current.onGoUp()) e.preventDefault();
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
