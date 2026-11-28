import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useBucketOptions } from "@/hooks/use-bucket-options";
import { usePrefixPreview } from "@/hooks/use-prefix-preview";
import { ApiError, objectJobsApi, type ConnectionDto, type JobDto } from "@/lib/api";
import { describePreviewCount, parseFolderPathInput } from "@/lib/object-jobs";

export interface RenameFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: Pick<ConnectionDto, "id" | "allowedBuckets">;
  bucket: string;
  /** The folder being renamed or moved, e.g. `photos/2023/`. */
  folderPrefix: string;
  /** Replacing existing files at the destination needs edit access. */
  canOverwrite: boolean;
  onStarted: (job: JobDto) => void;
}

const LABEL_CLASS = "font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground";

/**
 * Rename or move a folder (optionally to another bucket of the same
 * connection). Everything inside moves in a background job.
 */
export function RenameFolderDialog(props: RenameFolderDialogProps) {
  const { open, onOpenChange, folderPrefix } = props;
  const [saving, setSaving] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        {open && (
          <RenameFolderForm
            key={folderPrefix}
            {...props}
            saving={saving}
            onSavingChange={setSaving}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RenameFolderForm({
  connection,
  bucket,
  folderPrefix,
  canOverwrite,
  onStarted,
  saving,
  onSavingChange,
  onClose,
}: RenameFolderDialogProps & {
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onClose: () => void;
}) {
  const [path, setPath] = useState(folderPrefix.replace(/\/$/, ""));
  const [destBucket, setDestBucket] = useState(bucket);
  const [onConflict, setOnConflict] = useState<"skip" | "overwrite">("skip");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const buckets = useBucketOptions(connection.id, connection.allowedBuckets);
  const preview = usePrefixPreview(connection.id, bucket, [folderPrefix], true);
  const counted = preview.data ? describePreviewCount(preview.data) : null;

  useEffect(() => {
    const el = inputRef.current;

    if (!el) return;

    el.focus();

    const trimmed = folderPrefix.replace(/\/$/, "");

    el.setSelectionRange(trimmed.lastIndexOf("/") + 1, trimmed.length);
  }, [folderPrefix]);

  const parsed = parseFolderPathInput(path);
  const nextPrefix = "prefix" in parsed ? parsed.prefix : null;
  const unchanged = nextPrefix === folderPrefix && destBucket === bucket;
  const sameParent = nextPrefix !== null && parentOf(nextPrefix) === parentOf(folderPrefix);
  const verb = destBucket === bucket && sameParent ? "Rename" : "Move";

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if ("error" in parsed) {
      setErrorMsg(parsed.error);

      return;
    }

    if (unchanged) return;

    if (destBucket === bucket && parsed.prefix.startsWith(folderPrefix)) {
      setErrorMsg("A folder can't be moved into itself.");

      return;
    }

    onSavingChange(true);

    try {
      const { job } = await objectJobsApi.moveFolders({
        connectionId: connection.id,
        sourceBucket: bucket,
        destBucket,
        moves: [{ from: folderPrefix, to: parsed.prefix }],
        onConflict,
        estimatedTotal: preview.data && !preview.data.truncated ? preview.data.objects : null,
      });

      onStarted(job);
      toast.success(`${verb === "Rename" ? "Renaming" : "Moving"} folder in the background`);
      onClose();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : `${verb} failed`;

      setErrorMsg(msg);
    } finally {
      onSavingChange(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-base font-bold">
          Rename or move folder
        </DialogTitle>
        <DialogDescription className="text-xs">
          Moves everything inside{" "}
          <span className="font-mono text-foreground">
            {bucket}/{folderPrefix}
          </span>{" "}
          in the background. Each file is copied, checked, then removed from the old path.
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit}>
        <div className="space-y-3 p-5">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive"
            >
              {errorMsg}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="rename-folder-bucket" className={LABEL_CLASS}>
              Bucket
            </label>
            <Combobox
              id="rename-folder-bucket"
              aria-label="Destination bucket"
              options={buckets.options}
              loading={buckets.isLoading}
              value={destBucket}
              onValueChange={setDestBucket}
              disabled={saving}
              placeholder="Choose a bucket"
              searchPlaceholder="Search buckets..."
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="rename-folder-path" className={LABEL_CLASS}>
              Folder path
            </label>
            <Input
              ref={inputRef}
              id="rename-folder-path"
              mono
              disabled={saving}
              value={path}
              onChange={(e) => {
                setPath(e.target.value);

                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="parent/folder-name"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="rename-folder-conflict" className={LABEL_CLASS}>
              If a file already exists
            </label>
            <Select
              value={onConflict}
              onValueChange={(v) => setOnConflict(v === "overwrite" ? "overwrite" : "skip")}
              disabled={saving}
            >
              <SelectTrigger
                id="rename-folder-conflict"
                size="sm"
                className="h-8 w-full font-mono text-[11px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="skip" className="font-mono text-xs">
                  Skip it and keep the original
                </SelectItem>
                <SelectItem
                  value="overwrite"
                  disabled={!canOverwrite}
                  className="font-mono text-xs"
                >
                  {canOverwrite ? "Replace it" : "Replace it (needs edit access)"}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground" aria-live="polite">
            {counted
              ? `${counted.detail} will move.`
              : preview.isError
                ? "Couldn't count the objects in this folder."
                : "Counting objects…"}
          </p>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="signal"
            size="sm"
            disabled={saving || unchanged || !destBucket}
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{verb} folder</span>
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function parentOf(prefix: string): string {
  const trimmed = prefix.replace(/\/$/, "");
  const idx = trimmed.lastIndexOf("/");

  return idx === -1 ? "" : trimmed.slice(0, idx + 1);
}
