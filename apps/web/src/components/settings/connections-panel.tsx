import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Folder,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { PROVIDER_KINDS, PROVIDER_PRESETS, type ProviderKind } from "@kova/shared";
import { Badge } from "@/components/ui/badge";
import { InlineError } from "@/components/inline-error";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError, connectionsApi, type ConnectionDto, type ProbeResultDto } from "@/lib/api";

export function ConnectionsPanel({
  autoOpenNew = false,
  initialProvider,
}: {
  autoOpenNew?: boolean;
  initialProvider?: string;
} = {}) {
  const queryClient = useQueryClient();
  const validInitialProvider = PROVIDER_KINDS.includes(initialProvider as ProviderKind)
    ? (initialProvider as ProviderKind)
    : undefined;
  const [dialogOpen, setDialogOpen] = useState(autoOpenNew);
  const [editingConnection, setEditingConnection] = useState<ConnectionDto | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  useEffect(() => {
    if (autoOpenNew) {
      setEditingConnection(null);
      setDialogOpen(true);
    }
  }, [autoOpenNew, initialProvider]);

  const connectionsQuery = useQuery({
    queryKey: ["connections"],
    queryFn: connectionsApi.list,
  });

  const connections = connectionsQuery.data?.connections ?? [];

  const handleTest = async (conn: ConnectionDto) => {
    setTestingId(conn.id);
    try {
      const res = await connectionsApi.test(conn.id);
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      await queryClient.invalidateQueries({ queryKey: ["buckets", conn.id] });
      if (res.ok) {
        toast.success(
          `${conn.name}: connected (${res.discoveredBuckets.length} bucket${res.discoveredBuckets.length === 1 ? "" : "s"} · ${res.latencyMs}ms)`,
        );
      } else {
        toast.error(res.error?.message ?? "Connection test failed");
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Test failed");
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (conn: ConnectionDto) => {
    try {
      await connectionsApi.remove(conn.id);
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      toast.success(`Removed ${conn.name}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Delete failed");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-base font-bold tracking-tight">Storage connections</h2>
          <p className="text-xs text-muted-foreground">
            Credentials are encrypted at rest with AES-256-GCM and never exposed to the browser.
          </p>
        </div>
        <Button
          variant="signal"
          size="sm"
          onClick={() => {
            setEditingConnection(null);
            setDialogOpen(true);
          }}
        >
          <Plus strokeWidth={1.75} className="h-3.5 w-3.5" />
          <span>Add connection</span>
        </Button>
      </div>

      {connectionsQuery.isLoading ? (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="flex items-center justify-between gap-3 px-4 py-3.5">
              <div className="flex items-center gap-3">
                <Skeleton className="h-9 w-9 rounded-lg" />
                <div className="space-y-2">
                  <Skeleton className="h-3.5 w-36" />
                  <Skeleton className="h-3 w-56" />
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <Skeleton className="h-8 w-16 rounded-md" />
                <Skeleton className="h-8 w-16 rounded-md" />
              </div>
            </div>
          ))}
        </div>
      ) : connectionsQuery.isError ? (
        <InlineError
          error={connectionsQuery.error}
          fallback="Could not load storage connections."
          onRetry={() => void connectionsQuery.refetch()}
        />
      ) : connections.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card p-8 text-center">
          <HardDrive strokeWidth={1.5} className="mx-auto h-6 w-6 text-muted-foreground" />
          <div className="mt-2 font-display text-sm font-bold">No storage connections yet</div>
          <p className="mt-1 text-xs text-muted-foreground">
            Connect Cloudflare R2, AWS S3, Backblaze B2, MinIO, Garage, or RustFS.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {connections.map((conn) => (
            <div
              key={conn.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary font-mono text-xs font-medium">
                  {conn.iconKind === "image" && conn.iconValue ? (
                    <img
                      src={`/api/connections/${conn.id}/icon?v=${conn.iconValue}`}
                      alt={conn.name}
                      className="h-full w-full rounded-lg object-cover"
                    />
                  ) : (
                    conn.iconValue || conn.name.slice(0, 2).toUpperCase()
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-mono text-xs font-medium text-foreground">
                      {conn.name}
                    </span>
                    <Badge variant="concrete">
                      {PROVIDER_PRESETS[conn.provider]?.label ?? conn.provider}
                    </Badge>
                    {conn.proxyMode && <Badge variant="amber">Proxy</Badge>}
                    {conn.capabilities?.scopedKey && <Badge variant="concrete">Scoped Key</Badge>}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] text-muted-foreground">
                    <span>{conn.endpoint || `region: ${conn.region}`}</span>
                    <span>·</span>
                    <span>key {conn.accessKeyPreview}</span>
                    {conn.allowedBuckets && conn.allowedBuckets.length > 0 && (
                      <>
                        <span>·</span>
                        <span>buckets: {conn.allowedBuckets.join(", ")}</span>
                      </>
                    )}
                    {conn.capabilities && (
                      <>
                        <span>·</span>
                        <span className="text-emerald-600 dark:text-emerald-400">
                          {conn.capabilities.listBuckets ? "ListBuckets" : "Scoped"}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="toolbar"
                  disabled={testingId === conn.id}
                  onClick={() => void handleTest(conn)}
                >
                  {testingId === conn.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw strokeWidth={1.5} className="h-3.5 w-3.5" />
                  )}
                  <span>Test</span>
                </Button>
                <Button
                  variant="outline"
                  size="toolbar"
                  onClick={() => {
                    setEditingConnection(conn);
                    setDialogOpen(true);
                  }}
                >
                  <Pencil strokeWidth={1.5} className="h-3.5 w-3.5" />
                  <span>Edit</span>
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => void handleDelete(conn)}
                  title="Delete connection"
                >
                  <Trash2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <ConnectionFormDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditingConnection(null);
        }}
        editing={editingConnection}
        initialProvider={validInitialProvider}
        onSaved={async () => {
          await queryClient.invalidateQueries({ queryKey: ["connections"] });
          await queryClient.invalidateQueries({ queryKey: ["buckets"] });
        }}
      />
    </div>
  );
}

function ConnectionFormDialog({
  open,
  onOpenChange,
  editing,
  initialProvider,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: ConnectionDto | null;
  initialProvider?: ProviderKind;
  onSaved: () => Promise<void>;
}) {
  const isEdit = editing !== null;
  const startingProvider: ProviderKind = editing?.provider ?? initialProvider ?? "cloudflare-r2";

  const [provider, setProvider] = useState<ProviderKind>(startingProvider);
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [region, setRegion] = useState(PROVIDER_PRESETS[startingProvider].defaultRegion);
  const [forcePathStyle, setForcePathStyle] = useState(
    PROVIDER_PRESETS[startingProvider].forcePathStyle,
  );
  const [proxyMode, setProxyMode] = useState(false);
  const [allowedBuckets, setAllowedBuckets] = useState<string[]>([]);
  const [bucketDraft, setBucketDraft] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<ProbeResultDto | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setProvider(editing.provider);
      setName(editing.name);
      setEndpoint(editing.endpoint ?? "");
      setRegion(editing.region);
      setForcePathStyle(editing.forcePathStyle);
      setProxyMode(editing.proxyMode);
      setAllowedBuckets(editing.allowedBuckets ?? []);
      setBucketDraft("");
      setAccessKeyId("");
      setSecretAccessKey("");
      setProbeResult(null);
    } else {
      const next = initialProvider ?? "cloudflare-r2";
      const preset = PROVIDER_PRESETS[next];
      setProvider(next);
      setName("");
      setEndpoint("");
      setRegion(preset.defaultRegion);
      setForcePathStyle(preset.forcePathStyle);
      setProxyMode(false);
      setAllowedBuckets([]);
      setBucketDraft("");
      setAccessKeyId("");
      setSecretAccessKey("");
      setProbeResult(null);
    }
  }, [open, editing, initialProvider]);

  const selectProvider = (next: ProviderKind) => {
    const preset = PROVIDER_PRESETS[next];
    setProvider(next);
    setRegion(preset.defaultRegion);
    setForcePathStyle(preset.forcePathStyle);
    setProbeResult(null);
  };

  const commitBucketDraft = (raw = bucketDraft): string[] => {
    const incoming = raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (incoming.length === 0) return allowedBuckets;
    const next = [...new Set([...allowedBuckets, ...incoming])];
    setAllowedBuckets(next);
    setBucketDraft("");
    return next;
  };

  const removeBucketTag = (bucket: string) => {
    setAllowedBuckets((prev) => prev.filter((b) => b !== bucket));
  };

  const getEffectiveBuckets = () => commitBucketDraft();

  const handleProbe = async () => {
    setProbing(true);
    setProbeResult(null);
    try {
      let res: ProbeResultDto;
      if (isEdit && !accessKeyId.trim() && !secretAccessKey) {
        const effectiveBuckets = getEffectiveBuckets();
        res = await connectionsApi.test(editing.id, {
          endpoint: endpoint.trim() || null,
          region: region.trim() || PROVIDER_PRESETS[provider].defaultRegion,
          forcePathStyle,
          allowedBuckets: effectiveBuckets.length > 0 ? effectiveBuckets : null,
        });
      } else {
        const effectiveBuckets = getEffectiveBuckets();
        res = await connectionsApi.testDraft({
          name: name.trim() || PROVIDER_PRESETS[provider].label,
          provider,
          endpoint: endpoint.trim() || null,
          region: region.trim() || PROVIDER_PRESETS[provider].defaultRegion,
          forcePathStyle,
          proxyMode,
          allowedBuckets: effectiveBuckets.length > 0 ? effectiveBuckets : null,
          accessKeyId: accessKeyId.trim(),
          secretAccessKey,
        });
      }
      setProbeResult(res);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Probe failed");
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const effectiveBuckets = getEffectiveBuckets();
      if (isEdit) {
        await connectionsApi.update(editing.id, {
          name: name.trim(),
          provider,
          endpoint: endpoint.trim() || null,
          region: region.trim() || PROVIDER_PRESETS[provider].defaultRegion,
          forcePathStyle,
          proxyMode,
          allowedBuckets: effectiveBuckets.length > 0 ? effectiveBuckets : null,
          ...(accessKeyId.trim() ? { accessKeyId: accessKeyId.trim() } : {}),
          ...(secretAccessKey ? { secretAccessKey } : {}),
        });
        toast.success("Connection updated");
      } else {
        const { connection } = await connectionsApi.create({
          name: name.trim() || PROVIDER_PRESETS[provider].label,
          provider,
          endpoint: endpoint.trim() || null,
          region: region.trim() || PROVIDER_PRESETS[provider].defaultRegion,
          forcePathStyle,
          proxyMode,
          allowedBuckets: effectiveBuckets.length > 0 ? effectiveBuckets : null,
          accessKeyId: accessKeyId.trim(),
          secretAccessKey,
        });
        // Automatically probe capabilities & discover buckets right after saving
        await connectionsApi.test(connection.id).catch(() => {});
        toast.success("Connection added");
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to save connection");
    } finally {
      setSaving(false);
    }
  };

  const preset = PROVIDER_PRESETS[provider];
  const canProbe = isEdit ? true : Boolean(accessKeyId.trim() && secretAccessKey);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-display text-base font-bold">
            {isEdit ? `Edit connection · ${editing.name}` : "Add storage connection"}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit}>
          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
            <div className="space-y-1.5">
              <div className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Provider preset
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {PROVIDER_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => selectProvider(kind)}
                    className={`rounded-md border px-2.5 py-1.5 text-left font-mono text-[11px] transition-colors ${
                      provider === kind
                        ? "border-primary bg-accent text-foreground"
                        : "border-input bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {PROVIDER_PRESETS[kind].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Connection name
                </label>
                <Input
                  required
                  mono
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="production-storage"
                />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Region
                </label>
                <Input required mono value={region} onChange={(e) => setRegion(e.target.value)} />
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Endpoint URL {provider === "aws-s3" ? "(optional)" : ""}
              </label>
              <Input
                mono
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder={preset.endpointTemplate ?? "https://s3.us-east-1.amazonaws.com"}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Access Key ID
                </label>
                <Input
                  required={!isEdit}
                  mono
                  value={accessKeyId}
                  onChange={(e) => setAccessKeyId(e.target.value)}
                  placeholder={
                    isEdit ? `Keep existing (${editing.accessKeyPreview})` : "Access key"
                  }
                />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Secret Access Key
                </label>
                <div className="relative">
                  <Input
                    required={!isEdit}
                    type={showSecret ? "text" : "password"}
                    mono
                    value={secretAccessKey}
                    onChange={(e) => setSecretAccessKey(e.target.value)}
                    placeholder={isEdit ? "Leave blank to keep existing" : "Secret key"}
                    className="pr-9"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    aria-label={showSecret ? "Hide secret key" : "Show secret key"}
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                  >
                    {showSecret ? (
                      <EyeOff strokeWidth={1.5} className="h-3.5 w-3.5" />
                    ) : (
                      <Eye strokeWidth={1.5} className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Allowed buckets
                </label>
                <span className="font-mono text-[10px] text-muted-foreground">
                  Optional · required for bucket-scoped keys
                </span>
              </div>

              <div className="flex gap-1.5">
                <Input
                  mono
                  value={bucketDraft}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val.includes(",")) {
                      commitBucketDraft(val);
                    } else {
                      setBucketDraft(val);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitBucketDraft();
                    } else if (e.key === "Backspace" && !bucketDraft && allowedBuckets.length > 0) {
                      setAllowedBuckets((prev) => prev.slice(0, -1));
                    }
                  }}
                  placeholder="Type a bucket name and press Enter"
                  className={
                    probeResult?.error?.code === "SCOPED_KEY_NO_BUCKETS"
                      ? "border-primary ring-1 ring-primary"
                      : undefined
                  }
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!bucketDraft.trim()}
                  onClick={() => commitBucketDraft()}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add</span>
                </Button>
              </div>

              {allowedBuckets.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {allowedBuckets.map((bucket) => (
                    <span
                      key={bucket}
                      className="inline-flex items-center gap-1.5 rounded border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] text-foreground"
                    >
                      <Folder strokeWidth={1.5} className="h-3 w-3 text-primary" />
                      <span>{bucket}</span>
                      <button
                        type="button"
                        onClick={() => removeBucketTag(bucket)}
                        aria-label={`Remove ${bucket}`}
                        className="rounded text-muted-foreground transition-colors hover:text-destructive"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-4 pt-1">
              <label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={forcePathStyle}
                  onCheckedChange={(v) => setForcePathStyle(Boolean(v))}
                />
                <span>Force path-style URLs</span>
              </label>
              <label className="flex items-center gap-2 text-xs">
                <Checkbox checked={proxyMode} onCheckedChange={(v) => setProxyMode(Boolean(v))} />
                <span>Proxy fallback (bypass CORS)</span>
              </label>
            </div>

            {probeResult && (
              <div className="space-y-2 rounded-lg border border-border bg-muted/50 p-3 font-mono text-[11px]">
                <div className="flex items-center gap-2">
                  {probeResult.ok ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                  ) : (
                    <XCircle className="h-4 w-4 shrink-0 text-destructive" />
                  )}
                  <span className="font-medium">
                    {probeResult.ok
                      ? `Connected · ${probeResult.discoveredBuckets.length} bucket${probeResult.discoveredBuckets.length === 1 ? "" : "s"} discovered · ${probeResult.latencyMs}ms`
                      : (probeResult.error?.message ?? "Probe failed")}
                  </span>
                </div>

                {probeResult.ok && probeResult.discoveredBuckets.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {probeResult.discoveredBuckets.map((b) => {
                      const pinned = allowedBuckets.includes(b);
                      return (
                        <button
                          key={b}
                          type="button"
                          onClick={() => {
                            if (pinned) removeBucketTag(b);
                            else setAllowedBuckets((prev) => [...new Set([...prev, b])]);
                          }}
                          title={
                            pinned
                              ? "Click to remove from Allowed buckets"
                              : "Click to add to Allowed buckets"
                          }
                          className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] transition-colors hover:border-primary"
                        >
                          <Folder className="h-2.5 w-2.5 text-primary" />
                          <span>{b}</span>
                          {!pinned && <Plus className="h-2.5 w-2.5 text-muted-foreground" />}
                        </button>
                      );
                    })}
                  </div>
                )}

                {probeResult.ok && probeResult.discoveredBuckets.length === 0 && (
                  <p className="text-[10.5px] text-muted-foreground">
                    No buckets exist on this account yet. Save this connection and click
                    &ldquo;Create bucket&rdquo; in the browser to get started.
                  </p>
                )}

                {probeResult.error?.hint && (
                  <p className="text-[10.5px] text-muted-foreground">{probeResult.error.hint}</p>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="flex-row items-center justify-between sm:justify-between">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={probing || !canProbe}
              onClick={() => void handleProbe()}
            >
              {probing ? "Testing..." : "Test & detect buckets"}
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="signal" size="sm" disabled={saving}>
                {saving ? "Saving..." : isEdit ? "Save changes" : "Save connection"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
