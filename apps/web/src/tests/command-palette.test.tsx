import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchingFolders, splitMatches } from "@/components/browser/command-palette";
import { act, renderHook } from "@testing-library/react";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { readRecentFiles, recordRecentFile } from "@/lib/recent-files";

const hit = (key: string) => ({
  connectionId: "c1",
  bucket: "b1",
  key,
  size: 1,
  etag: null,
  lastModified: 0,
});

describe("command palette helpers", () => {
  it("splits text around every case-insensitive match", () => {
    expect(splitMatches("Invoice-INV.pdf", "inv")).toEqual([
      { text: "Inv", match: true },
      { text: "oice-", match: false },
      { text: "INV", match: true },
      { text: ".pdf", match: false },
    ]);
    expect(splitMatches("a.txt", "")).toEqual([{ text: "a.txt", match: false }]);
  });

  it("lists each matching folder once", () => {
    const folders = matchingFolders(
      [hit("docs/invoices/a.pdf"), hit("docs/invoices/b.pdf"), hit("docs/other/invoice.pdf")],
      "invoice",
    );

    expect(folders.map((f) => f.key)).toEqual(["docs/invoices/"]);
  });
});

describe("recent files", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the last 10 opened files per user, newest first and without duplicates", () => {
    for (let i = 0; i < 12; i++) {
      recordRecentFile("u1", { connectionId: "c1", bucket: "b1", key: `f${i}.txt` });
    }

    recordRecentFile("u1", { connectionId: "c1", bucket: "b1", key: "f5.txt" });

    const recent = readRecentFiles("u1");

    expect(recent).toHaveLength(10);
    expect(recent[0]!.key).toBe("f5.txt");
    expect(recent.filter((r) => r.key === "f5.txt")).toHaveLength(1);
    expect(readRecentFiles("u2")).toEqual([]);
  });

  it("survives corrupt storage", () => {
    localStorage.setItem("kova:recent-files:u1", "{not json");

    expect(readRecentFiles("u1")).toEqual([]);
  });
});

describe("search debounce", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("only passes the query on after it has been still for the delay", () => {
    const { result, rerender } = renderHook(({ value }) => useDebouncedValue(value, 150), {
      initialProps: { value: "in" },
    });

    rerender({ value: "inv" });
    act(() => vi.advanceTimersByTime(100));
    expect(result.current).toBe("in");

    act(() => vi.advanceTimersByTime(60));
    expect(result.current).toBe("inv");
  });
});
