import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BrowserBreadcrumbs } from "@/components/browser/browser-header";
import { TooltipProvider } from "@/components/ui/tooltip";

describe("phone breadcrumb", () => {
  it("collapses to …/current with a back button to the parent folder", () => {
    const onNavigate = vi.fn();

    render(
      <TooltipProvider>
        <BrowserBreadcrumbs
          bucket="media"
          prefix="examples/images/2026/"
          isPinned={false}
          onNavigate={onNavigate}
          onTogglePin={() => {}}
          collapsed
        />
      </TooltipProvider>,
    );

    expect(screen.getByText("2026")).toHaveAttribute("aria-current", "page");
    expect(screen.queryByText("examples")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to images" }));
    expect(onNavigate).toHaveBeenCalledWith("examples/images/");
  });

  it("shows the full path when not collapsed", () => {
    render(
      <TooltipProvider>
        <BrowserBreadcrumbs
          bucket="media"
          prefix="examples/images/"
          isPinned={false}
          onNavigate={() => {}}
          onTogglePin={() => {}}
        />
      </TooltipProvider>,
    );

    expect(screen.getByRole("button", { name: "examples" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "images" })).toHaveAttribute("aria-current", "page");
  });
});
