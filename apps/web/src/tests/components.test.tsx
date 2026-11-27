import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MarkdownPreview } from "@/components/browser/markdown-preview";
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
});
