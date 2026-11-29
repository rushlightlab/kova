export interface ShareUrlLike {
  token: string;
  url: string;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();

  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

function parseHttpOrigin(raw: string): string | null {
  if (!raw) return null;

  try {
    const parsed = new URL(raw);

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }

    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Resolves a share link's display/copy URL.
 * When the server returns a loopback fallback URL (e.g. `http://localhost:3000/s/...`)
 * that differs from the active browser origin, prefers `window.location.origin` so links
 * work cleanly in Vite dev (`:5173`), custom ports, LAN access, or reverse-proxied hosts.
 */
export function resolveShareUrl(share: ShareUrlLike, browserOrigin?: string): string {
  const activeOriginRaw =
    browserOrigin ?? (typeof window !== "undefined" ? window.location.origin : "");

  const validActiveOrigin = parseHttpOrigin(activeOriginRaw);

  try {
    const parsedShare = new URL(share.url);

    if (
      validActiveOrigin &&
      isLoopbackHostname(parsedShare.hostname) &&
      parsedShare.origin !== validActiveOrigin
    ) {
      return `${validActiveOrigin}/s/${encodeURIComponent(share.token)}`;
    }

    return share.url;
  } catch {
    if (validActiveOrigin) {
      return `${validActiveOrigin}/s/${encodeURIComponent(share.token)}`;
    }

    return share.url;
  }
}
