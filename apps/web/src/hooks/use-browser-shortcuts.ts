import { useEffect, useRef } from "react";
import { shouldIgnoreGlobalKeys } from "@/lib/keyboard";

export interface BrowserShortcutHandlers {
  onToggleCommandPalette: () => void;
  onFocusFilter: () => void;
  /** Returns true when it navigated up (so the key press is consumed). */
  onGoUp: () => boolean;
  /** Arrow keys: move the focused row (`vertical` is ↑/↓, otherwise ←/→). */
  onMoveFocus?: (delta: number, vertical: boolean) => void;
  /** Enter: open the focused folder or file. */
  onOpenFocused?: () => void;
  /** Space: quick look at the focused file. */
  onQuickLook?: () => void;
  /** ⌘/Ctrl+A: select every visible row. */
  onSelectAll?: () => void;
  /** Escape: clear the selection. */
  onEscape?: () => void;
}

const ARROWS = new Map<string, { delta: number; vertical: boolean }>(
  Object.entries({
    ArrowDown: { delta: 1, vertical: true },
    ArrowUp: { delta: -1, vertical: true },
    ArrowRight: { delta: 1, vertical: false },
    ArrowLeft: { delta: -1, vertical: false },
  }),
);

/** Composite widgets (toggle groups, tabs, menus) handle arrows and Space themselves. */
function isInsideCompositeWidget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(
      target.closest('[role="group"], [role="radiogroup"], [role="tablist"], [role="toolbar"]'),
    )
  );
}

/**
 * Space/Enter act on the focused row only when focus is on the page, the list, or
 * a row's own open button; other buttons keep their native activation.
 */
function isListOrPage(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return true;

  return (
    target === document.body ||
    target.hasAttribute("data-browser-list") ||
    target.hasAttribute("data-row-open")
  );
}

/**
 * Global browser shortcuts: ⌘/Ctrl+K palette, `/` filter, Backspace up a folder,
 * arrows move the focused row, Enter opens, Space quick-looks, ⌘/Ctrl+A selects
 * all, Escape clears. Ignored while typing or while a dialog, menu or popover is open.
 */
export function useBrowserShortcuts(handlers: BrowserShortcutHandlers): void {
  const handlersRef = useRef(handlers);

  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const current = handlersRef.current;
      const mod = e.metaKey || e.ctrlKey;

      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        current.onToggleCommandPalette();

        return;
      }

      if (e.defaultPrevented || shouldIgnoreGlobalKeys(e.target)) return;

      const arrow = ARROWS.get(e.key);

      if (arrow && current.onMoveFocus && !mod && !e.altKey) {
        if (isInsideCompositeWidget(e.target)) return;

        e.preventDefault();
        current.onMoveFocus(arrow.delta, arrow.vertical);

        return;
      }

      if (mod && e.key.toLowerCase() === "a" && current.onSelectAll) {
        e.preventDefault();
        current.onSelectAll();

        return;
      }

      if (mod || e.altKey) return;

      if (e.key === "/") {
        e.preventDefault();
        current.onFocusFilter();
      } else if (e.key === "Backspace") {
        if (current.onGoUp()) e.preventDefault();
      } else if (e.key === "Escape") {
        current.onEscape?.();
      } else if (e.key === "Enter" && current.onOpenFocused && isListOrPage(e.target)) {
        e.preventDefault();
        current.onOpenFocused();
      } else if (e.key === " " && current.onQuickLook && isListOrPage(e.target)) {
        e.preventDefault();
        current.onQuickLook();
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
