import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, Link2, Lock, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { ObjectPreview } from "@/components/browser/object-preview";
import { RenameObjectDialog } from "@/components/browser/rename-object-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ShareLinkDialog } from "@/components/share-link-dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { HintTooltip } from "@/components/ui/tooltip";
import { ApiError, objectsApi, sharesApi, type ConnectionDto } from "@/lib/api";
import { objectHeadQueryOptions, queryKeys, sharesQueryOptions } from "@/lib/queries";
import { resolveShareUrl } from "@/lib/share-url";
import { formatBytes } from "@/lib/uploader";
import type { BrowserPermissions } from "@/hooks/use-browser-permissions";

const SHORT_MIME_LABELS = new Map<string, string>(
  Object.entries({
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX · Word",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX · Excel",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      "PPTX · PowerPoint",
    "application/vnd.oasis.opendocument.spreadsheet": "ODS · Spreadsheet",
    "application/vnd.oasis.opendocument.text": "ODT · Document",
    "application/vnd.ms-excel": "XLS · Excel",
    "application/msword": "DOC · Word",
    "application/vnd.apache.parquet": "Parquet",
    "application/vnd.sqlite3": "SQLite",
    "application/x-sqlite3": "SQLite",
    "application/octet-stream": "Binary (octet-stream)",
  }),
);

interface MimeBadge {
  label: string;
  isShortened: boolean;
}

function formatMimeBadge(contentType: string): MimeBadge {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const friendly = SHORT_MIME_LABELS.get(base);

  if (friendly) return { label: friendly, isShortened: true };

  return { label: contentType, isShortened: false };
}

export function ObjectInspector({
  connection,
  bucket,
  objectKey,
  permissions,
  onClose,
  onDownload,
  onDeleted,
  onRenamed,
}: {
  connection: ConnectionDto;
  bucket: string;
  objectKey: string;
  permissions: BrowserPermissions;
  onClose: () => void;
  onDownload: (key: string) => void;
  onDeleted: () => void;
  onRenamed: (newKey: string) => void;
}) {
  const queryClient = useQueryClient();
  const [mountedAt] = useState(() => Date.now());
  const [tab, setTab] = useState<"preview" | "metadata">("preview");
  const [contentType, setContentType] = useState("");
  const [cacheControl, setCacheControl] = useState("");
  const [contentDisposition, setContentDisposition] = useState("");
  const [customMeta, setCustomMeta] = useState<Array<{ k: string; v: string }>>([]);
  const [savingMeta, setSavingMeta] = useState(false);

  const headQuery = useQuery(objectHeadQueryOptions(connection.id, bucket, objectKey));
  const sharesQuery = useQuery(sharesQueryOptions());

  const activeShare = (sharesQuery.data?.shares ?? []).find(
    (s) =>
      s.connectionId === connection.id &&
      s.bucket === bucket &&
      s.prefix === objectKey &&
      s.targetKind !== "folder" &&
      (!s.expiresAt || s.expiresAt > mountedAt) &&
      (!s.maxDownloads || s.downloadCount < s.maxDownloads),
  );

  const activeShareUrl = activeShare ? resolveShareUrl(activeShare) : "";

  const presignQuery = useQuery({
    queryKey: queryKeys.previewUrl(connection.id, bucket, objectKey),
    queryFn: async () => {
      if (connection.proxyMode) {
        const qs = new URLSearchParams({
          connectionId: connection.id,
          bucket,
          key: objectKey,
        });

        return { url: `/api/objects/proxy?${qs.toString()}` };
      }

      return objectsApi.presignGet({
        connectionId: connection.id,
        bucket,
        key: objectKey,
        download: false,
        expiresIn: 900,
      });
    },
  });

  const initMetadataForm = () => {
    if (!headQuery.data) return;
    setContentType(headQuery.data.contentType);
    setCacheControl(headQuery.data.cacheControl);
    setContentDisposition(headQuery.data.contentDisposition);
    setCustomMeta(Object.entries(headQuery.data.metadata).map(([k, v]) => ({ k, v })));
  };

  const filename = objectKey.split("/").pop() ?? objectKey;

  const handleCopyPresigned = async () => {
    try {
      const { url } = await objectsApi.presignGet({
        connectionId: connection.id,
        bucket,
        key: objectKey,
        expiresIn: 3600,
      });

      await navigator.clipboard.writeText(url);
      toast.success("Copied 1h presigned URL");
    } catch {
      toast.error("Failed to copy URL");
    }
  };

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmRevokeShareOpen, setConfirmRevokeShareOpen] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);

  const handleDelete = async () => {
    try {
      await objectsApi.remove({
        connectionId: connection.id,
        bucket,
        keys: [objectKey],
      });
      toast.success(`Deleted ${filename}`);
      onDeleted();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Delete failed");
    }
  };

  const handleRevokeShare = async () => {
    if (!activeShare) return;

    try {
      await sharesApi.revoke(activeShare.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.shares });
      toast.success("Stopped sharing");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to revoke share");
    }
  };

  const handleSaveMetadata = async (e: FormEvent) => {
    e.preventDefault();
    setSavingMeta(true);

    try {
      const metadata: Record<string, string> = {};

      for (const pair of customMeta) {
        if (pair.k.trim()) metadata[pair.k.trim()] = pair.v;
      }

      await objectsApi.updateMetadata({
        connectionId: connection.id,
        bucket,
        key: objectKey,
        contentType: contentType.trim() || "application/octet-stream",
        cacheControl: cacheControl.trim() || undefined,
        contentDisposition: contentDisposition.trim() || undefined,
        metadata,
      });
      toast.success("Metadata updated");
      await queryClient.invalidateQueries({
        queryKey: queryKeys.objectHead(connection.id, bucket, objectKey),
      });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Metadata save failed");
    } finally {
      setSavingMeta(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-background">
      {/* Pixel-aligned h-11 Inspector Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3.5">
        <div className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
          {filename}
        </div>
        <div className="flex items-center gap-1">
          <div className="flex rounded-md border border-input bg-background p-0.5 font-mono text-[10px]">
            <button
              type="button"
              onClick={() => setTab("preview")}
              className={`rounded px-2 py-0.5 ${
                tab === "preview"
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Preview
            </button>
            <button
              type="button"
              onClick={() => {
                initMetadataForm();
                setTab("metadata");
              }}
              className={`rounded px-2 py-0.5 ${
                tab === "metadata"
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Metadata
            </button>
          </div>
          <HintTooltip content="Close inspector">
            <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close inspector">
              <X strokeWidth={1.5} className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="w-full min-w-0 space-y-4 overflow-hidden p-4">
          {/* Quick Actions */}
          <div className="flex flex-wrap gap-1.5">
            <Button variant="outline" size="toolbar" onClick={() => onDownload(objectKey)}>
              <Download strokeWidth={1.5} className="h-3.5 w-3.5" />
              <span>Download</span>
            </Button>
            <Button variant="outline" size="toolbar" onClick={() => void handleCopyPresigned()}>
              <Copy strokeWidth={1.5} className="h-3.5 w-3.5" />
              <span>1h URL</span>
            </Button>
            <HintTooltip
              content={permissions.reason("share")}
              wrapDisabled={!permissions.can("share")}
            >
              <Button
                variant={activeShare ? "signal" : "outline"}
                size="toolbar"
                disabled={!permissions.can("share")}
                onClick={() => setShareDialogOpen(true)}
              >
                <Link2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span>{activeShare ? "Shared" : "Share"}</span>
              </Button>
            </HintTooltip>
            <HintTooltip
              content={permissions.reason("rename")}
              wrapDisabled={!permissions.can("rename")}
            >
              <Button
                variant="outline"
                size="toolbar"
                disabled={!permissions.can("rename")}
                onClick={() => setRenameOpen(true)}
              >
                <Pencil strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span>Rename</span>
              </Button>
            </HintTooltip>
            <HintTooltip
              content={permissions.reason("delete") ?? "Delete object"}
              wrapDisabled={!permissions.can("delete")}
            >
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-auto text-muted-foreground hover:text-destructive"
                disabled={!permissions.can("delete")}
                onClick={() => setConfirmDeleteOpen(true)}
                aria-label="Delete object"
              >
                <Trash2 strokeWidth={1.5} className="h-3.5 w-3.5" />
              </Button>
            </HintTooltip>
          </div>

          {tab === "preview" ? (
            <>
              {headQuery.data ? (
                <ObjectPreview
                  key={`${connection.id}:${bucket}:${objectKey}`}
                  connectionId={connection.id}
                  bucket={bucket}
                  objectKey={objectKey}
                  head={headQuery.data}
                  previewUrl={presignQuery.data?.url ?? null}
                  onSaved={() => {
                    void queryClient.invalidateQueries({
                      queryKey: queryKeys.objectHead(connection.id, bucket, objectKey),
                    });
                    void queryClient.invalidateQueries({
                      queryKey: queryKeys.objectsInBucket(connection.id, bucket),
                    });
                  }}
                />
              ) : (
                <div className="space-y-3">
                  <Skeleton className="h-52 w-full rounded-lg" />
                  <div className="space-y-2.5 rounded-lg border border-border bg-card p-3">
                    <div className="flex items-center justify-between">
                      <Skeleton className="h-3 w-10" />
                      <Skeleton className="h-3 w-44" />
                    </div>
                    <div className="flex items-center justify-between">
                      <Skeleton className="h-3 w-10" />
                      <Skeleton className="h-3 w-16" />
                    </div>
                    <div className="flex items-center justify-between">
                      <Skeleton className="h-3 w-10" />
                      <Skeleton className="h-5 w-28 rounded-full" />
                    </div>
                  </div>
                </div>
              )}

              {headQuery.data && (
                <div className="space-y-2 overflow-hidden rounded-lg border border-border bg-card p-3 font-mono text-[11px]">
                  <div className="grid grid-cols-[56px_minmax(0,1fr)] items-start gap-2">
                    <span className="text-muted-foreground">Key</span>
                    <span className="break-all text-right text-foreground">{objectKey}</span>
                  </div>
                  <div className="grid grid-cols-[56px_minmax(0,1fr)] items-center gap-2">
                    <span className="text-muted-foreground">Size</span>
                    <span className="text-right">{formatBytes(headQuery.data.size)}</span>
                  </div>
                  <div className="grid grid-cols-[56px_minmax(0,1fr)] items-center gap-2">
                    <span className="text-muted-foreground">Type</span>
                    <div className="flex min-w-0 justify-end">
                      {(() => {
                        const { label } = formatMimeBadge(headQuery.data.contentType);

                        return (
                          <HintTooltip content={`${headQuery.data.contentType} (click to copy)`}>
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard
                                  .writeText(headQuery.data!.contentType)
                                  .then(() => toast.success("Copied MIME type"))
                                  .catch(() => {});
                              }}
                              className="inline-flex max-w-full min-w-0 items-center overflow-hidden"
                            >
                              <Badge
                                variant="concrete"
                                className="max-w-full min-w-0 justify-start overflow-hidden"
                              >
                                <span className="block truncate">{label}</span>
                              </Badge>
                            </button>
                          </HintTooltip>
                        );
                      })()}
                    </div>
                  </div>
                  {headQuery.data.etag && (
                    <div className="grid grid-cols-[56px_minmax(0,1fr)] items-center gap-2">
                      <span className="text-muted-foreground">ETag</span>
                      <HintTooltip content={headQuery.data.etag}>
                        <span className="truncate text-right">{headQuery.data.etag}</span>
                      </HintTooltip>
                    </div>
                  )}
                </div>
              )}

              {/* Inline Active Share Card */}
              {activeShare && (
                <div className="space-y-2.5 rounded-lg border border-primary/30 bg-primary/5 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-foreground">
                      <Link2 strokeWidth={1.75} className="h-3.5 w-3.5 text-primary" />
                      <span>Active share link</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Badge variant="signal">{activeShare.mode}</Badge>
                      {activeShare.passwordProtected && (
                        <Badge variant="amber">
                          <Lock className="h-2.5 w-2.5" />
                          <span>Passcode</span>
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="truncate rounded border border-border bg-background px-2 py-1 font-mono text-[10.5px] text-muted-foreground">
                    {activeShareUrl}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
                    <span>
                      {activeShare.downloadCount}
                      {activeShare.maxDownloads ? `/${activeShare.maxDownloads}` : ""} download
                      {activeShare.downloadCount === 1 && !activeShare.maxDownloads ? "" : "s"}
                      {activeShare.expiresAt
                        ? ` · exp ${new Date(activeShare.expiresAt).toLocaleDateString()}`
                        : ""}
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => setShareDialogOpen(true)}
                      >
                        <Pencil className="h-3 w-3" />
                        <span>Edit</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          void navigator.clipboard.writeText(activeShareUrl);
                          toast.success("Copied share link");
                        }}
                      >
                        <Copy className="h-3 w-3" />
                        <span>Copy</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setConfirmRevokeShareOpen(true)}
                      >
                        Stop sharing
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <form onSubmit={handleSaveMetadata} className="space-y-3">
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Content-Type
                </label>
                <Input mono value={contentType} onChange={(e) => setContentType(e.target.value)} />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Cache-Control
                </label>
                <Input
                  mono
                  value={cacheControl}
                  onChange={(e) => setCacheControl(e.target.value)}
                  placeholder="public, max-age=3600"
                />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Content-Disposition
                </label>
                <Input
                  mono
                  value={contentDisposition}
                  onChange={(e) => setContentDisposition(e.target.value)}
                  placeholder="inline"
                />
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                    Custom x-amz-meta-*
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => setCustomMeta((prev) => [...prev, { k: "", v: "" }])}
                  >
                    <Plus className="h-3 w-3" />
                    <span>Add</span>
                  </Button>
                </div>
                {customMeta.map((pair, idx) => (
                  <div key={idx} className="flex gap-1.5">
                    <Input
                      mono
                      placeholder="key"
                      value={pair.k}
                      onChange={(e) =>
                        setCustomMeta((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, k: e.target.value } : p)),
                        )
                      }
                    />
                    <Input
                      mono
                      placeholder="value"
                      value={pair.v}
                      onChange={(e) =>
                        setCustomMeta((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, v: e.target.value } : p)),
                        )
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setCustomMeta((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>

              <Button
                type="submit"
                variant="signal"
                size="sm"
                className="w-full"
                disabled={savingMeta}
              >
                <Save className="h-3.5 w-3.5" />
                <span>{savingMeta ? "Saving..." : "Save metadata"}</span>
              </Button>
            </form>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title="Delete file?"
        description={
          <>
            Permanently delete <span className="font-mono text-foreground">{filename}</span> from{" "}
            <span className="font-mono text-foreground">{bucket}</span>? This cannot be undone.
          </>
        }
        confirmLabel="Delete file"
        onConfirm={handleDelete}
      />

      <ConfirmDialog
        open={confirmRevokeShareOpen}
        onOpenChange={setConfirmRevokeShareOpen}
        title="Stop sharing this file?"
        description={
          <>
            Revoking the share link for{" "}
            <span className="font-mono text-foreground">{filename}</span> will immediately disable
            public access for anyone using the URL.
          </>
        }
        confirmLabel="Stop sharing"
        onConfirm={handleRevokeShare}
      />

      <ShareLinkDialog
        open={shareDialogOpen}
        onOpenChange={setShareDialogOpen}
        target={{
          connectionId: connection.id,
          connectionName: connection.name,
          bucket,
          prefix: objectKey,
          targetKind: "object",
        }}
        existingShare={activeShare ?? null}
        onChanged={async () => {
          await queryClient.invalidateQueries({ queryKey: queryKeys.shares });
        }}
      />

      <RenameObjectDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        connectionId={connection.id}
        bucket={bucket}
        objectKey={objectKey}
        onRenamed={onRenamed}
      />
    </div>
  );
}
