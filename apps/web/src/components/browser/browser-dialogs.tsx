import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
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
import { usePrefixPreview } from "@/hooks/use-prefix-preview";
import type { PrefixPreviewDto } from "@/lib/api";
import { describePreviewCount } from "@/lib/object-jobs";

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
  connectionId,
  bucket,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  keys: readonly string[];
  connectionId: string | null;
  bucket: string | null;
  /** Receives the folder preview so a folder delete job can show a progress total. */
  onConfirm: (preview: PrefixPreviewDto | null) => void | Promise<void>;
}) {
  const { fileCount, folderCount, summary } = describeSelection(keys);
  const prefixes = keys.filter((k) => k.endsWith("/"));
  const preview = usePrefixPreview(connectionId, bucket, prefixes, open && folderCount > 0);
  const counted = preview.data ? describePreviewCount(preview.data, fileCount) : null;

  const folderDetail =
    folderCount === 0 ? null : preview.isError ? (
      <span className="mt-2 block text-xs">
        Couldn&apos;t count the objects inside: everything under the selected folders will be
        deleted.
      </span>
    ) : counted ? (
      <span className="mt-2 block text-xs">
        This deletes <strong className="font-semibold text-foreground">{counted.detail}</strong>,
        including everything inside the selected folders. It runs in the background and you can
        follow it in the jobs tray.
      </span>
    ) : (
      <span className="mt-2 flex items-center gap-1.5 text-xs" aria-live="polite">
        <Loader2 className="h-3 w-3 animate-spin" />
        Counting objects in the selected folders…
      </span>
    );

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
          {folderDetail}
        </>
      }
      confirmLabel={
        counted
          ? `Delete ${counted.count} ${counted.count === "1" ? "object" : "objects"}`
          : `Delete ${keys.length === 1 ? "item" : `${keys.length} items`}`
      }
      onConfirm={() => onConfirm(preview.data ?? null)}
    />
  );
}
