import { useCallback } from "react";
import { getRouteApi } from "@tanstack/react-router";

/** Browser state kept in the address bar: `?c=<connection>&b=<bucket>&p=<prefix>&f=<file>`. */
export interface BrowserSearch {
  c?: string;
  b?: string;
  p?: string;
  f?: string;
}

const SEARCH_KEYS = ["c", "b", "p", "f"] as const;

export interface BrowserLocation {
  connectionId: string | null;
  bucket: string | null;
  prefix: string;
  file: string | null;
}

const browserRoute = getRouteApi("/");

/**
 * Connection, bucket, folder and inspected file, stored in the URL so links can
 * be shared and back/forward/reload keep your place.
 */
export function useBrowserLocation() {
  const search = browserRoute.useSearch();
  const navigate = browserRoute.useNavigate();

  const location: BrowserLocation = {
    connectionId: search.c ?? null,
    bucket: search.b ?? null,
    prefix: search.p ?? "",
    file: search.f ?? null,
  };

  /**
   * Moves to a new location. Folder, bucket and connection changes add a history
   * entry; `replace` is for refinements such as opening a file or filling defaults.
   */
  const go = useCallback(
    (next: Partial<BrowserLocation>, options?: { replace?: boolean }) => {
      void navigate({
        search: (prev: BrowserSearch) => {
          const merged = {
            c: "connectionId" in next ? next.connectionId : prev.c,
            b: "bucket" in next ? next.bucket : prev.b,
            p: "prefix" in next ? next.prefix : prev.p,
            f: "file" in next ? next.file : prev.f,
          };

          const out: BrowserSearch = {};

          for (const key of SEARCH_KEYS) {
            const value = merged[key];

            if (value) out[key] = value;
          }

          return out;
        },
        replace: options?.replace ?? false,
      });
    },
    [navigate],
  );

  return { location, go };
}
