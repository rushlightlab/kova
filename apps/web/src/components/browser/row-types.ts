import type { MouseEvent } from "react";
import type { MoveDropHandler } from "@/hooks/use-move-drop-target";

export interface BrowserItemRow {
  kind: "folder" | "file";
  key: string;
  name: string;
  size: number | null;
  itemCount: number | null;
  lastModified: string | null;
  modifiedMs?: number;
  modifiedLabel?: string;
}

/** Shared by the list and grid views so both behave the same way. */
export interface BrowserRowHandlers {
  onToggleSelect: (key: string, checked: boolean) => void;
  /** Plain click opens; Shift extends the selection; ⌘/Ctrl toggles it. */
  onRowClick?: (item: BrowserItemRow, index: number, event: MouseEvent) => void;
  /** Checkbox click; Shift selects the range from the last toggled row. */
  onCheckboxClick?: (item: BrowserItemRow, index: number, event: MouseEvent) => void;
  onOpenItem: (item: BrowserItemRow) => void;
  onDownloadFile: (key: string) => void;
  onDownloadFolder?: (prefix: string) => void;
  onShareFolder?: (key: string) => void;
  /** Keys dragged when a row starts dragging (null: the row can't be dragged). */
  getDragKeys?: (item: BrowserItemRow) => string[] | null;
  /** Rows dropped on a folder row. */
  onMoveDrop?: MoveDropHandler;
  /** Keyboard-focused row index (arrow keys), or -1. */
  focusedIndex?: number;
  /** Called while the last rendered row is close to the end of the loaded rows. */
  onNearEnd?: () => void;
}
