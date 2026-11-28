import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError, objectsApi } from "@/lib/api";

export interface RenameObjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connectionId: string;
  bucket: string;
  objectKey: string;
  onRenamed: (newKey: string) => void;
}

function parentPrefixOf(key: string): string {
  const idx = key.lastIndexOf("/");

  return idx === -1 ? "" : key.slice(0, idx + 1);
}

function validateObjectKeyInput(raw: string): string | null {
  if (!raw) {
    return "File path cannot be empty.";
  }

  if (raw.startsWith("/")) {
    return 'File path cannot start with "/".';
  }

  if (raw.endsWith("/")) {
    return 'File path cannot end with "/".';
  }

  if (raw.includes("\\")) {
    return 'File path cannot contain "\\".';
  }

  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);

    if (code <= 0x1f || code === 0x7f) {
      return "File path cannot contain control characters.";
    }
  }

  const segments = raw.split("/");

  if (segments.some((seg) => seg === "." || seg === "..")) {
    return 'File path cannot contain "." or ".." path segments.';
  }

  return null;
}

export function RenameObjectDialog({
  open,
  onOpenChange,
  connectionId,
  bucket,
  objectKey,
  onRenamed,
}: RenameObjectDialogProps) {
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
          <RenameObjectDialogInner
            key={objectKey}
            connectionId={connectionId}
            bucket={bucket}
            objectKey={objectKey}
            saving={saving}
            onSavingChange={setSaving}
            onRenamed={onRenamed}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface RenameObjectDialogInnerProps {
  connectionId: string;
  bucket: string;
  objectKey: string;
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onRenamed: (newKey: string) => void;
  onClose: () => void;
}

function RenameObjectDialogInner({
  connectionId,
  bucket,
  objectKey,
  saving,
  onSavingChange,
  onRenamed,
  onClose,
}: RenameObjectDialogInnerProps) {
  const [nextKey, setNextKey] = useState(objectKey);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = inputRef.current;

    if (!el) return;

    el.focus();

    const nameStart = objectKey.lastIndexOf("/") + 1;
    const lastDot = objectKey.lastIndexOf(".");
    const nameEnd = lastDot > nameStart ? lastDot : objectKey.length;

    el.setSelectionRange(nameStart, nameEnd);
  }, [objectKey]);

  const trimmed = nextKey.trim();
  const isMove = trimmed.length > 0 && parentPrefixOf(trimmed) !== parentPrefixOf(objectKey);
  const submitDisabled = saving || trimmed.length === 0 || trimmed === objectKey;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (trimmed === objectKey) {
      return;
    }

    const validationError = validateObjectKeyInput(trimmed);

    if (validationError) {
      setErrorMsg(validationError);

      return;
    }

    onSavingChange(true);

    try {
      await objectsApi.rename({
        connectionId,
        bucket,
        sourceKey: objectKey,
        destKey: trimmed,
      });

      toast.success(isMove ? "Object moved" : "Object renamed");
      onRenamed(trimmed);
      onClose();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Rename failed";

      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      onSavingChange(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-base font-bold">Rename or move file</DialogTitle>
        <DialogDescription className="text-xs">
          Change the name or folder path inside{" "}
          <span className="font-mono text-foreground">{bucket}</span>.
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
            <label
              htmlFor="rename-object-key"
              className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground"
            >
              File path
            </label>
            <Input
              ref={inputRef}
              id="rename-object-key"
              mono
              disabled={saving}
              value={nextKey}
              onChange={(e) => {
                setNextKey(e.target.value);

                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="folder/filename.ext"
            />
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Change the folder path to move this file into another folder.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="signal" size="sm" disabled={submitDisabled}>
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{isMove ? "Move file" : "Rename"}</span>
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
