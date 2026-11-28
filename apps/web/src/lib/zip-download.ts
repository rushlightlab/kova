import { ApiError } from "@/lib/api";

export interface ZipRequest {
  connectionId: string;
  bucket: string;
  keys: string[];
  filename: string;
}

interface SaveFileHandle {
  createWritable: () => Promise<WritableStream<Uint8Array>>;
}

interface SavePickerWindow {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<SaveFileHandle>;
}

async function requestZip(request: ZipRequest): Promise<Response> {
  const res = await fetch("/api/objects/zip", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });

  if (!res.ok) {
    let message = "ZIP download failed";
    let code = "ZIP_FAILED";

    try {
      // SAFETY: Kova API errors are JSON objects with optional error/code fields.
      const body = (await res.json()) as { error?: string; code?: string };

      message = body.error ?? message;
      code = body.code ?? code;
    } catch {
      // non-JSON error body
    }

    throw new ApiError(res.status, code, message);
  }

  return res;
}

/**
 * Downloads a ZIP of the selected files. Where the File System Access API exists
 * (Chromium), the archive streams straight to disk and never sits in memory; other
 * browsers fall back to an in-memory blob (the server caps archives at 512 MiB).
 * Resolves false if the user cancelled the save dialog.
 */
export async function downloadZip(request: ZipRequest, win: Window = window): Promise<boolean> {
  // SAFETY: showSaveFilePicker is optional browser API surface; absent outside Chromium.
  const picker = (win as Window & SavePickerWindow).showSaveFilePicker;

  if (picker) {
    let handle: SaveFileHandle;

    try {
      // Ask for the file first, while the click still counts as a user gesture.
      handle = await picker.call(win, {
        suggestedName: request.filename,
        types: [{ description: "ZIP archive", accept: { "application/zip": [".zip"] } }],
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return false;

      throw err;
    }

    const res = await requestZip(request);
    const writable = await handle.createWritable();

    if (res.body) {
      await res.body.pipeTo(writable);
    } else {
      const writer = writable.getWriter();
      await writer.write(new Uint8Array(await res.arrayBuffer()));
      await writer.close();
    }

    return true;
  }

  const res = await requestZip(request);
  const url = URL.createObjectURL(await res.blob());
  const a = win.document.createElement("a");

  a.href = url;
  a.download = request.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);

  return true;
}
