import { useEffect, useId, useState, type FormEvent } from "react";
import { Plus, Save, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { HintTooltip } from "@/components/ui/tooltip";
import { ApiError, objectsApi, type ObjectHeadDto } from "@/lib/api";

export interface MetadataValues {
  contentType: string;
  cacheControl: string;
  contentDisposition: string;
  custom: Array<{ k: string; v: string }>;
}

export function metadataFromHead(head: ObjectHeadDto): MetadataValues {
  return {
    contentType: head.contentType,
    cacheControl: head.cacheControl,
    contentDisposition: head.contentDisposition,
    custom: Object.entries(head.metadata).map(([k, v]) => ({ k, v })),
  };
}

export function metadataEqual(a: MetadataValues, b: MetadataValues): boolean {
  return (
    a.contentType === b.contentType &&
    a.cacheControl === b.cacheControl &&
    a.contentDisposition === b.contentDisposition &&
    a.custom.length === b.custom.length &&
    a.custom.every((pair, i) => pair.k === b.custom[i]?.k && pair.v === b.custom[i]?.v)
  );
}

const labelClass =
  "font-mono text-[10.5px] font-normal uppercase tracking-wider text-muted-foreground";

/**
 * Metadata editor for one object. Values come from the loaded HEAD response
 * (never from a previously inspected object), and Save stays disabled until they
 * have loaded. Reports unsaved edits through `onDirtyChange`.
 */
export function MetadataForm({
  connectionId,
  bucket,
  objectKey,
  head,
  canEdit,
  editDeniedReason,
  onDirtyChange,
  onSaved,
}: {
  connectionId: string;
  bucket: string;
  objectKey: string;
  head: ObjectHeadDto | undefined;
  canEdit: boolean;
  editDeniedReason: string | null;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => Promise<void> | void;
}) {
  const fieldId = useId();

  const [values, setValues] = useState<MetadataValues | null>(() =>
    head ? metadataFromHead(head) : null,
  );

  const [saving, setSaving] = useState(false);
  const baseline = head ? metadataFromHead(head) : null;
  const dirty = Boolean(values && baseline && !metadataEqual(values, baseline));

  // Fill from this object's HEAD once it has loaded; later refreshes never clobber edits.
  if (values === null && head) setValues(metadataFromHead(head));

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  if (!values) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading metadata">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="space-y-1.5">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-8 w-full" />
          </div>
        ))}
        <Button type="button" variant="signal" size="sm" className="w-full" disabled>
          <Save className="h-3.5 w-3.5" />
          <span>Save metadata</span>
        </Button>
      </div>
    );
  }

  const update = (next: Partial<MetadataValues>) => setValues({ ...values, ...next });

  const updatePair = (idx: number, next: Partial<{ k: string; v: string }>) =>
    update({ custom: values.custom.map((p, i) => (i === idx ? { ...p, ...next } : p)) });

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (!head || !canEdit) return;

    setSaving(true);

    try {
      const metadata: Record<string, string> = {};

      for (const pair of values.custom) {
        if (pair.k.trim()) metadata[pair.k.trim()] = pair.v;
      }

      await objectsApi.updateMetadata({
        connectionId,
        bucket,
        key: objectKey,
        contentType: values.contentType.trim() || "application/octet-stream",
        cacheControl: values.cacheControl.trim() || undefined,
        contentDisposition: values.contentDisposition.trim() || undefined,
        metadata,
      });
      toast.success("Metadata updated");
      await onSaved();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Metadata save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3" aria-label="Object metadata">
      <div className="space-y-1">
        <Label htmlFor={`${fieldId}-ct`} className={labelClass}>
          Content-Type
        </Label>
        <Input
          id={`${fieldId}-ct`}
          mono
          value={values.contentType}
          disabled={!canEdit}
          onChange={(e) => update({ contentType: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${fieldId}-cc`} className={labelClass}>
          Cache-Control
        </Label>
        <Input
          id={`${fieldId}-cc`}
          mono
          value={values.cacheControl}
          disabled={!canEdit}
          onChange={(e) => update({ cacheControl: e.target.value })}
          placeholder="public, max-age=3600"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${fieldId}-cd`} className={labelClass}>
          Content-Disposition
        </Label>
        <Input
          id={`${fieldId}-cd`}
          mono
          value={values.contentDisposition}
          disabled={!canEdit}
          onChange={(e) => update({ contentDisposition: e.target.value })}
          placeholder="inline"
        />
      </div>

      <div className="space-y-1.5 pt-1">
        <div className="flex items-center justify-between">
          <span className={labelClass}>Custom x-amz-meta-*</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={!canEdit}
            onClick={() => update({ custom: [...values.custom, { k: "", v: "" }] })}
          >
            <Plus className="h-3 w-3" />
            <span>Add</span>
          </Button>
        </div>
        {values.custom.map((pair, idx) => (
          <div key={idx} className="flex gap-1.5">
            <Input
              mono
              placeholder="key"
              aria-label={`Metadata key ${idx + 1}`}
              value={pair.k}
              disabled={!canEdit}
              onChange={(e) => updatePair(idx, { k: e.target.value })}
            />
            <Input
              mono
              placeholder="value"
              aria-label={`Metadata value ${idx + 1}`}
              value={pair.v}
              disabled={!canEdit}
              onChange={(e) => updatePair(idx, { v: e.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove metadata ${pair.k || idx + 1}`}
              disabled={!canEdit}
              onClick={() => update({ custom: values.custom.filter((_, i) => i !== idx) })}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
      </div>

      <div className="flex gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saving || !dirty || !baseline}
          onClick={() => setValues(baseline)}
        >
          Reset
        </Button>
        <HintTooltip content={editDeniedReason} wrapDisabled={!canEdit}>
          <Button
            type="submit"
            variant="signal"
            size="sm"
            className="flex-1"
            disabled={saving || !head || !canEdit || !dirty}
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? "Saving..." : "Save metadata"}</span>
          </Button>
        </HintTooltip>
      </div>
    </form>
  );
}
