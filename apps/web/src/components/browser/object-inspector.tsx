import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  Download,
  FolderInput,
  Link2,
  Lock,
  MoreHorizontal,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { CopyLinkMenu } from "@/components/browser/inspector/copy-link-menu";
import { MetadataForm } from "@/components/browser/inspector/metadata-form";
import { ObjectDetails } from "@/components/browser/inspector/object-details";
import { VersionHistory } from "@/components/browser/inspector/version-history";
import { ObjectPreview } from "@/components/browser/object-preview";
import { RenameObjectDialog } from "@/components/browser/rename-object-dialog";
import { InlineError } from "@/components/inline-error";
import { ShareLinkDialog } from "@/components/share-link-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { HintTooltip } from "@/components/ui/tooltip";
import type { BrowserPermissions } from "@/hooks/use-browser-permissions";
import { ApiError, objectsApi, sharesApi, type ConnectionDto, type ShareLinkDto } from "@/lib/api";
import {
  objectHeadQueryOptions,
  previewUrlQueryOptions,
  queryKeys,
  sharesQueryOptions,
} from "@/lib/queries";
import { resolveShareUrl } from "@/lib/share-url";

const INSPECTOR_TABS = ["preview", "metadata", "versions"] as const;

type InspectorTab = (typeof INSPECTOR_TABS)[number];

function isInspectorTab(value: string): value is InspectorTab {
  return INSPECTOR_TABS.some((tab) => tab === value);
}

export interface ObjectInspectorProps {
  connection: ConnectionDto;
  bucket: string;
  objectKey: string;
  permissions: BrowserPermissions;
  /** Admins may create 7-day presigned links. */
  isAdmin?: boolean;
  onClose: () => void;
  onDownload: (key: string) => void;
  onDeleted: () => void;
  onRenamed: (newKey: string) => void;
  /** Reports unsaved edits (editor or metadata) so the browser can guard navigation. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Phone bottom sheet: a 4-button action grid (Download, Copy link, Share, More). */
  mobile?: boolean;
}

/**
 * Preview, details and metadata for one object. Mount it with `key={objectKey}`
 * so no state (form values, editor drafts) carries over to another file.
 */
export function ObjectInspector({
  connection,
  bucket,
  objectKey,
  permissions,
  isAdmin = false,
  onClose,
  onDownload,
  onDeleted,
  onRenamed,
  onDirtyChange,
  mobile = false,
}: ObjectInspectorProps) {
  const queryClient = useQueryClient();
  const [mountedAt] = useState(() => Date.now());
  const [tab, setTab] = useState<InspectorTab>("preview");
  const [editorDirty, setEditorDirty] = useState(false);
  const [metadataDirty, setMetadataDirty] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmRevokeShareOpen, setConfirmRevokeShareOpen] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const headQuery = useQuery(objectHeadQueryOptions(connection.id, bucket, objectKey));
  const sharesQuery = useQuery(sharesQueryOptions());
  const presignQuery = useQuery(previewUrlQueryOptions(connection, bucket, objectKey));
  const filename = objectKey.split("/").pop() ?? objectKey;
  const dirty = editorDirty || metadataDirty;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const activeShare = (sharesQuery.data?.shares ?? []).find(
    (s) =>
      s.connectionId === connection.id &&
      s.bucket === bucket &&
      s.prefix === objectKey &&
      s.targetKind !== "folder" &&
      (!s.expiresAt || s.expiresAt > mountedAt) &&
      (!s.maxDownloads || s.downloadCount < s.maxDownloads),
  );

  const refreshHead = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.objectHead(connection.id, bucket, objectKey),
      }),
    [queryClient, connection.id, bucket, objectKey],
  );

  const handleDelete = async () => {
    try {
      await objectsApi.remove({ connectionId: connection.id, bucket, keys: [objectKey] });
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

  return (
    <div className="flex h-full flex-col bg-background">
      {/* Pixel-aligned h-11 Inspector Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3.5">
        <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs font-medium text-foreground">
          <span className="truncate">{filename}</span>
          {dirty && (
            <HintTooltip content="Unsaved changes">
              <span
                role="status"
                aria-label="Unsaved changes"
                className="size-1.5 shrink-0 rounded-full bg-primary"
              />
            </HintTooltip>
          )}
        </div>
        <div className="flex items-center gap-1">
          <ToggleGroup
            type="single"
            value={tab}
            onValueChange={(v) => {
              if (isInspectorTab(v)) setTab(v);
            }}
            aria-label="Inspector view"
            className="h-7 rounded-md border border-input bg-background p-0.5"
          >
            {INSPECTOR_TABS.map((value) => (
              <ToggleGroupItem
                key={value}
                value={value}
                className="h-6 rounded px-2 font-mono text-[10px] capitalize data-[state=on]:bg-foreground data-[state=on]:text-background"
              >
                {value}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <HintTooltip content="Close inspector">
            <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close inspector">
              <X strokeWidth={1.5} className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div className="w-full min-w-0 space-y-4 overflow-hidden p-4">
          {mobile ? (
            <div className="grid grid-cols-4 gap-1.5" aria-label="File actions">
              <Button
                variant="outline"
                className="h-14 flex-col gap-1 px-1 font-mono text-[10px]"
                onClick={() => onDownload(objectKey)}
              >
                <Download strokeWidth={1.5} className="h-4 w-4" />
                <span>Download</span>
              </Button>
              <CopyLinkMenu
                connectionId={connection.id}
                bucket={bucket}
                objectKey={objectKey}
                publicBaseUrl={connection.publicBaseUrl}
                isAdmin={isAdmin}
                compact
              />
              <Button
                variant={activeShare ? "signal" : "outline"}
                className="h-14 flex-col gap-1 px-1 font-mono text-[10px]"
                disabled={!permissions.can("share")}
                onClick={() => setShareDialogOpen(true)}
              >
                <Link2 strokeWidth={1.5} className="h-4 w-4" />
                <span>{activeShare ? "Shared" : "Share"}</span>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    className="h-14 flex-col gap-1 px-1 font-mono text-[10px]"
                    aria-label="More file actions"
                  >
                    <MoreHorizontal strokeWidth={1.5} className="h-4 w-4" />
                    <span>More</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuItem
                    disabled={!permissions.can("rename")}
                    onSelect={() => setRenameOpen(true)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>Rename</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!permissions.can("rename")}
                    onSelect={() => setRenameOpen(true)}
                  >
                    <FolderInput className="h-3.5 w-3.5" />
                    <span>Move…</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={!permissions.can("delete")}
                    onSelect={() => setConfirmDeleteOpen(true)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              <Button variant="outline" size="toolbar" onClick={() => onDownload(objectKey)}>
                <Download strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span>Download</span>
              </Button>
              <CopyLinkMenu
                connectionId={connection.id}
                bucket={bucket}
                objectKey={objectKey}
                publicBaseUrl={connection.publicBaseUrl}
                isAdmin={isAdmin}
              />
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
          )}

          {/* Both panes stay mounted so switching tabs never drops an unsaved draft. */}
          <div hidden={tab !== "preview"} className="space-y-4">
            {headQuery.isError ? (
              <InlineError
                error={headQuery.error}
                fallback="Could not load this file. It may have been moved or deleted."
                onRetry={() => void headQuery.refetch()}
              />
            ) : headQuery.data ? (
              <ObjectPreview
                connectionId={connection.id}
                bucket={bucket}
                objectKey={objectKey}
                head={headQuery.data}
                previewUrl={presignQuery.data?.url ?? null}
                canEdit={permissions.can("edit")}
                onDirtyChange={setEditorDirty}
                onSaved={() => {
                  void refreshHead();
                  void queryClient.invalidateQueries({
                    queryKey: queryKeys.objectsInBucket(connection.id, bucket),
                  });
                }}
              />
            ) : (
              <PreviewSkeleton />
            )}

            {headQuery.data && <ObjectDetails objectKey={objectKey} head={headQuery.data} />}

            {activeShare && (
              <ActiveShareCard
                share={activeShare}
                onEdit={() => setShareDialogOpen(true)}
                onRevoke={() => setConfirmRevokeShareOpen(true)}
              />
            )}
          </div>

          <div hidden={tab !== "metadata"}>
            <MetadataForm
              connectionId={connection.id}
              bucket={bucket}
              objectKey={objectKey}
              head={headQuery.data}
              canEdit={permissions.can("edit")}
              editDeniedReason={permissions.reason("edit")}
              onDirtyChange={setMetadataDirty}
              onSaved={refreshHead}
            />
          </div>

          <div hidden={tab !== "versions"}>
            <VersionHistory
              connectionId={connection.id}
              bucket={bucket}
              objectKey={objectKey}
              head={headQuery.data}
              permissions={permissions}
              active={tab === "versions"}
              onChanged={() => void refreshHead()}
            />
          </div>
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

function PreviewSkeleton() {
  return (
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
  );
}

function ActiveShareCard({
  share,
  onEdit,
  onRevoke,
}: {
  share: ShareLinkDto;
  onEdit: () => void;
  onRevoke: () => void;
}) {
  const shareUrl = resolveShareUrl(share);

  return (
    <div className="space-y-2.5 rounded-lg border border-primary/30 bg-primary/5 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-foreground">
          <Link2 strokeWidth={1.75} className="h-3.5 w-3.5 text-primary" />
          <span>Active share link</span>
        </div>
        <div className="flex items-center gap-1">
          <Badge variant="signal">{share.mode}</Badge>
          {share.passwordProtected && (
            <Badge variant="amber">
              <Lock className="h-2.5 w-2.5" />
              <span>Passcode</span>
            </Badge>
          )}
        </div>
      </div>
      <div className="truncate rounded border border-border bg-background px-2 py-1 font-mono text-[10.5px] text-muted-foreground">
        {shareUrl}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
        <span>
          {share.downloadCount}
          {share.maxDownloads ? `/${share.maxDownloads}` : ""} download
          {share.downloadCount === 1 && !share.maxDownloads ? "" : "s"}
          {share.expiresAt ? ` · exp ${new Date(share.expiresAt).toLocaleDateString()}` : ""}
        </span>
        <div className="flex items-center gap-1">
          <Button type="button" variant="outline" size="xs" onClick={onEdit}>
            <Pencil className="h-3 w-3" />
            <span>Edit</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              void navigator.clipboard.writeText(shareUrl);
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
            onClick={onRevoke}
          >
            Stop sharing
          </Button>
        </div>
      </div>
    </div>
  );
}
