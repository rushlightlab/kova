import { useId, useState, type FormEvent } from "react";
import {
  Check,
  Copy,
  Dices,
  Eye,
  EyeOff,
  File,
  Folder,
  Link2,
  Lock,
  LockOpen,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field-label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useBucketOptions } from "@/hooks/use-bucket-options";
import { ShareQrCode } from "@/components/share-qr-code";
import { ApiError, sharesApi, type ShareLinkDto } from "@/lib/api";
import { describeUploadLimits, formatAllowedTypes, parseAllowedTypes } from "@/lib/share-limits";
import { resolveShareUrl } from "@/lib/share-url";

type ShareUpdateBody = Parameters<typeof sharesApi.update>[1];

const MB = 1024 * 1024;
const MAX_FILE_SIZE_MB = 5 * 1024; // single presigned PUT limit (5 GiB)

const PASSCODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/**
 * Generates an unambiguous 8-character passcode formatted as `xxxx-xxxx`.
 */
export function generateSharePasscode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let raw = "";

  for (let i = 0; i < bytes.length; i++) {
    raw += PASSCODE_ALPHABET[bytes[i]! % PASSCODE_ALPHABET.length]!;
  }

  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export interface ShareLinkTarget {
  connectionId: string;
  connectionName?: string;
  bucket: string;
  prefix: string;
  targetKind: "object" | "folder";
}

export interface ShareDialogConnection {
  id: string;
  name: string;
  allowedBuckets?: string[] | null;
}

export interface ShareLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target?: ShareLinkTarget | null;
  existingShare?: ShareLinkDto | null;
  connections?: ShareDialogConnection[];
  onChanged: () => Promise<void> | void;
}

type ExpiryPreset = "keep" | "24h" | "7d" | "30d" | "never" | "custom";

const CREATE_EXPIRY_OPTIONS: ReadonlyArray<{ id: Exclude<ExpiryPreset, "keep">; label: string }> = [
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "never", label: "Never" },
  { id: "custom", label: "Custom" },
];

const EDIT_EXPIRY_OPTIONS: ReadonlyArray<{ id: ExpiryPreset; label: string }> = [
  { id: "keep", label: "Keep" },
  ...CREATE_EXPIRY_OPTIONS,
];

/** One-line summary under the created link: expiry plus upload limits when set. */
function describeShareSummary(
  expiresAt: number | null,
  maxFileSize: number | null,
  allowedExtensions: string[] | null,
): string {
  const expiryText = expiresAt
    ? `Expires ${new Date(expiresAt).toLocaleDateString()}`
    : "Never expires";

  const limits = describeUploadLimits({ maxFileSize, allowedExtensions });

  return limits ? `${expiryText} · ${limits}` : expiryText;
}

function formatTargetDisplay(bucket: string, prefix: string, targetKind: "object" | "folder") {
  if (!prefix) return `${bucket}/`;

  if (targetKind === "folder") {
    const clean = prefix.endsWith("/") ? prefix : `${prefix}/`;

    return `${bucket}/${clean}`;
  }

  return `${bucket}/${prefix}`;
}

export function ShareLinkDialog({
  open,
  onOpenChange,
  target = null,
  existingShare = null,
  connections = [],
  onChanged,
}: ShareLinkDialogProps) {
  const innerKey = target
    ? `target:${target.connectionId}:${target.bucket}:${target.prefix}:${target.targetKind}`
    : existingShare
      ? `edit:${existingShare.id}`
      : "new";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-1rem)] flex-col sm:max-w-lg">
        {open && (
          <ShareLinkDialogInner
            key={innerKey}
            target={target}
            existingShare={existingShare}
            connections={connections}
            onChanged={onChanged}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface ShareTargetPickerProps {
  connections: ShareDialogConnection[];
  connectionId: string;
  bucket: string;
  prefix: string;
  onConnectionChange: (connectionId: string) => void;
  onBucketChange: (bucket: string) => void;
  onPrefixChange: (prefix: string) => void;
}

function ShareTargetPicker({
  connections,
  connectionId,
  bucket,
  prefix,
  onConnectionChange,
  onBucketChange,
  onPrefixChange,
}: ShareTargetPickerProps) {
  const fieldId = useId();

  const selectedConn = connections.find((c) => c.id === connectionId);

  const buckets = useBucketOptions(connectionId, selectedConn?.allowedBuckets);

  const connectionOptions: ComboboxOption[] = connections.map((c) => ({
    value: c.id,
    label: c.name,
  }));

  return (
    <>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${fieldId}-connection`}>Connection</FieldLabel>
        <Combobox
          id={`${fieldId}-connection`}
          aria-label="Connection"
          options={connectionOptions}
          value={connectionId}
          onValueChange={onConnectionChange}
          placeholder="Select connection..."
          searchPlaceholder="Search connections..."
          emptyText="No connections found."
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${fieldId}-bucket`}>Bucket</FieldLabel>
          <Combobox
            id={`${fieldId}-bucket`}
            aria-label="Bucket"
            options={buckets.options}
            value={bucket}
            onValueChange={onBucketChange}
            loading={buckets.isLoading}
            allowCustom
            placeholder={buckets.isLoading ? "Loading buckets..." : "Select a bucket..."}
            searchPlaceholder="Search buckets..."
            emptyText="No buckets found."
          />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${fieldId}-prefix`}>Folder path (optional)</FieldLabel>
          <Input
            id={`${fieldId}-prefix`}
            mono
            value={prefix}
            onChange={(e) => onPrefixChange(e.target.value)}
            placeholder="reports/2026/"
          />
        </div>
      </div>
    </>
  );
}

function ShareLinkDialogInner({
  target,
  existingShare,
  connections,
  onChanged,
  onClose,
}: {
  target: ShareLinkTarget | null;
  existingShare: ShareLinkDto | null;
  connections: ShareDialogConnection[];
  onChanged: () => Promise<void> | void;
  onClose: () => void;
}) {
  const fieldId = useId();

  const isEdit = existingShare !== null;

  const resolvedTargetKind: "object" | "folder" = existingShare
    ? (existingShare.targetKind ??
      (existingShare.prefix && !existingShare.prefix.endsWith("/") ? "object" : "folder"))
    : (target?.targetKind ?? "folder");

  const [connectionId, setConnectionId] = useState(
    existingShare?.connectionId ?? target?.connectionId ?? connections[0]?.id ?? "",
  );

  const [bucket, setBucket] = useState(existingShare?.bucket ?? target?.bucket ?? "");
  const [prefix, setPrefix] = useState(existingShare?.prefix ?? target?.prefix ?? "");

  const [mode, setMode] = useState<"download" | "upload" | "both">(
    existingShare?.mode ?? "download",
  );

  const [passcode, setPasscode] = useState("");
  const [showPasscode, setShowPasscode] = useState(false);
  const [removePasscode, setRemovePasscode] = useState(false);
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>(isEdit ? "keep" : "7d");
  const [customHours, setCustomHours] = useState("72");

  const [maxDownloads, setMaxDownloads] = useState(
    existingShare?.maxDownloads ? String(existingShare.maxDownloads) : "",
  );

  const [maxFileSizeMb, setMaxFileSizeMb] = useState(
    existingShare?.maxFileSize
      ? String(Math.round((existingShare.maxFileSize / MB) * 100) / 100)
      : "",
  );

  const [allowedTypes, setAllowedTypes] = useState(
    formatAllowedTypes(existingShare?.allowedExtensions),
  );

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [createdResult, setCreatedResult] = useState<{
    url: string;
    passcode: string | null;
    isEdit: boolean;
    summary: string;
  } | null>(null);

  const copyWithFeedback = async (value: string, key: string, message: string) => {
    await navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    toast.success(message);
    setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 1500);
  };

  const resolveExpiresInHours = (): number | null | undefined | "INVALID" => {
    if (expiryPreset === "keep") return undefined;

    if (expiryPreset === "24h") return 24;

    if (expiryPreset === "7d") return 168;

    if (expiryPreset === "30d") return 720;

    if (expiryPreset === "never") return null;

    const parsed = Number(customHours);

    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 8760) {
      return "INVALID";
    }

    return parsed;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!fixedTarget && !bucket.trim()) {
      setErrorMsg("Please select a bucket.");

      return;
    }

    const trimmedPasscode = passcode.trim();

    if (trimmedPasscode.length > 0 && trimmedPasscode.length < 4) {
      setErrorMsg("Passcode must be at least 4 characters.");

      return;
    }

    if (trimmedPasscode.length > 128) {
      setErrorMsg("Passcode must be 128 characters or fewer.");

      return;
    }

    const expiresInHours = resolveExpiresInHours();

    if (expiresInHours === "INVALID") {
      setErrorMsg("Custom expiry must be a whole number of hours between 1 and 8760.");

      return;
    }

    const trimmedMax = maxDownloads.trim();
    let parsedMaxDownloads: number | null = null;

    if (trimmedMax !== "") {
      const n = Number(trimmedMax);

      if (!Number.isInteger(n) || n < 1 || n > 1_000_000) {
        setErrorMsg("Max downloads must be a whole number between 1 and 1,000,000.");

        return;
      }

      parsedMaxDownloads = n;
    }

    const effectiveMode = resolvedTargetKind === "object" ? "download" : mode;
    const acceptsUploads = effectiveMode !== "download";
    let parsedMaxFileSize: number | null = null;
    let parsedAllowedTypes: string[] | null = null;

    if (acceptsUploads) {
      const trimmedSize = maxFileSizeMb.trim();

      if (trimmedSize !== "") {
        const mb = Number(trimmedSize);

        if (!Number.isFinite(mb) || mb <= 0 || mb > MAX_FILE_SIZE_MB) {
          setErrorMsg(`Max file size must be between 0 and ${MAX_FILE_SIZE_MB} MB.`);

          return;
        }

        parsedMaxFileSize = Math.max(1, Math.round(mb * MB));
      }

      const types = parseAllowedTypes(allowedTypes);

      if (types === "INVALID") {
        setErrorMsg("Allowed types must be file extensions like pdf, png, jpg.");

        return;
      }

      parsedAllowedTypes = types;
    }

    const summaryExpiresAt =
      expiresInHours === undefined
        ? (existingShare?.expiresAt ?? null)
        : expiresInHours === null
          ? null
          : Date.now() + expiresInHours * 3600_000;

    const summary = describeShareSummary(
      summaryExpiresAt,
      acceptsUploads ? parsedMaxFileSize : null,
      acceptsUploads ? parsedAllowedTypes : null,
    );

    setSaving(true);

    try {
      if (existingShare) {
        const updatePayload: ShareUpdateBody = {
          mode: effectiveMode,
          maxDownloads: parsedMaxDownloads,
        };

        // Upload limits are only sent for links that accept uploads (download links keep them)
        if (acceptsUploads) {
          updatePayload.maxFileSize = parsedMaxFileSize;
          updatePayload.allowedExtensions = parsedAllowedTypes;
        }

        if (removePasscode) {
          updatePayload.password = null;
        } else if (trimmedPasscode) {
          updatePayload.password = trimmedPasscode;
        }

        if (expiresInHours !== undefined) {
          updatePayload.expiresInHours = expiresInHours;
        }

        const res = await sharesApi.update(existingShare.id, updatePayload);

        if (trimmedPasscode) {
          const resolvedUrl = resolveShareUrl(res.share);

          setCreatedResult({
            url: resolvedUrl,
            passcode: trimmedPasscode,
            isEdit: true,
            summary,
          });
          await navigator.clipboard?.writeText(resolvedUrl).catch(() => {});
          await onChanged();
          toast.success("Passcode updated & share link copied");
        } else {
          await onChanged();
          toast.success(removePasscode ? "Passcode removed from share link" : "Share link updated");
          onClose();
        }
      } else {
        const effectiveConnId = connectionId || connections[0]?.id || "";
        const trimmedPrefix = prefix.trim();

        const effectivePrefix = target
          ? target.prefix
          : trimmedPrefix
            ? trimmedPrefix.endsWith("/")
              ? trimmedPrefix
              : `${trimmedPrefix}/`
            : "";

        const createBody: Parameters<typeof sharesApi.create>[0] = {
          connectionId: effectiveConnId,
          bucket: bucket.trim(),
          prefix: effectivePrefix,
          targetKind: resolvedTargetKind,
          mode: effectiveMode,
          password: trimmedPasscode || null,
          expiresInHours: expiresInHours === undefined ? 168 : expiresInHours,
          maxDownloads: parsedMaxDownloads,
        };

        if (acceptsUploads) {
          createBody.maxFileSize = parsedMaxFileSize;
          createBody.allowedExtensions = parsedAllowedTypes;
        }

        const res = await sharesApi.create(createBody);

        const resolvedUrl = resolveShareUrl(res.share);

        setCreatedResult({
          url: resolvedUrl,
          passcode: trimmedPasscode || null,
          isEdit: false,
          summary,
        });
        await navigator.clipboard?.writeText(resolvedUrl).catch(() => {});
        await onChanged();
        toast.success("Share link created & copied to clipboard");
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Failed to save share link";
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async () => {
    if (!existingShare) return;
    setRevoking(true);

    try {
      await sharesApi.revoke(existingShare.id);
      await onChanged();
      toast.success("Share link revoked");
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to revoke share link");
    } finally {
      setRevoking(false);
    }
  };

  if (createdResult) {
    return (
      <>
        <DialogHeader className="shrink-0">
          <DialogTitle className="font-display text-base font-bold">
            {createdResult.isEdit ? "Passcode updated" : "Share link ready"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {createdResult.passcode
              ? "Share both the link and passcode with your recipient."
              : "The share URL has been copied to your clipboard."}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto p-4 sm:p-5">
          <div className="flex flex-wrap items-start gap-4">
            <ShareQrCode url={createdResult.url} className="shrink-0" />
            <div className="min-w-0 flex-1 basis-48 space-y-1.5">
              <div className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Share URL
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-input bg-muted/40 p-2">
                <Link2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                  {createdResult.url}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    void copyWithFeedback(createdResult.url, "url", "Copied share URL")
                  }
                >
                  {copiedKey === "url" ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>Copy</span>
                </Button>
              </div>
              {createdResult.summary && (
                <p className="font-mono text-[11px] text-muted-foreground">
                  {createdResult.summary}
                </p>
              )}
            </div>
          </div>

          {createdResult.passcode && (
            <div className="space-y-1.5 rounded-lg border border-amber-500/25 bg-amber-500/5 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-wider text-amber-700 dark:text-amber-400">
                  <Lock className="h-3 w-3" />
                  <span>Passcode</span>
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    void copyWithFeedback(createdResult.passcode!, "passcode", "Copied passcode")
                  }
                >
                  {copiedKey === "passcode" ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>Copy passcode</span>
                </Button>
              </div>
              <div className="rounded border border-border bg-background px-2.5 py-1.5 font-mono text-sm font-medium tracking-wide text-foreground select-all">
                {createdResult.passcode}
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                For security, this passcode cannot be viewed again after closing this window.
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0">
          {createdResult.passcode && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void copyWithFeedback(
                  `${createdResult.url}\nPasscode: ${createdResult.passcode}`,
                  "both",
                  "Copied link & passcode",
                )
              }
            >
              {copiedKey === "both" ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>Copy link &amp; passcode</span>
            </Button>
          )}
          <Button type="button" variant="signal" size="sm" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </>
    );
  }

  const fixedTarget = Boolean(existingShare || target);
  const displayTarget = formatTargetDisplay(bucket, prefix, resolvedTargetKind);
  const existingShareUrl = existingShare ? resolveShareUrl(existingShare) : "";

  const existingLimitsText =
    existingShare && existingShare.mode !== "download"
      ? describeUploadLimits({
          maxFileSize: existingShare.maxFileSize ?? null,
          allowedExtensions: existingShare.allowedExtensions ?? null,
        })
      : "";

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle className="font-display text-base font-bold">
          {isEdit ? "Manage share link" : "Create share link"}
        </DialogTitle>
        <DialogDescription className="text-xs">
          Share one file or folder without exposing your storage credentials.
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto p-4 sm:p-5">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive"
            >
              {errorMsg}
            </div>
          )}

          {fixedTarget ? (
            <div className="space-y-2 rounded-lg border border-border bg-muted/35 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 font-mono text-xs font-medium text-foreground">
                  {resolvedTargetKind === "folder" ? (
                    <Folder strokeWidth={1.5} className="h-4 w-4 shrink-0 text-primary" />
                  ) : (
                    <File strokeWidth={1.5} className="h-4 w-4 shrink-0 text-primary" />
                  )}
                  <span className="truncate" title={displayTarget}>
                    {displayTarget}
                  </span>
                </div>
                {target?.connectionName && (
                  <Badge variant="concrete" className="shrink-0">
                    {target.connectionName}
                  </Badge>
                )}
              </div>

              {existingShare && (
                <div className="space-y-2 border-t border-border/70 pt-2">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-muted-foreground">
                      {existingShareUrl}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        void copyWithFeedback(existingShareUrl, "existing-url", "Copied share URL")
                      }
                    >
                      {copiedKey === "existing-url" ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>Copy</span>
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] text-muted-foreground">
                    {existingShare.passwordProtected ? (
                      <Badge variant="amber">
                        <Lock className="h-2.5 w-2.5" />
                        Passcode
                      </Badge>
                    ) : (
                      <Badge variant="concrete">Public</Badge>
                    )}
                    <span>
                      {existingShare.downloadCount}
                      {existingShare.maxDownloads ? ` / ${existingShare.maxDownloads}` : ""}{" "}
                      downloads
                    </span>
                    <span>
                      ·{" "}
                      {existingShare.expiresAt
                        ? `exp ${new Date(existingShare.expiresAt).toLocaleDateString()}`
                        : "no expiry"}
                    </span>
                    {existingLimitsText && <span>· {existingLimitsText}</span>}
                  </div>
                  {existingShareUrl && <ShareQrCode url={existingShareUrl} />}
                </div>
              )}
            </div>
          ) : (
            <ShareTargetPicker
              connections={connections}
              connectionId={connectionId || connections[0]?.id || ""}
              bucket={bucket}
              prefix={prefix}
              onConnectionChange={(nextConnId) => {
                setConnectionId(nextConnId);
                setBucket("");
              }}
              onBucketChange={setBucket}
              onPrefixChange={setPrefix}
            />
          )}

          {/* Passcode Section */}
          <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="share-passcode-input"
                className="flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground"
              >
                <Lock className="h-3 w-3 text-primary" />
                <span>
                  {isEdit && existingShare?.passwordProtected
                    ? "Passcode (active)"
                    : "Passcode (optional)"}
                </span>
              </label>

              {isEdit && existingShare?.passwordProtected && !removePasscode && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="text-destructive hover:text-destructive"
                  onClick={() => {
                    setRemovePasscode(true);
                    setPasscode("");
                  }}
                >
                  <LockOpen className="h-3 w-3" />
                  <span>Remove passcode</span>
                </Button>
              )}
            </div>

            {removePasscode ? (
              <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs">
                <span className="text-destructive">
                  Passcode will be removed—anyone with the URL will access this link directly.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => setRemovePasscode(false)}
                >
                  Undo
                </Button>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Input
                      id="share-passcode-input"
                      mono
                      type={showPasscode ? "text" : "password"}
                      autoComplete="new-password"
                      value={passcode}
                      onChange={(e) => {
                        setPasscode(e.target.value);

                        if (removePasscode) setRemovePasscode(false);
                      }}
                      placeholder={
                        isEdit && existingShare?.passwordProtected
                          ? "Enter new passcode to rotate"
                          : "Leave blank for public access"
                      }
                      className="pr-9"
                    />
                    <button
                      type="button"
                      aria-label={showPasscode ? "Hide passcode" : "Show passcode"}
                      onClick={() => setShowPasscode((v) => !v)}
                      className="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground hover:text-foreground"
                    >
                      {showPasscode ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setPasscode(generateSharePasscode());
                      setShowPasscode(true);
                      setRemovePasscode(false);
                    }}
                  >
                    <Dices className="h-3.5 w-3.5" />
                    <span>Generate</span>
                  </Button>
                </div>

                <p className="text-[11px] text-muted-foreground">
                  {isEdit && existingShare?.passwordProtected && passcode.trim()
                    ? "Changing the passcode signs out anyone currently unlocked. Minimum 4 characters."
                    : "Minimum 4 characters. Stored securely and cannot be viewed again later."}
                </p>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <FieldLabel htmlFor={`${fieldId}-mode`}>Access mode</FieldLabel>
              {resolvedTargetKind === "object" ? (
                <div
                  id={`${fieldId}-mode`}
                  className="flex h-8 items-center rounded-md border border-input bg-muted/40 px-2.5 font-mono text-xs text-muted-foreground"
                >
                  Download only
                </div>
              ) : (
                <Select
                  value={mode}
                  onValueChange={(next) => {
                    if (next === "download" || next === "upload" || next === "both") {
                      setMode(next);
                    }
                  }}
                >
                  <SelectTrigger
                    id={`${fieldId}-mode`}
                    size="sm"
                    aria-label="Access mode"
                    className="h-8 w-full font-mono text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="download" className="font-mono text-xs">
                      Download only
                    </SelectItem>
                    <SelectItem value="upload" className="font-mono text-xs">
                      Upload only
                    </SelectItem>
                    <SelectItem value="both" className="font-mono text-xs">
                      Download &amp; upload
                    </SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="space-y-1">
              <label
                htmlFor="share-max-downloads"
                className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground"
              >
                Max downloads
              </label>
              <Input
                id="share-max-downloads"
                mono
                type="number"
                min={1}
                max={1_000_000}
                value={maxDownloads}
                onChange={(e) => setMaxDownloads(e.target.value)}
                placeholder="Unlimited"
              />
            </div>
          </div>

          {resolvedTargetKind === "folder" && mode !== "download" && (
            <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
              <div className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Upload limits
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor="share-max-file-size"
                    className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground"
                  >
                    Max file size (MB)
                  </label>
                  <Input
                    id="share-max-file-size"
                    mono
                    type="number"
                    min={1}
                    max={MAX_FILE_SIZE_MB}
                    step="any"
                    value={maxFileSizeMb}
                    onChange={(e) => setMaxFileSizeMb(e.target.value)}
                    placeholder="No limit (5 GB)"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="share-allowed-types"
                    className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground"
                  >
                    Allowed types
                  </label>
                  <Input
                    id="share-allowed-types"
                    mono
                    value={allowedTypes}
                    onChange={(e) => setAllowedTypes(e.target.value)}
                    placeholder="Any type, e.g. .pdf, .jpg"
                  />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Uploads never replace existing files: duplicates are saved as “name (2).ext”. Kova
                sets the stored file type, so uploaded HTML or SVG is never served as a web page.
              </p>
            </div>
          )}

          <div className="space-y-1.5">
            <FieldLabel id={`${fieldId}-expires`} asChild>
              <span>Expires</span>
            </FieldLabel>
            <div
              role="group"
              aria-labelledby={`${fieldId}-expires`}
              className="flex flex-wrap gap-1.5"
            >
              {(isEdit ? EDIT_EXPIRY_OPTIONS : CREATE_EXPIRY_OPTIONS).map((opt) => {
                const active = expiryPreset === opt.id;

                return (
                  <Button
                    key={opt.id}
                    type="button"
                    variant={active ? "ink" : "outline"}
                    size="xs"
                    aria-pressed={active}
                    onClick={() => setExpiryPreset(opt.id)}
                  >
                    {opt.label}
                  </Button>
                );
              })}
            </div>
            {expiryPreset === "custom" && (
              <div className="flex items-center gap-2 pt-1">
                <Input
                  mono
                  type="number"
                  min={1}
                  max={8760}
                  value={customHours}
                  onChange={(e) => setCustomHours(e.target.value)}
                  className="w-28"
                  aria-label="Custom expiry hours"
                />
                <span className="font-mono text-xs text-muted-foreground">hours (1–8760)</span>
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="shrink-0 items-center justify-between gap-2 sm:justify-between">
          <div>
            {isEdit &&
              (confirmRevoke ? (
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={revoking}
                    onClick={() => void handleRevoke()}
                  >
                    {revoking ? "Revoking..." : "Confirm revoke"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={revoking}
                    onClick={() => setConfirmRevoke(false)}
                  >
                    Keep
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  onClick={() => setConfirmRevoke(true)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Revoke</span>
                </Button>
              ))}
          </div>

          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" size="sm" disabled={saving || revoking}>
              {saving ? "Saving..." : isEdit ? "Save changes" : "Create share link"}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </>
  );
}
