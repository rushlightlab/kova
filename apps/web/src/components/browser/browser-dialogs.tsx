import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export function NewFolderDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Resolves true when the folder was created (the dialog then closes and resets). */
  onCreate: (name: string) => Promise<boolean>;
}) {
  const [name, setName] = useState("");

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (!name.trim()) return;

    if (await onCreate(name.trim())) {
      setName("");
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="font-display text-base font-bold">New folder</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="p-5">
            <Input
              mono
              required
              autoFocus
              aria-label="Folder name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="folder-name"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" size="sm">
              Create folder
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function describeSelection(keys: readonly string[]) {
  const folderCount = keys.filter((k) => k.endsWith("/")).length;
  const fileCount = keys.length - folderCount;
  const parts: string[] = [];

  if (fileCount > 0) parts.push(`${fileCount} file${fileCount === 1 ? "" : "s"}`);

  if (folderCount > 0) parts.push(`${folderCount} folder${folderCount === 1 ? "" : "s"}`);

  return { fileCount, folderCount, summary: parts.join(" and ") };
}

export function DeleteSelectionDialog({
  open,
  onOpenChange,
  keys,
  bucket,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  keys: readonly string[];
  bucket: string | null;
  onConfirm: () => void | Promise<void>;
}) {
  const { folderCount, summary } = describeSelection(keys);

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${summary || "selected items"}?`}
      description={
        <>
          Permanently delete {summary} from{" "}
          <span className="font-mono text-foreground">{bucket}</span>
          {folderCount > 0 ? ", including all nested objects inside the selected folders" : ""}?
          This cannot be undone.
        </>
      }
      confirmLabel={`Delete ${keys.length === 1 ? "item" : `${keys.length} items`}`}
      onConfirm={onConfirm}
    />
  );
}
