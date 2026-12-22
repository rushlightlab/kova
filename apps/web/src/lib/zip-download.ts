import { apiFetch } from "@/lib/api";

export interface ZipRequest {
  connectionId: string;
  bucket: string;
  /** Explicit files to include. */
  keys?: string[];
  /** Folders (slash-terminated prefixes) to include recursively; `""` is the whole bucket. */
  prefixes?: string[];
  filename: string;
}

/** How long the hidden download frame is kept; the browser owns the download by then. */
const FRAME_CLEANUP_MS = 5 * 60_000;

/**
 * Downloads a ZIP of the selected files and folders (or the whole bucket).
 * The server expands folders recursively, checks access and size, and hands
 * back a single-use link valid for about a minute; loading it in a hidden frame lets
 * the browser's own download manager stream the archive to disk in every browser,
 * with progress and without holding it in memory. Errors before the link is issued
 * (permissions, limits, an empty folder) reject with the server's message.
 */
export async function downloadZip(request: ZipRequest, win: Window = window): Promise<void> {
  const { url } = await apiFetch<{ url: string; expiresIn: number }>("/api/objects/zip-link", {
    method: "POST",
    body: JSON.stringify(request),
  });

  const frame = win.document.createElement("iframe");

  frame.hidden = true;
  frame.title = `Download ${request.filename}`;
  frame.setAttribute("aria-hidden", "true");
  frame.dataset.kovaDownload = "zip";
  frame.src = url;
  win.document.body.append(frame);
  win.setTimeout(() => frame.remove(), FRAME_CLEANUP_MS);
}
