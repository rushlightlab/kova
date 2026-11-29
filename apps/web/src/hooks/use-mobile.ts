import * as React from "react";

/**
 * Single source of truth for layout breakpoints (px). Tailwind's `md` (768) and
 * `lg` (1024) match these, so CSS and JS agree on when the layout changes.
 */
export const BREAKPOINTS = {
  /** Below this width the phone layout is used (bottom sheets, collapsed toolbar). */
  mobile: 768,
  /** At or above this width the inspector docks beside the list instead of a drawer. */
  desktop: 1024,
} as const;

function subscribeToQuery(query: string, onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};

  const mql = window.matchMedia(query);
  mql.addEventListener("change", onChange);

  return () => mql.removeEventListener("change", onChange);
}

function readQuery(query: string, fallback: boolean): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return fallback;

  return window.matchMedia(query).matches;
}

export function useMediaQuery(query: string, fallback = false): boolean {
  return React.useSyncExternalStore(
    (onChange) => subscribeToQuery(query, onChange),
    () => readQuery(query, fallback),
    () => fallback,
  );
}

/** True below the mobile breakpoint (phones). */
export function useIsMobile(): boolean {
  return useMediaQuery(`(max-width: ${BREAKPOINTS.mobile - 1}px)`);
}

/** True at or above the desktop breakpoint, where the inspector docks beside the list. */
export function useIsDesktop(): boolean {
  return useMediaQuery(`(min-width: ${BREAKPOINTS.desktop}px)`, true);
}
