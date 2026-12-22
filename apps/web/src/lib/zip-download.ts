import { apiFetch } from "@/lib/api";

export interface ZipRequest {
  connectionId: string;
  bucket: string;
  /** Explicit files to include. */
  keys?: string[];
  /** Folders (slash-terminated prefixes) to include recursively; `""` is the whole bucket. */
  prefixes?: string[];
  /** Prefix stripped from entry paths inside the archive. */
  basePrefix?: string;
  filename: string;
}

export interface DownloadZipOptions {
  signal?: AbortSignal;
  /** Called if the hidden download frame receives a JSON error response from the server. */
  onStreamError?: (message: string) => void;
}

/** How long the hidden download frame is kept; the browser owns the download by then. */
const FRAME_CLEANUP_MS = 5 * 60_000;

function extractJsonError(text: string): string | null {
  const trimmed = text.trim();

  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;

  try {
    // SAFETY: error responses from /api/objects/zip-link/:token are JSON objects with an optional error string.
    const parsed = JSON.parse(trimmed) as { error?: string };

    if (parsed?.error) {
      return parsed.error;
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Downloads a ZIP of the selected files and folders (or the whole bucket).
 * The server checks access and returns a single-use link valid for about a minute;
 * loading it in a hidden frame lets the browser's own download manager stream the
 * archive to disk in every browser, with progress and without holding it in memory.
 * Errors before the link is issued reject with the server's message; JSON errors
 * returned when the frame navigates to the link are reported via `onStreamError`.
 */
export async function downloadZip(
  request: ZipRequest,
  win: Window = window,
  options?: DownloadZipOptions,
): Promise<void> {
  const { url } = await apiFetch<{ url: string; expiresIn: number }>("/api/objects/zip-link", {
    method: "POST",
    body: JSON.stringify(request),
    signal: options?.signal,
  });

  const frame = win.document.createElement("iframe");
  let removed = false;

  const removeFrame = () => {
    if (removed) return;
    removed = true;
    frame.remove();
  };

  const timer = win.setTimeout(removeFrame, FRAME_CLEANUP_MS);

  frame.hidden = true;
  frame.title = `Download ${request.filename}`;
  frame.setAttribute("aria-hidden", "true");
  frame.dataset.kovaDownload = "zip";
  frame.addEventListener("load", () => {
    try {
      const text = frame.contentDocument?.body?.textContent ?? "";
      const message = extractJsonError(text);

      if (message) {
        win.clearTimeout(timer);
        removeFrame();
        options?.onStreamError?.(message);
      }
    } catch {
      // Cross-origin navigation or browser-managed attachment download: ignore.
    }
  });
  frame.src = url;
  win.document.body.append(frame);
}
