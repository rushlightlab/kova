import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INSPECTOR_SLIDE_MS, InspectorPanel } from "@/components/browser/inspector-panel";
import { TooltipProvider } from "@/components/ui/tooltip";

function Panel({ open, motion }: { open: boolean; motion?: "resize" | "overlay" }) {
  return (
    <TooltipProvider>
      <InspectorPanel
        open={open}
        docked
        motion={motion}
        objectKey={open ? "examples/images/sample.png" : ""}
        width={420}
        resizing={false}
        onStartResize={() => {}}
        onResetWidth={() => {}}
        onClose={() => {}}
      >
        {open ? <p>sample.png details</p> : null}
      </InspectorPanel>
    </TooltipProvider>
  );
}

describe("InspectorPanel (docked)", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps the last file on screen while it slides shut, then clears it", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Panel open />);

    rerender(<Panel open={false} />);
    expect(screen.getByText("sample.png details")).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(INSPECTOR_SLIDE_MS + 100));
    expect(screen.queryByText("sample.png details")).not.toBeInTheDocument();
  });

  it("collapses to zero width and blocks focus while closed", () => {
    const { container, rerender } = render(<Panel open />);
    const slot = container.querySelector<HTMLElement>("[style*='width']")!;

    expect(slot.style.width).toBe("426px");
    expect(slot).not.toHaveAttribute("inert");

    rerender(<Panel open={false} />);
    expect(slot.style.width).toBe("0px");
    expect(slot).toHaveAttribute("inert");
  });

  it("overlay motion reserves the final width at once and slides the panel over the list", () => {
    const { container, rerender } = render(<Panel open motion="overlay" />);
    const slot = container.querySelector<HTMLElement>("[style*='width']")!;
    const panel = screen.getByRole("separator", { name: "Resize inspector panel" }).parentElement!;

    expect(slot.style.width).toBe("426px");
    expect(slot.className).not.toContain("transition-[width]");
    expect(panel.className).toContain("translate-x-0");

    rerender(<Panel open={false} motion="overlay" />);
    expect(slot.style.width).toBe("0px");
    expect(panel.className).toContain("translate-x-full");
    expect(screen.getByText("sample.png details")).toBeInTheDocument();
  });
});
