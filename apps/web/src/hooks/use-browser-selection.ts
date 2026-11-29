import { useCallback, useRef, useState } from "react";

/**
 * Multi-select state for browser rows, keyed by object key or folder prefix.
 * Selection resets whenever `scope` (connection/bucket/folder) changes, including
 * via back/forward.
 */
export function useBrowserSelection(scope: string) {
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [selectionScope, setSelectionScope] = useState(scope);
  // Last row toggled without Shift: the fixed end of a Shift-click range.
  const anchorRef = useRef<string | null>(null);

  if (selectionScope !== scope) {
    setSelectionScope(scope);
    setSelectedKeys(new Set());
  }

  const toggle = useCallback((key: string, checked: boolean) => {
    anchorRef.current = key;
    setSelectedKeys((prev) => {
      const next = new Set(prev);

      if (checked) next.add(key);
      else next.delete(key);

      return next;
    });
  }, []);

  /**
   * Shift-click: adds every row between the anchor and `key` (in display order)
   * to the selection. Without an anchor it just selects `key`.
   */
  const selectRange = useCallback((orderedKeys: readonly string[], key: string) => {
    const anchor = anchorRef.current;
    const to = orderedKeys.indexOf(key);
    const from = anchor === null ? -1 : orderedKeys.indexOf(anchor);

    setSelectedKeys((prev) => {
      const next = new Set(prev);

      if (from === -1 || to === -1) {
        next.add(key);

        return next;
      }

      const [start, end] = from <= to ? [from, to] : [to, from];

      for (let i = start; i <= end; i++) next.add(orderedKeys[i]!);

      return next;
    });

    if (anchor === null) anchorRef.current = key;
  }, []);

  const clear = useCallback(() => {
    anchorRef.current = null;
    setSelectedKeys(new Set());
  }, []);

  const selectOnly = useCallback((keys: Iterable<string>) => setSelectedKeys(new Set(keys)), []);

  return { selectedKeys, toggle, selectRange, clear, selectOnly };
}
