import { readStorageItem, writeStorageItem } from "@/lib/storage";

export interface RecentFile {
  connectionId: string;
  bucket: string;
  key: string;
  openedAt: number;
}

const MAX_RECENT_FILES = 10;

function storageKey(userId: string): string {
  return `kova:recent-files:${userId}`;
}

/** Last opened files for one user (newest first); empty when storage is unavailable. */
export function readRecentFiles(userId: string): RecentFile[] {
  const raw = readStorageItem(storageKey(userId));

  if (!raw) return [];

  try {
    // SAFETY: written by recordRecentFile as a RecentFile[] JSON array; entries are re-checked below.
    const parsed = JSON.parse(raw) as RecentFile[];

    return Array.isArray(parsed)
      ? parsed.filter((r) => r && r.connectionId && r.bucket && r.key).slice(0, MAX_RECENT_FILES)
      : [];
  } catch {
    return [];
  }
}

/** Moves a file to the top of the user's recent list (deduplicated, capped at 10). */
export function recordRecentFile(userId: string, file: Omit<RecentFile, "openedAt">): void {
  const rest = readRecentFiles(userId).filter(
    (r) =>
      !(r.connectionId === file.connectionId && r.bucket === file.bucket && r.key === file.key),
  );

  const next = [{ ...file, openedAt: Date.now() }, ...rest].slice(0, MAX_RECENT_FILES);

  writeStorageItem(storageKey(userId), JSON.stringify(next));
}
