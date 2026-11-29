import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OverflowTooltip, TooltipProvider } from "@/components/ui/tooltip";

const LONG_NAME = "47fb74a5-16d5-43c4-bdfe-128260000000-screenshot.png";

function renderName(sizes: { scrollWidth: number; clientWidth: number }) {
  render(
    <TooltipProvider>
      <OverflowTooltip content={LONG_NAME}>
        <button type="button" className="truncate">
          {LONG_NAME}
        </button>
      </OverflowTooltip>
    </TooltipProvider>,
  );

  const button = screen.getByRole("button", { name: LONG_NAME });
  Object.defineProperty(button, "scrollWidth", { configurable: true, value: sizes.scrollWidth });
  Object.defineProperty(button, "clientWidth", { configurable: true, value: sizes.clientWidth });

  return button;
}

describe("OverflowTooltip", () => {
  it("shows the full text when the name is cut off", () => {
    const button = renderName({ scrollWidth: 400, clientWidth: 180 });

    act(() => fireEvent.focus(button));

    expect(screen.getByRole("tooltip")).toHaveTextContent(LONG_NAME);
  });

  it("stays hidden when the whole name already fits", () => {
    const button = renderName({ scrollWidth: 180, clientWidth: 180 });

    act(() => fireEvent.focus(button));

    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});
