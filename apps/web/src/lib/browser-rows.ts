import type { BrowserItemRow } from "@/components/browser/browser-grid";
import type { ObjectPageDto } from "@/lib/api";
import { formatShortDate } from "@/lib/uploader";

export type FileCategoryFilter = "all" | "images" | "media" | "docs" | "code";

export type SortColumn = "name" | "size" | "modified";

export type SortDirection = "asc" | "desc";

export const FILE_CATEGORIES: readonly FileCategoryFilter[] = [
  "all",
  "images",
  "media",
  "docs",
  "code",
];

const CATEGORY_EXTENSIONS: ReadonlyMap<FileCategoryFilter, ReadonlySet<string>> = new Map([
  [
    "images",
    new Set([
      "png",
      "jpg",
      "jpeg",
      "webp",
      "avif",
      "gif",
      "svg",
      "ico",
      "bmp",
      "tif",
      "tiff",
      "heic",
      "heif",
    ]),
  ],
  ["media", new Set(["mp4", "webm", "mov", "mp3", "wav", "ogg", "flac", "m4a", "aac"])],
  ["docs", new Set(["pdf", "md", "mdx", "txt", "csv", "tsv", "doc", "docx"])],
  [
    "code",
    new Set([
      "ts",
      "tsx",
      "js",
      "jsx",
      "json",
      "jsonc",
      "html",
      "css",
      "scss",
      "yaml",
      "yml",
      "toml",
      "sql",
      "py",
      "go",
      "rs",
      "sh",
      "xml",
    ]),
  ],
]);

export function parseModifiedMs(value: string | null | undefined): number {
  if (!value) return 0;

  const ms = Date.parse(value);

  return Number.isNaN(ms) ? 0 : ms;
}

export function extOf(key: string): string {
  const name = key.split("/").pop() ?? "";
  const idx = name.lastIndexOf(".");

  return idx === -1 ? "" : name.slice(idx + 1).toLowerCase();
}

export function matchesCategory(key: string, filter: FileCategoryFilter): boolean {
  if (filter === "all") return true;

  return CATEGORY_EXTENSIONS.get(filter)?.has(extOf(key)) ?? true;
}

export function parentPrefixOf(prefix: string): string {
  const trimmed = prefix.replace(/\/$/, "");
  const idx = trimmed.lastIndexOf("/");

  return idx === -1 ? "" : trimmed.slice(0, idx + 1);
}

export interface BrowserRowOptions {
  prefix: string;
  filterText: string;
  typeFilter: FileCategoryFilter;
  sortBy: SortColumn;
  sortDir: SortDirection;
}

/**
 * Turns one or more listing pages into sorted, filtered rows: folders first,
 * then files, each sorted by the chosen column.
 */
export function buildBrowserRows(
  pages: readonly ObjectPageDto[],
  options: BrowserRowOptions,
): BrowserItemRow[] {
  const { prefix, typeFilter, sortBy, sortDir } = options;
  const q = options.filterText.trim().toLowerCase();
  const folderRows: BrowserItemRow[] = [];
  const fileRows: BrowserItemRow[] = [];
  const seen = new Set<string>();

  for (const page of pages) {
    for (const p of page.prefixes) {
      if (seen.has(p)) continue;
      seen.add(p);

      if (q && !p.toLowerCase().includes(q)) continue;

      const stat = page.prefixStats?.[p];
      const lastModified = stat?.lastModified ?? null;

      folderRows.push({
        kind: "folder",
        key: p,
        name: p.slice(prefix.length).replace(/\/$/, ""),
        size: stat ? stat.size : null,
        itemCount: stat ? stat.count : null,
        lastModified,
        modifiedMs: parseModifiedMs(lastModified),
        modifiedLabel: formatShortDate(lastModified),
      });
    }

    for (const o of page.objects) {
      if (seen.has(o.key)) continue;
      seen.add(o.key);

      if (!matchesCategory(o.key, typeFilter)) continue;

      if (q && !o.key.toLowerCase().includes(q)) continue;

      fileRows.push({
        kind: "file",
        key: o.key,
        name: o.key.slice(prefix.length),
        size: o.size,
        itemCount: null,
        lastModified: o.lastModified,
        modifiedMs: parseModifiedMs(o.lastModified),
        modifiedLabel: formatShortDate(o.lastModified),
      });
    }
  }

  const dir = sortDir === "asc" ? 1 : -1;

  const compare = (missingSize: number) => (a: BrowserItemRow, b: BrowserItemRow) => {
    if (sortBy === "size") return ((a.size ?? missingSize) - (b.size ?? missingSize)) * dir;

    if (sortBy === "modified") return ((a.modifiedMs ?? 0) - (b.modifiedMs ?? 0)) * dir;

    return a.name.localeCompare(b.name) * dir;
  };

  folderRows.sort(compare(-1));
  fileRows.sort(compare(0));

  return [...folderRows, ...fileRows];
}

export interface FolderSummary {
  folderCount: number;
  fileCount: number;
  /** Bytes in loaded files plus the indexed totals of loaded subfolders. */
  loadedBytes: number;
  /** Objects accounted for so far: loaded files plus indexed counts of loaded subfolders. */
  loadedObjects: number;
  /** Recursive totals for this folder from the search index, when known. */
  totalObjects: number | null;
  totalBytes: number | null;
  hasMore: boolean;
}

/** Folder totals for the summary bar, from the loaded pages and the folder's own index stats. */
export function summarizeFolder(
  pages: readonly ObjectPageDto[],
  currentStat: { count: number; size: number } | null,
): FolderSummary {
  let folderCount = 0;
  let fileCount = 0;
  let loadedBytes = 0;
  let loadedObjects = 0;

  for (const page of pages) {
    folderCount += page.prefixes.length;
    fileCount += page.objects.length;
    loadedObjects += page.objects.length;

    for (const o of page.objects) loadedBytes += o.size;

    for (const p of page.prefixes) {
      const stat = page.prefixStats?.[p];

      if (stat) {
        loadedBytes += stat.size;
        loadedObjects += stat.count;
      }
    }
  }

  const last = pages.at(-1);

  return {
    folderCount,
    fileCount,
    loadedBytes,
    loadedObjects,
    totalObjects: currentStat?.count ?? null,
    totalBytes: currentStat?.size ?? null,
    hasMore: Boolean(last?.isTruncated && last.nextContinuationToken),
  };
}

/** Loaded rows per type filter (folders count toward "all" only). */
export function countByCategory(
  pages: readonly ObjectPageDto[],
): Record<FileCategoryFilter, number> {
  const counts: Record<FileCategoryFilter, number> = {
    all: 0,
    images: 0,
    media: 0,
    docs: 0,
    code: 0,
  };

  for (const page of pages) {
    counts.all += page.prefixes.length + page.objects.length;

    for (const o of page.objects) {
      for (const category of FILE_CATEGORIES) {
        if (category !== "all" && matchesCategory(o.key, category)) counts[category] += 1;
      }
    }
  }

  return counts;
}
