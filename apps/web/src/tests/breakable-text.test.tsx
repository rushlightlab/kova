import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BreakableText } from "@/components/breakable-text";

describe("BreakableText", () => {
  it("keeps the text intact and adds a soft break after each separator", () => {
    const { container } = render(
      <p>
        <BreakableText text="https://acct.r2.example.com/a-b" />
      </p>,
    );

    const p = container.querySelector("p")!;

    expect(p.textContent).toBe("https://acct.r2.example.com/a-b");
    // ":" + "//" (2) + "." (3) + "/" + "-" = 8 break points
    expect(p.querySelectorAll("wbr")).toHaveLength(8);
  });
});
