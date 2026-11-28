import { afterEach, describe, expect, it } from "vitest";
import { createPasteNamer, isEditableTarget, shouldIgnoreGlobalKeys } from "@/lib/keyboard";

describe("paste naming", () => {
  const at = new Date(2026, 10, 28, 10, 41, 7);

  it("names a pasted clipboard image after the paste time", () => {
    const name = createPasteNamer();
    const pasted = name(new File(["x"], "image.png", { type: "image/png" }), at);

    expect(pasted.name).toBe("screenshot-2026-11-28-at-10-41-07.png");
    expect(pasted.type).toBe("image/png");
  });

  it("gives two pastes in the same second different names", () => {
    const name = createPasteNamer();
    const first = name(new File(["a"], "image.png", { type: "image/png" }), at);
    const second = name(new File(["b"], "image.png", { type: "image/png" }), at);

    expect(first.name).not.toBe(second.name);
    expect(second.name).toBe("screenshot-2026-11-28-at-10-41-07-2.png");
  });

  it("keeps the real name of files pasted from a file manager", () => {
    const name = createPasteNamer();
    const file = new File(["x"], "quarterly-report.pdf", { type: "application/pdf" });

    expect(name(file, at)).toBe(file);
  });

  it("derives the extension from the MIME type when the pasted file has no name", () => {
    const name = createPasteNamer();

    expect(name(new File(["x"], "", { type: "image/jpeg" }), at).name).toBe(
      "screenshot-2026-11-28-at-10-41-07.jpg",
    );
  });
});

describe("global shortcut guard", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("treats inputs and text areas as typing targets", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const div = document.createElement("div");

    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(textarea)).toBe(true);
    expect(isEditableTarget(div)).toBe(false);
  });

  it("ignores page shortcuts while a dialog is open", () => {
    const target = document.createElement("div");
    document.body.append(target);

    expect(shouldIgnoreGlobalKeys(target)).toBe(false);

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.dataset.state = "open";
    document.body.append(dialog);

    expect(shouldIgnoreGlobalKeys(target)).toBe(true);
  });
});
