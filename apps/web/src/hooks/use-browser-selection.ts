import { useCallback, useState } from "react";

/** Multi-select state for browser rows, keyed by object key or folder prefix. */
export function useBrowserSelection() {
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());

  const toggle = useCallback((key: string, checked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);

      if (checked) next.add(key);
      else next.delete(key);

      return next;
    });
  }, []);

  const clear = useCallback(() => setSelectedKeys(new Set()), []);
  const selectOnly = useCallback((keys: Iterable<string>) => setSelectedKeys(new Set(keys)), []);

  return { selectedKeys, toggle, clear, selectOnly };
}
