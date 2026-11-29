import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  buildRenamePlan,
  type RenamePlanRow,
  type RenameRowStatus,
  type RenameRule,
} from "@kova/shared/rename-plan";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ApiError, objectJobsApi, type BulkRenameConflictDto, type JobDto } from "@/lib/api";
import { cn } from "@/lib/utils";

/** Preview rows rendered at once; the summary counts always cover every file. */
export const PREVIEW_ROW_LIMIT = 200;

type RenameModeKind = RenameRule["kind"];

const MODES: readonly RenameModeKind[] = ["replace", "affix", "case"];

const MODE_LABELS: Record<RenameModeKind, string> = {
  replace: "Find & replace",
  affix: "Add text",
  case: "Change case",
};

const STATUS_ORDER: Record<RenameRowStatus, number> = {
  invalid: 0,
  duplicate: 1,
  conflict: 2,
  rename: 3,
  unchanged: 4,
};

const STATUS_LABELS: Record<RenameRowStatus, string> = {
  rename: "Rename",
  unchanged: "No change",
  conflict: "Exists",
  duplicate: "Duplicate",
  invalid: "Invalid",
};

const STATUS_BADGES: Record<RenameRowStatus, "signal" | "concrete" | "amber" | "destructive"> = {
  rename: "signal",
  unchanged: "concrete",
  conflict: "amber",
  duplicate: "destructive",
  invalid: "destructive",
};

const LABEL_CLASS = "font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground";

export interface BulkRenameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connectionId: string;
  bucket: string;
  /** Selected files. */
  keys: readonly string[];
  /** Selected folders, whose files can be included. */
  folders: readonly string[];
  /** Keys already in the open folder, used to flag "already exists" conflicts. */
  existingKeys: ReadonlySet<string>;
  /** Replacing existing files needs edit access. */
  canOverwrite: boolean;
  onStarted: (job: JobDto) => void;
}

/** Bulk rename with find & replace, prefix/suffix or case change and a live preview. */
export function BulkRenameDialog(props: BulkRenameDialogProps) {
  const { open, onOpenChange } = props;
  const [saving, setSaving] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-3xl">
        {open && (
          <BulkRenameForm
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

function nameOf(key: string): string {
  return key.slice(key.lastIndexOf("/") + 1);
}

/** Splits a new name into unchanged head, changed middle and unchanged tail for highlighting. */
export function diffParts(before: string, after: string): [string, string, string] {
  let start = 0;

  while (start < before.length && start < after.length && before[start] === after[start]) start++;

  let end = 0;

  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }

  return [
    after.slice(0, start),
    after.slice(start, after.length - end),
    after.slice(after.length - end),
  ];
}

function BulkRenameForm({
  connectionId,
  bucket,
  keys,
  folders,
  existingKeys,
  canOverwrite,
  onStarted,
  saving,
  onSavingChange,
  onClose,
}: BulkRenameDialogProps & {
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<RenameModeKind>("replace");
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(true);
  const [prefixText, setPrefixText] = useState("");
  const [suffixText, setSuffixText] = useState("");
  const [beforeExtension, setBeforeExtension] = useState(true);
  const [caseTo, setCaseTo] = useState<"lower" | "upper">("lower");
  const [includeFolders, setIncludeFolders] = useState(folders.length > 0);
  const [onConflict, setOnConflict] = useState<BulkRenameConflictDto>("skip");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const folderFiles = useQuery({
    queryKey: ["object-jobs", "list", connectionId, bucket, [...folders].sort()],
    queryFn: () => objectJobsApi.listFiles({ connectionId, bucket, prefixes: [...folders] }),
    enabled: includeFolders && folders.length > 0,
    staleTime: 15_000,
    retry: false,
  });

  const rule: RenameRule =
    mode === "replace"
      ? { kind: "replace", find, replace, regex, caseSensitive }
      : mode === "affix"
        ? { kind: "affix", prefix: prefixText, suffix: suffixText, beforeExtension }
        : { kind: "case", to: caseTo };

  const folderKeys = includeFolders ? (folderFiles.data?.objects ?? []).map((o) => o.key) : [];
  const knownKeys = new Set([...existingKeys, ...folderKeys]);
  const plan = buildRenamePlan([...keys, ...folderKeys], rule, knownKeys);

  const sortedRows = [...plan.rows].sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.sourceKey.localeCompare(b.sourceKey),
  );

  const blocked = plan.counts.duplicate + plan.counts.invalid;
  const loadingFolders = includeFolders && folderFiles.isLoading;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (plan.pairs.length === 0) return;

    onSavingChange(true);

    try {
      const { job } = await objectJobsApi.bulkRename({
        connectionId,
        bucket,
        items: plan.pairs,
        onConflict,
      });

      onStarted(job);
      toast.success(
        `Renaming ${plan.pairs.length.toLocaleString()} file${plan.pairs.length === 1 ? "" : "s"} in the background`,
      );
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : "Bulk rename failed");
    } finally {
      onSavingChange(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-base font-bold">Bulk rename</DialogTitle>
        <DialogDescription className="text-xs">
          Renames file names inside <span className="font-mono text-foreground">{bucket}</span>.
          Folder paths stay the same. Check the preview before applying.
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit}>
        <div className="space-y-4 p-5">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive"
            >
              {errorMsg}
            </div>
          )}

          <ToggleGroup
            type="single"
            value={mode}
            onValueChange={(next) => {
              if (next === "replace" || next === "affix" || next === "case") setMode(next);
            }}
            aria-label="Rename mode"
            className="inline-flex gap-0.5 rounded-md border border-input bg-background p-0.5"
          >
            {MODES.map((kind) => (
              <ToggleGroupItem
                key={kind}
                value={kind}
                className="h-7 rounded px-2.5 font-mono text-[11px] text-muted-foreground data-[state=on]:bg-foreground data-[state=on]:text-background"
              >
                {MODE_LABELS[kind]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          {mode === "replace" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                id="bulk-find"
                label="Find"
                value={find}
                onChange={setFind}
                placeholder={regex ? "IMG_(\\d+)" : "IMG_"}
              />
              <TextField
                id="bulk-replace"
                label="Replace with"
                value={replace}
                onChange={setReplace}
                placeholder={regex ? "photo-$1" : "photo-"}
              />
              <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
                <CheckField
                  id="bulk-regex"
                  label="Regular expression"
                  checked={regex}
                  onChange={setRegex}
                />
                <CheckField
                  id="bulk-case-sensitive"
                  label="Case sensitive"
                  checked={caseSensitive}
                  onChange={setCaseSensitive}
                />
              </div>
            </div>
          )}

          {mode === "affix" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                id="bulk-prefix"
                label="Add before"
                value={prefixText}
                onChange={setPrefixText}
                placeholder="2026-"
              />
              <TextField
                id="bulk-suffix"
                label="Add after"
                value={suffixText}
                onChange={setSuffixText}
                placeholder="-final"
              />
              <div className="sm:col-span-2">
                <CheckField
                  id="bulk-before-ext"
                  label="Add after the name, before the extension"
                  checked={beforeExtension}
                  onChange={setBeforeExtension}
                />
              </div>
            </div>
          )}

          {mode === "case" && (
            <ToggleGroup
              type="single"
              value={caseTo}
              onValueChange={(next) => {
                if (next === "lower" || next === "upper") setCaseTo(next);
              }}
              aria-label="Change case to"
              className="inline-flex gap-0.5 rounded-md border border-input bg-background p-0.5"
            >
              <ToggleGroupItem
                value="lower"
                className="h-7 rounded px-2.5 font-mono text-[11px] data-[state=on]:bg-foreground data-[state=on]:text-background"
              >
                lowercase
              </ToggleGroupItem>
              <ToggleGroupItem
                value="upper"
                className="h-7 rounded px-2.5 font-mono text-[11px] data-[state=on]:bg-foreground data-[state=on]:text-background"
              >
                UPPERCASE
              </ToggleGroupItem>
            </ToggleGroup>
          )}

          {folders.length > 0 && (
            <div className="space-y-1">
              <CheckField
                id="bulk-include-folders"
                label={`Include files inside the ${folders.length === 1 ? "selected folder" : `${folders.length} selected folders`}`}
                checked={includeFolders}
                onChange={setIncludeFolders}
              />
              {folderFiles.data?.truncated && includeFolders && (
                <p className="font-mono text-[10.5px] text-amber-600 dark:text-amber-400">
                  Only the first {folderFiles.data.limit.toLocaleString()} files inside the folders
                  are included.
                </p>
              )}
              {folderFiles.isError && includeFolders && (
                <p className="font-mono text-[10.5px] text-destructive">
                  Couldn&apos;t list the files inside the folders.
                </p>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div
              className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]"
              aria-live="polite"
            >
              <Badge variant="signal">{plan.counts.rename.toLocaleString()} to rename</Badge>
              {plan.counts.conflict > 0 && (
                <Badge variant="amber">{plan.counts.conflict} already exist</Badge>
              )}
              {plan.counts.duplicate > 0 && (
                <Badge variant="destructive">{plan.counts.duplicate} duplicate names</Badge>
              )}
              {plan.counts.invalid > 0 && (
                <Badge variant="destructive">{plan.counts.invalid} invalid</Badge>
              )}
              <Badge variant="concrete">{plan.counts.unchanged.toLocaleString()} unchanged</Badge>
              {loadingFolders && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            </div>

            {plan.error ? (
              <p role="alert" className="font-mono text-xs text-destructive">
                Invalid pattern: {plan.error}
              </p>
            ) : (
              <RenamePreviewTable rows={sortedRows} />
            )}

            {blocked > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Duplicate and invalid names are blocked and won&apos;t be renamed.
              </p>
            )}
          </div>

          <div className="space-y-1.5 sm:max-w-xs">
            <label htmlFor="bulk-conflict" className={LABEL_CLASS}>
              If a new name already exists
            </label>
            <Select
              value={onConflict}
              onValueChange={(v) =>
                setOnConflict(v === "overwrite" ? "overwrite" : v === "fail" ? "fail" : "skip")
              }
              disabled={saving}
            >
              <SelectTrigger
                id="bulk-conflict"
                size="sm"
                className="h-8 w-full font-mono text-[11px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="skip" className="font-mono text-xs">
                  Skip that file
                </SelectItem>
                <SelectItem value="fail" className="font-mono text-xs">
                  Stop without renaming anything
                </SelectItem>
                <SelectItem
                  value="overwrite"
                  disabled={!canOverwrite}
                  className="font-mono text-xs"
                >
                  {canOverwrite ? "Replace the existing file" : "Replace (needs edit access)"}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="signal"
            size="sm"
            disabled={saving || loadingFolders || plan.error !== null || plan.pairs.length === 0}
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>
              Rename {plan.pairs.length.toLocaleString()} file{plan.pairs.length === 1 ? "" : "s"}
            </span>
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className={LABEL_CLASS}>
        {label}
      </label>
      <Input
        id={id}
        mono
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}

function CheckField({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(Boolean(v))} />
      <Label htmlFor={id} className="text-xs font-normal">
        {label}
      </Label>
    </div>
  );
}

function RenamePreviewTable({ rows }: { rows: readonly RenamePlanRow[] }) {
  if (rows.length === 0) {
    return (
      <p className="rounded-md border border-dashed border-border px-3 py-4 text-center font-mono text-[11px] text-muted-foreground">
        No files to rename.
      </p>
    );
  }

  const shown = rows.slice(0, PREVIEW_ROW_LIMIT);

  return (
    <div className="max-h-72 overflow-auto rounded-md border border-border">
      <table className="w-full font-mono text-[11px]" aria-label="Rename preview">
        <thead className="sticky top-0 bg-muted text-left text-[10px] uppercase tracking-wider text-muted-foreground">
          <tr>
            <th className="w-24 px-2 py-1.5 font-medium">Status</th>
            <th className="px-2 py-1.5 font-medium">Current name</th>
            <th className="w-4" />
            <th className="px-2 py-1.5 font-medium">New name</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {shown.map((row) => {
            const before = nameOf(row.sourceKey);
            const after = nameOf(row.destKey);
            const [head, changed, tail] = diffParts(before, after);

            return (
              <tr
                key={row.sourceKey}
                className={cn(
                  row.status === "unchanged" && "text-muted-foreground",
                  (row.status === "duplicate" || row.status === "invalid") && "bg-destructive/5",
                  row.status === "conflict" && "bg-amber-500/5",
                )}
              >
                <td className="px-2 py-1 align-top">
                  <Badge variant={STATUS_BADGES[row.status]} title={row.message ?? undefined}>
                    {STATUS_LABELS[row.status]}
                  </Badge>
                </td>
                <td className="px-2 py-1 align-top break-all" title={row.sourceKey}>
                  {before}
                </td>
                <td className="py-1 align-top text-muted-foreground">
                  <ArrowRight className="mt-0.5 h-3 w-3" />
                </td>
                <td className="px-2 py-1 align-top break-all" title={row.message ?? row.destKey}>
                  {row.status === "unchanged" ? (
                    after
                  ) : (
                    <>
                      {head}
                      <mark className="rounded-sm bg-primary/15 px-px text-foreground">
                        {changed}
                      </mark>
                      {tail}
                    </>
                  )}
                  {row.message && (
                    <div className="text-[10px] text-muted-foreground">{row.message}</div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length > shown.length && (
        <p className="border-t border-border px-2 py-1.5 font-mono text-[10.5px] text-muted-foreground">
          Showing {shown.length} of {rows.length.toLocaleString()} files. Problems are listed first.
        </p>
      )}
    </div>
  );
}
