import { useCallback, useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  computeGridColumns,
  VirtualizedBrowserGrid,
  type BrowserItemRow,
} from "@/components/browser/browser-grid";
import { MarkdownPreview } from "@/components/browser/markdown-preview";
import { JsonTreeViewer } from "@/components/browser/viewers/json-tree-viewer";
import { InlineError } from "@/components/inline-error";
import { KovaMark } from "@/components/kova-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiError } from "@/lib/api";
import { toFriendlyError } from "@/lib/errors";
import { ThemeProvider } from "@/lib/theme";
import { formatBytes } from "@/lib/uploader";

describe("Kova Web Component Suite", () => {
  it("renders KovaMark Origami Core SVG with accessible label", () => {
    render(<KovaMark />);
    expect(screen.getByRole("img", { name: "Kova" })).toBeInTheDocument();
  });

  it("toggles Light <-> Dark theme and persists to localStorage('kova:theme')", () => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");

    render(
      <ThemeProvider>
        <TooltipProvider>
          <ThemeToggle />
        </TooltipProvider>
      </ThemeProvider>,
    );

    const btn = screen.getByRole("button", { name: /switch to dark mode/i });
    fireEvent.click(btn);

    expect(localStorage.getItem("kova:theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    const lightBtn = screen.getByRole("button", {
      name: /switch to light mode/i,
    });

    fireEvent.click(lightBtn);
    expect(localStorage.getItem("kova:theme")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("formats byte sizes cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(15 * 1024 * 1024)).toBe("15 MB");
  });

  it("maps technical errors to friendly messages with hints in InlineError", () => {
    const netErr = toFriendlyError(new TypeError("Failed to fetch"));
    expect(netErr.code).toBe("NETWORK_ERROR");
    expect(netErr.message).toContain("Cannot reach the Kova server");

    const originErr = new ApiError(
      403,
      "INVALID_ORIGIN",
      "Sign-in was blocked by origin security check.",
      "Verify that KOVA_BASE_URL matches the URL in your browser.",
    );

    render(<InlineError error={originErr} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Sign-in was blocked by origin security check.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("KOVA_BASE_URL");
  });

  it("renders MDX frontmatter, headings, lists, and JSX callout blocks cleanly", () => {
    const mdx = `---
title: Scoped Share Guide
tags: [shares, security]
---

import { Callout } from "@/components/callout";

# Scoped Share Links

Share a read-only or upload+read link without exposing S3 credentials.

<Callout type="tip">
- Optional Argon2id passcode
- Strict server-side prefix jail
</Callout>

<Badge variant="beta" />
`;

    const { container } = render(<MarkdownPreview content={mdx} isMdx />);

    expect(screen.getByText("Frontmatter")).toBeInTheDocument();
    expect(screen.getByText("MDX")).toBeInTheDocument();
    expect(screen.getByText("Scoped Share Guide")).toBeInTheDocument();
    expect(screen.getByText("shares, security")).toBeInTheDocument();
    expect(screen.getByText(/MDX imports & exports \(1\)/)).toBeInTheDocument();
    expect(container.querySelector(".kova-prose h1")?.textContent).toBe("Scoped Share Links");
    expect(container.querySelectorAll(".kova-prose li")).toHaveLength(2);
    expect(container.querySelector(".kova-mdx-callout")).not.toBeNull();
    expect(container.querySelector(".kova-mdx-chip")?.textContent).toContain("<Badge");
  });

  it("computes responsive grid column counts across widths", () => {
    expect(computeGridColumns(0)).toBe(4);
    expect(computeGridColumns(380)).toBe(1);
    expect(computeGridColumns(600)).toBe(2);
    expect(computeGridColumns(820)).toBe(3);
    expect(computeGridColumns(960)).toBe(4);
    expect(computeGridColumns(1300)).toBe(5);
    expect(computeGridColumns(1600)).toBe(6);
  });

  it("virtualizes grid items and matches list view data and actions", () => {
    const folderModified = "2026-11-27T12:00:00.000Z";
    const fileModified = "2026-11-26T12:00:00.000Z";

    const items: BrowserItemRow[] = [
      {
        kind: "folder",
        key: "examples/",
        name: "examples",
        size: 2048,
        itemCount: 90,
        lastModified: folderModified,
      },
      {
        kind: "file",
        key: "report.pdf",
        name: "report.pdf",
        size: 4096,
        itemCount: null,
        lastModified: fileModified,
      },
    ];

    for (let i = 0; i < 198; i++) {
      items.push({
        kind: "file",
        key: `file-${i}.txt`,
        name: `file-${i}.txt`,
        size: 1024,
        itemCount: null,
        lastModified: fileModified,
      });
    }

    const onToggleSelect = vi.fn();
    const onOpenItem = vi.fn();
    const onDownloadFile = vi.fn();

    function GridHarness() {
      const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);

      const refCallback = useCallback((el: HTMLDivElement | null) => {
        if (el) {
          Object.defineProperty(el, "clientWidth", { configurable: true, value: 960 });
          Object.defineProperty(el, "clientHeight", { configurable: true, value: 360 });
          el.getBoundingClientRect = () => ({
            width: 960,
            height: 360,
            top: 0,
            left: 0,
            right: 960,
            bottom: 360,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          });
        }

        setScrollEl(el);
      }, []);

      return (
        <TooltipProvider>
          <div ref={refCallback} style={{ width: 960, height: 360, overflow: "auto" }}>
            <VirtualizedBrowserGrid
              rows={items}
              scrollElement={scrollEl}
              selectedKeys={new Set(["report.pdf"])}
              sharedKeys={new Set(["examples/", "report.pdf"])}
              inspectedKey={null}
              onToggleSelect={onToggleSelect}
              onOpenItem={onOpenItem}
              onDownloadFile={onDownloadFile}
              initialRect={{ width: 960, height: 360 }}
            />
          </div>
        </TooltipProvider>
      );
    }

    render(<GridHarness />);

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes.length).toBeGreaterThan(0);
    expect(checkboxes.length).toBeLessThan(items.length);

    expect(screen.getByRole("button", { name: "examples/" })).toBeInTheDocument();
    expect(screen.getByText("90 items")).toBeInTheDocument();
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    expect(screen.getByText(new Date(folderModified).toLocaleDateString())).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "report.pdf" })).toBeInTheDocument();
    expect(screen.getByText("4.0 KB")).toBeInTheDocument();
    expect(screen.getAllByText("Shared")).toHaveLength(2);

    const downloadButtons = screen.getAllByRole("button", { name: "Download" });
    expect(downloadButtons.length).toBe(checkboxes.length - 1);

    fireEvent.click(downloadButtons[0]!);
    expect(onDownloadFile).toHaveBeenCalledWith("report.pdf");
    expect(onOpenItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select examples" }));
    expect(onToggleSelect).toHaveBeenCalledWith("examples/", true);
    expect(onOpenItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "examples/" }));
    expect(onOpenItem).toHaveBeenCalledWith(items[0]);
  });

  it("caps initial JsonTreeViewer children at 100 and reveals more on demand", () => {
    const items = Array.from({ length: 250 }, (_, idx) => `item-${idx}`);
    render(<JsonTreeViewer raw={JSON.stringify(items)} />);

    expect(screen.getByText('"item-0"')).toBeInTheDocument();
    expect(screen.getByText('"item-99"')).toBeInTheDocument();
    expect(screen.queryByText('"item-100"')).not.toBeInTheDocument();

    const showMoreBtn = screen.getByRole("button", { name: /show 150 more \(150 remaining\)/i });
    fireEvent.click(showMoreBtn);

    expect(screen.getByText('"item-249"')).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /show .* more/i })).not.toBeInTheDocument();
  });
});
