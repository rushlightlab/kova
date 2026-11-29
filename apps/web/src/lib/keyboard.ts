/** True when the event target accepts text, so single-key shortcuts must not fire. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;

  const tag = target.tagName;

  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;

  if (target.isContentEditable) return true;

  return Boolean(target.closest(".cm-editor, [contenteditable='true']"));
}

const OPEN_OVERLAY_SELECTOR = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[role="menu"][data-state="open"]',
  '[role="listbox"][data-state="open"]',
  "[data-radix-popper-content-wrapper]",
].join(", ");

/** True while a dialog, sheet, menu or popover is open anywhere in the document. */
export function isOverlayOpen(doc: Document = document): boolean {
  return doc.querySelector(OPEN_OVERLAY_SELECTOR) !== null;
}

/**
 * Global browser shortcuts and paste-to-upload only apply to the page itself:
 * never while typing, and never while a dialog or popover is open.
 */
export function shouldIgnoreGlobalKeys(target: EventTarget | null): boolean {
  return isEditableTarget(target) || isOverlayOpen();
}

const GENERIC_PASTE_NAME = /^(image|blob|clipboard)?\.?(png|jpe?g|gif|webp|bmp|tiff?|avif|heic)?$/i;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** `2026-11-28-at-10-41-07` in local time. */
export function pasteTimestamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-at-${pad(
    date.getHours(),
  )}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

function extensionFor(file: File): string {
  const fromName = file.name.includes(".") ? file.name.split(".").pop()?.toLowerCase() : "";

  if (fromName) return fromName;

  const fromType = file.type.split("/")[1]?.split("+")[0]?.toLowerCase();

  return fromType === "jpeg" ? "jpg" : fromType || "png";
}

/**
 * Names pasted clipboard images `screenshot-YYYY-MM-DD-at-HH-MM-SS.png` so pastes
 * never overwrite each other (browsers name every pasted image `image.png`).
 * Files pasted from a file manager keep their real names. Repeated stamps within
 * the same second get a `-2`, `-3`… suffix.
 */
export function createPasteNamer() {
  let lastStamp = "";
  let sequence = 1;

  return (file: File, now: Date): File => {
    if (!GENERIC_PASTE_NAME.test(file.name)) return file;

    const stamp = pasteTimestamp(now);

    if (stamp === lastStamp) {
      sequence += 1;
    } else {
      lastStamp = stamp;
      sequence = 1;
    }

    const suffix = sequence > 1 ? `-${sequence}` : "";
    const name = `screenshot-${stamp}${suffix}.${extensionFor(file)}`;

    return new File([file], name, { type: file.type, lastModified: file.lastModified });
  };
}
