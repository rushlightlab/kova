/** Drag payload type for moving rows inside the browser (never confused with OS file drops). */
export const MOVE_DRAG_TYPE = "application/x-kova-move";

export function setMoveDragKeys(dataTransfer: DataTransfer, keys: readonly string[]): void {
  dataTransfer.setData(MOVE_DRAG_TYPE, JSON.stringify(keys));
  dataTransfer.setData("text/plain", keys.join("\n"));
  dataTransfer.effectAllowed = "move";
}

export function isMoveDrag(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes(MOVE_DRAG_TYPE);
}

export function isFileDrag(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes("Files");
}

export function readMoveDragKeys(dataTransfer: DataTransfer): string[] {
  try {
    // SAFETY: the payload is written by setMoveDragKeys as a JSON string array.
    const keys = JSON.parse(dataTransfer.getData(MOVE_DRAG_TYPE)) as string[];

    return Array.isArray(keys) ? keys.filter((k) => k.length > 0) : [];
  } catch {
    return [];
  }
}

/** Destination key when moving `key` into folder `targetPrefix` (keeps the base name). */
export function moveDestination(key: string, targetPrefix: string): string {
  const trimmed = key.endsWith("/") ? key.slice(0, -1) : key;
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);

  return `${targetPrefix}${name}${key.endsWith("/") ? "/" : ""}`;
}
