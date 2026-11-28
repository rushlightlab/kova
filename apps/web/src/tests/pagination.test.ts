import { describe, expect, it } from "vitest";
import type { ObjectPageDto } from "@/lib/api";
import {
  buildBrowserRows,
  countByCategory,
  matchesCategory,
  summarizeFolder,
} from "@/lib/browser-rows";
import { compactFolderSummary } from "@/components/browser/folder-summary";
import { objectsInfiniteQueryOptions } from "@/lib/queries";

function page(keys: string[], next: string | null, prefixes: string[] = []): ObjectPageDto {
  return {
    prefixes,
    prefixStats: Object.fromEntries(
      prefixes.map((p) => [p, { count: 10, size: 1000, lastModified: null }]),
    ),
    objects: keys.map((key) => ({ key, size: 100, etag: null, lastModified: null })),
    nextContinuationToken: next,
    isTruncated: next !== null,
  };
}

const rowOptions = {
  prefix: "",
  filterText: "",
  typeFilter: "all" as const,
  sortBy: "name" as const,
  sortDir: "asc" as const,
};

describe("paged listings", () => {
  it("asks for the next page only while the listing is truncated", () => {
    const options = objectsInfiniteQueryOptions("c1", "b1", "");

    expect(options.getNextPageParam(page(["a"], "tok-2"), [], "", [])).toBe("tok-2");
    expect(options.getNextPageParam(page(["a"], null), [], "", [])).toBeUndefined();
  });

  it("merges pages into one sorted list without duplicates", () => {
    const rows = buildBrowserRows(
      [page(["b.txt", "a.txt"], "t", ["docs/"]), page(["c.txt", "a.txt"], null)],
      rowOptions,
    );

    expect(rows.map((r) => r.key)).toEqual(["docs/", "a.txt", "b.txt", "c.txt"]);
  });

  it("summarizes loaded progress against the folder's indexed total", () => {
    const summary = summarizeFolder([page(["a.png", "b.png"], "t", ["docs/"])], {
      count: 50,
      size: 9000,
    });

    expect(summary).toMatchObject({
      folderCount: 1,
      fileCount: 2,
      loadedObjects: 12,
      loadedBytes: 1200,
      totalObjects: 50,
      hasMore: true,
    });
  });

  it("counts loaded rows per type filter", () => {
    expect(countByCategory([page(["a.png", "b.mp4", "c.ts"], null, ["docs/"])])).toEqual({
      all: 4,
      images: 1,
      media: 1,
      docs: 0,
      code: 1,
    });
  });
});

describe("matchesCategory", () => {
  it("counts browser-decoded TIFF and HEIC files as images", () => {
    for (const key of ["scan.tif", "scan.TIFF", "photo.heic", "photo.heif", "logo.svg"]) {
      expect(matchesCategory(key, "images")).toBe(true);
    }

    expect(matchesCategory("clip.mp4", "images")).toBe(false);
  });
});

describe("compactFolderSummary", () => {
  const base = {
    folderCount: 0,
    fileCount: 0,
    loadedBytes: 0,
    loadedObjects: 0,
    totalObjects: null,
    totalBytes: null,
    hasMore: false,
  };

  it("leaves out zero counts for the phone caption", () => {
    expect(compactFolderSummary({ ...base, folderCount: 1, loadedBytes: 4 * 1024 * 1024 })).toBe(
      "1 folder · 4.0 MB",
    );
    expect(compactFolderSummary({ ...base, fileCount: 2, loadedBytes: 2048 })).toBe(
      "2 files · 2.0 KB",
    );
    expect(compactFolderSummary(base)).toBe("Empty folder");
  });

  it("prefers indexed recursive totals when known", () => {
    expect(compactFolderSummary({ ...base, totalObjects: 90, totalBytes: 2048 })).toBe(
      "90 objects · 2.0 KB",
    );
  });
});
