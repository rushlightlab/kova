import { useState, type FormEvent } from "react";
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
import {
  ApiError,
  objectJobsApi,
  type ConnectionDto,
  type CopyModeDto,
  type CopyPlanDto,
  type CopyRequestDto,
  type JobDto,
} from "@/lib/api";
import { parseFolderPathInput } from "@/lib/object-jobs";
import { formatBytes } from "@/lib/uploader";

const LABEL_CLASS = "font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground";

const MODE_LABELS: Record<CopyModeDto, string> = {
  "skip-existing": "Skip files that already exist",
  "newer-or-different": "Copy only newer or different-size files",
  overwrite: "Overwrite existing files",
};

const MODES: readonly CopyModeDto[] = ["skip-existing", "newer-or-different", "overwrite"];

export interface CopySource {
  connectionId: string;
  bucket: string;
  /** The open folder; copied paths keep their place below it. */
  base: string;
  keys: string[];
  prefixes: string[];
}

export interface CopyToDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connections: readonly ConnectionDto[];
  source: CopySource;
  onStarted: (job: JobDto) => void;
}

/** Copy the selection to a bucket on any connection, with a dry-run summary first. */
export function CopyToDialog(props: CopyToDialogProps) {
  const { open, onOpenChange } = props;
  const [saving, setSaving] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        {open && (
          <CopyToForm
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

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}

function describeSource(source: CopySource): string {
  const parts: string[] = [];

  if (source.keys.length > 0) parts.push(plural(source.keys.length, "file"));

  if (source.prefixes.length > 0) parts.push(plural(source.prefixes.length, "folder"));

  return parts.join(" and ");
}

function CopyToForm({
  connections,
  source,
  onStarted,
  saving,
  onSavingChange,
  onClose,
}: CopyToDialogProps & {
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onClose: () => void;
}) {
  const [destConnectionId, setDestConnectionId] = useState(source.connectionId);
  // Same-connection copies usually stay in the open bucket, so start there
  const [destBucket, setDestBucket] = useState(source.bucket);
  const [destFolder, setDestFolder] = useState(source.base.replace(/\/$/, ""));
  const [mode, setMode] = useState<CopyModeDto>("skip-existing");
  const [planned, setPlanned] = useState<{ request: string; plan: CopyPlanDto } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const destConnection = connections.find((c) => c.id === destConnectionId) ?? null;

  const buckets = useBucketOptions(
    destConnectionId,
    destConnection?.allowedBuckets,
    Boolean(destConnectionId),
  );

  const connectionOptions = connections.map((c) => ({ value: c.id, label: c.name }));
  const folder = destFolder.trim() === "" ? { prefix: "" } : parseFolderPathInput(destFolder);

  const request: CopyRequestDto | null =
    "prefix" in folder && destBucket
      ? {
          sourceConnectionId: source.connectionId,
          sourceBucket: source.bucket,
          sourceBase: source.base,
          keys: source.keys,
          prefixes: source.prefixes,
          destConnectionId,
          destBucket,
          destPrefix: folder.prefix,
          mode,
        }
      : null;

  const requestKey = request ? JSON.stringify(request) : null;
  const plan = planned && planned.request === requestKey ? planned.plan : null;

  const runDryRun = async () => {
    if (!request || !requestKey) return;

    setErrorMsg(null);
    setPlanning(true);

    try {
      const res = await objectJobsApi.copyPlan(request);

      setPlanned({ request: requestKey, plan: res.plan });
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : "Dry run failed");
    } finally {
      setPlanning(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if ("error" in folder) {
      setErrorMsg(folder.error);

      return;
    }

    if (!request || !plan) return;

    setErrorMsg(null);
    onSavingChange(true);

    try {
      const { job } = await objectJobsApi.copy({
        ...request,
        estimatedTotal: plan.truncated ? null : plan.copy.objects + plan.skip.objects,
      });

      onStarted(job);
      toast.success("Copy started in the background");
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : "Copy failed");
    } finally {
      onSavingChange(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-base font-bold">Copy to</DialogTitle>
        <DialogDescription className="text-xs">
          Copy {describeSource(source)} from{" "}
          <span className="font-mono text-foreground">
            {source.bucket}/{source.base}
          </span>{" "}
          to a bucket on any connection. Kova streams the data server-side and keeps content type,
          caching headers and custom metadata.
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

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="copy-connection" className={LABEL_CLASS}>
                Connection
              </label>
              <Combobox
                id="copy-connection"
                aria-label="Destination connection"
                options={connectionOptions}
                value={destConnectionId}
                onValueChange={(id) => {
                  setDestConnectionId(id);
                  setDestBucket(id === source.connectionId ? source.bucket : "");
                }}
                disabled={saving}
                placeholder="Choose a connection"
                searchPlaceholder="Search connections..."
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="copy-bucket" className={LABEL_CLASS}>
                Bucket
              </label>
              <Combobox
                id="copy-bucket"
                aria-label="Destination bucket"
                options={buckets.options}
                loading={buckets.isLoading}
                value={destBucket}
                onValueChange={setDestBucket}
                disabled={saving || !destConnectionId}
                allowCustom
                placeholder="Choose a bucket"
                searchPlaceholder="Search buckets..."
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="copy-folder" className={LABEL_CLASS}>
              Destination folder
            </label>
            <Input
              id="copy-folder"
              mono
              value={destFolder}
              disabled={saving}
              onChange={(e) => setDestFolder(e.target.value)}
              placeholder="Leave empty for the bucket root"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="copy-mode" className={LABEL_CLASS}>
              If a file already exists
            </label>
            <Select
              value={mode}
              onValueChange={(v) => setMode(MODES.find((m) => m === v) ?? "skip-existing")}
              disabled={saving}
            >
              <SelectTrigger id="copy-mode" size="sm" className="h-8 w-full font-mono text-[11px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODES.map((m) => (
                  <SelectItem key={m} value={m} className="font-mono text-xs">
                    {MODE_LABELS[m]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {mode !== "skip-existing" && (
              <p className="text-[11px] text-muted-foreground">
                Replacing files needs edit access to the destination folder.
              </p>
            )}
          </div>

          {"error" in folder && (
            <p className="font-mono text-[11px] text-destructive">{folder.error}</p>
          )}

          {plan ? (
            <CopyPlanSummary plan={plan} />
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Run a dry run to see what will be copied before starting.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!request || planning || saving}
            onClick={() => void runDryRun()}
          >
            {planning && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{plan ? "Run dry run again" : "Dry run"}</span>
          </Button>
          <Button
            type="submit"
            variant="signal"
            size="sm"
            disabled={!plan || saving || plan.copy.objects === 0}
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>Start copy</span>
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function CopyPlanSummary({ plan }: { plan: CopyPlanDto }) {
  const prefix = plan.truncated ? "At least " : "";

  return (
    <div
      aria-label="Dry run summary"
      role="status"
      className="grid gap-1 rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-[11px]"
    >
      <div className="flex justify-between gap-3">
        <span className="text-muted-foreground">To copy</span>
        <span className="text-foreground">
          {prefix}
          {plural(plan.copy.objects, "object")} · {formatBytes(plan.copy.bytes)}
        </span>
      </div>
      {plan.overwrite.objects > 0 && (
        <div className="flex justify-between gap-3">
          <span className="text-muted-foreground">Replacing existing</span>
          <span className="text-amber-600 dark:text-amber-400">
            {plural(plan.overwrite.objects, "object")} · {formatBytes(plan.overwrite.bytes)}
          </span>
        </div>
      )}
      <div className="flex justify-between gap-3">
        <span className="text-muted-foreground">To skip</span>
        <span className="text-foreground">
          {plural(plan.skip.objects, "object")} · {formatBytes(plan.skip.bytes)}
        </span>
      </div>
      {plan.truncated && (
        <p className="pt-1 text-[10.5px] text-muted-foreground">
          The dry run looked at the first {plan.scanned.toLocaleString()} objects. The copy itself
          handles everything.
        </p>
      )}
    </div>
  );
}
