import { stripControlChars } from "@kova/shared/rbac";

export interface LocalWritableStream {
  write: (chunk: Uint8Array) => Promise<void>;
  close: () => Promise<void>;
  abort: () => Promise<void>;
}

export interface LocalFileHandle {
  getFile: () => Promise<{ size: number }>;
  createWritable: () => Promise<LocalWritableStream>;
}

export interface LocalDirectoryHandle {
  name: string;
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<LocalDirectoryHandle>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<LocalFileHandle>;
}

type DirectoryPickerFn = (options?: {
  mode?: "read" | "readwrite";
}) => Promise<LocalDirectoryHandle>;

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: DirectoryPickerFn;
}

/** True in browsers that support the File System Access API directory picker (Chromium). */
export function supportsDirectoryDownload(win: Window = window): boolean {
  return "showDirectoryPicker" in win;
}

/** Prompts the user to pick a local folder; returns `null` when unsupported or cancelled. */
export async function pickLocalDirectory(
  win: Window = window,
): Promise<LocalDirectoryHandle | null> {
  // SAFETY: Chromium browsers expose showDirectoryPicker on Window; guarded above and by runtime check below.
  const picker = (win as WindowWithDirectoryPicker).showDirectoryPicker;

  if (!picker) return null;

  try {
    return await picker.call(win, { mode: "readwrite" });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      return null;
    }

    throw err;
  }
}

/**
 * Converts a relative S3 path into safe local path segments, dropping traversal
 * markers (`.`, `..`), empty segments, and control bytes, and replacing
 * Windows-disallowed characters.
 */
export function sanitizeLocalPathSegments(relativePath: string): string[] {
  const parts = relativePath.replace(/\\/g, "/").split("/");
  const clean: string[] = [];

  for (const raw of parts) {
    const seg = stripControlChars(raw).replace(/[<>:"|?*]/g, "_");

    if (seg === "" || seg === "." || seg === "..") continue;

    clean.push(seg);
  }

  return clean;
}

export interface DownloadToLocalOptions {
  rootDir: LocalDirectoryHandle;
  relativePath: string;
  url: string;
  expectedSize: number;
  skipExisting?: boolean;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  fetchImpl?: typeof fetch;
  onBytes?: (delta: number) => void;
}

export type LocalDownloadOutcome = "downloaded" | "skipped";

/**
 * Streams one object directly into a local directory handle. When `skipExisting`
 * is true and an existing local file already matches `expectedSize`, the fetch is
 * skipped for rclone-style resumable sync.
 */
export async function downloadObjectToLocalDirectory(
  options: DownloadToLocalOptions,
): Promise<LocalDownloadOutcome> {
  const segments = sanitizeLocalPathSegments(options.relativePath);

  if (segments.length === 0) {
    throw new Error(`Invalid local path for ${options.relativePath}`);
  }

  const filename = segments.pop()!;
  let dir = options.rootDir;

  for (const folder of segments) {
    dir = await dir.getDirectoryHandle(folder, { create: true });
  }

  if (options.skipExisting) {
    try {
      const existingHandle = await dir.getFileHandle(filename, { create: false });
      const existingFile = await existingHandle.getFile();

      if (options.expectedSize >= 0 && existingFile.size === options.expectedSize) {
        return "skipped";
      }
    } catch {
      // File does not exist yet (or handle does not support non-creating lookup).
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch;

  const init: RequestInit = { signal: options.signal };

  if (options.credentials) {
    init.credentials = options.credentials;
  }

  const res = await fetchImpl(options.url, init);

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${options.relativePath}`);
  }

  const fileHandle = await dir.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();

  try {
    if (!res.body) {
      await writable.close();

      return "downloaded";
    }

    const reader = res.body.getReader();

    try {
      while (true) {
        options.signal?.throwIfAborted();

        const { done, value } = await reader.read();

        if (done) break;

        if (value && value.byteLength > 0) {
          await writable.write(value);
          options.onBytes?.(value.byteLength);
        }
      }
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    }

    await writable.close();

    return "downloaded";
  } catch (err) {
    await writable.abort().catch(() => {});
    throw err;
  }
}
