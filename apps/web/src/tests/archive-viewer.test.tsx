import { fireEvent, render, screen } from "@testing-library/react";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import ArchiveViewer, { RANGE_PEEK_THRESHOLD } from "@/components/browser/viewers/archive-viewer";
import { TooltipProvider } from "@/components/ui/tooltip";

const small = zipSync({
  "docs/readme.md": strToU8("# Kova archive\n"),
  "photos/cat.jpg": [new Uint8Array(2048), { level: 0 }],
});

const large = zipSync({
  "docs/readme.md": strToU8("# Kova archive\n"),
  "video/raw.bin": [new Uint8Array(RANGE_PEEK_THRESHOLD + 1024), { level: 0 }],
});

/** Serves `archive` like S3: Range requests get 206 with just those bytes. */
function stubStorage(archive: Uint8Array) {
  const requests: Array<string | null> = [];

  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range");

    requests.push(range);

    if (!range) return new Response(archive.slice(), { status: 200 });

    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range)!;

    return new Response(archive.slice(Number(from), Number(to) + 1), { status: 206 });
  });

  return requests;
}

function renderViewer(size: number) {
  render(
    <TooltipProvider>
      <ArchiveViewer url="https://storage.test/archive.zip" size={size} />
    </TooltipProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("archive viewer", () => {
  it("lists a large archive through Range reads without downloading it", async () => {
    const requests = stubStorage(large);

    renderViewer(large.length);

    expect(await screen.findByText("docs/readme.md")).toBeInTheDocument();
    expect(screen.getByText("video/raw.bin")).toBeInTheDocument();
    expect(screen.getByText(/listed without downloading/)).toBeInTheDocument();
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((range) => range !== null)).toBe(true);
  });

  it("reads a single text entry of a large archive with a Range request", async () => {
    const requests = stubStorage(large);

    renderViewer(large.length);

    fireEvent.click(await screen.findByRole("button", { name: /docs\/readme\.md/ }));

    expect(await screen.findByText("# Kova archive")).toBeInTheDocument();
    expect(requests.every((range) => range !== null)).toBe(true);
  });

  it("downloads small archives once and opens text entries from memory", async () => {
    const requests = stubStorage(small);

    renderViewer(small.length);

    fireEvent.click(await screen.findByRole("button", { name: /docs\/readme\.md/ }));

    expect(await screen.findByText("# Kova archive")).toBeInTheDocument();
    expect(requests).toEqual([null]);
  });
});
