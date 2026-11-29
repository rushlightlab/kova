import { useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Eye, History, RotateCcw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { formatModified } from "@/components/browser/inspector/object-details";
import { ObjectPreview } from "@/components/browser/object-preview";
import { InlineError } from "@/components/inline-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { HintTooltip } from "@/components/ui/tooltip";
import type { BrowserPermissions } from "@/hooks/use-browser-permissions";
import { ApiError, type ObjectHeadDto } from "@/lib/api";
import {
  objectVersionsInfiniteQueryOptions,
  queryKeys,
  versioningStatusQueryOptions,
  versionUrlQueryOptions,
} from "@/lib/queries";
import { formatBytes } from "@/lib/uploader";
import { shortVersionId, versionsApi, type ObjectVersionDto } from "@/lib/versions-api";

export interface VersionHistoryProps {
  connectionId: string;
  bucket: string;
  objectKey: string;
  /** Current object's HEAD, used for the content type when previewing older versions. */
  head: ObjectHeadDto | undefined;
  permissions: BrowserPermissions;
  /** Nothing is fetched until the Versions tab is first opened. */
  active: boolean;
  /** Called after a restore or permanent delete changed the object. */
  onChanged: () => void;
}

type PendingAction = { kind: "restore" | "delete"; version: ObjectVersionDto } | null;

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 p-3.5 text-xs text-muted-foreground">
      <History strokeWidth={1.5} className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-2" aria-label="Loading versions">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-12 w-full rounded-md" />
      ))}
    </div>
  );
}

/** Versions tab: version list with preview, download, restore and permanent delete. */
export function VersionHistory({
  connectionId,
  bucket,
  objectKey,
  head,
  permissions,
  active,
  onChanged,
}: VersionHistoryProps) {
  const statusQuery = useQuery({
    ...versioningStatusQueryOptions(connectionId, bucket, objectKey),
    enabled: active,
  });

  const status = statusQuery.data?.status;
  const hasHistory = status === "enabled" || status === "suspended";

  if (!active && !statusQuery.data) return null;

  if (statusQuery.isError) {
    return (
      <InlineError
        error={statusQuery.error}
        fallback="Could not check whether this bucket keeps versions."
        onRetry={() => void statusQuery.refetch()}
      />
    );
  }

  if (!status) return <ListSkeleton />;

  if (status === "unavailable") {
    return statusQuery.data?.reason === "access_denied" ? (
      <Notice>
        <p className="font-medium text-foreground">Version history isn't available with this key</p>
        <p>
          This connection's key can't read bucket settings, so Kova can't tell whether{" "}
          <span className="font-mono">{bucket}</span> keeps versions.
        </p>
      </Notice>
    ) : (
      <Notice>
        <p className="font-medium text-foreground">
          Version history isn't available for this provider
        </p>
        <p>This storage provider doesn't support object versioning.</p>
      </Notice>
    );
  }

  if (!hasHistory) {
    return (
      <Notice>
        <p className="font-medium text-foreground">Versioning is off for this bucket</p>
        <p>
          Turn on versioning for <span className="font-mono">{bucket}</span> with your storage
          provider to keep earlier versions of files you replace or delete.
        </p>
      </Notice>
    );
  }

  return (
    <VersionList
      connectionId={connectionId}
      bucket={bucket}
      objectKey={objectKey}
      head={head}
      permissions={permissions}
      suspended={status === "suspended"}
      onChanged={onChanged}
    />
  );
}

function VersionList({
  connectionId,
  bucket,
  objectKey,
  head,
  permissions,
  suspended,
  onChanged,
}: Omit<VersionHistoryProps, "active"> & { suspended: boolean }) {
  const queryClient = useQueryClient();

  const versionsQuery = useInfiniteQuery(
    objectVersionsInfiniteQueryOptions(connectionId, bucket, objectKey),
  );

  const [previewing, setPreviewing] = useState<ObjectVersionDto | null>(null);
  const [pending, setPending] = useState<PendingAction>(null);
  const filename = objectKey.split("/").pop() ?? objectKey;
  const target = { connectionId, bucket, key: objectKey };
  const versions = versionsQuery.data?.pages.flatMap((page) => page.versions) ?? [];

  const refreshAfterChange = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: queryKeys.objectVersions(connectionId, bucket, objectKey),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.previewUrl(connectionId, bucket, objectKey),
      }),
      queryClient.invalidateQueries({ queryKey: queryKeys.objectsInBucket(connectionId, bucket) }),
    ]);
    onChanged();
  };

  const handleDownload = async (version: ObjectVersionDto) => {
    try {
      const { url } = await versionsApi.presign({
        ...target,
        versionId: version.versionId,
        download: true,
      });

      window.open(url, "_blank");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Download failed");
    }
  };

  const handleConfirm = async () => {
    if (!pending) return;

    const { kind, version } = pending;
    const label = shortVersionId(version.versionId);

    try {
      if (kind === "restore") {
        await versionsApi.restore({ ...target, versionId: version.versionId });
        toast.success(`Restored version ${label}`);
      } else {
        await versionsApi.remove({ ...target, versionId: version.versionId });
        toast.success(
          version.isDeleteMarker ? "Removed delete marker" : `Deleted version ${label}`,
        );
      }

      if (previewing?.versionId === version.versionId) setPreviewing(null);

      await refreshAfterChange();
    } catch (err) {
      toast.error(
        err instanceof ApiError
          ? err.message
          : kind === "restore"
            ? "Restore failed"
            : "Delete failed",
      );
    }
  };

  if (versionsQuery.isError) {
    return (
      <InlineError
        error={versionsQuery.error}
        fallback="Could not load the version history."
        onRetry={() => void versionsQuery.refetch()}
      />
    );
  }

  if (!versionsQuery.data) return <ListSkeleton />;

  const pendingLabel = pending ? shortVersionId(pending.version.versionId) : "";

  return (
    <div className="space-y-3">
      {suspended && (
        <p className="rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          Versioning is suspended: earlier versions are kept, but new changes replace the current
          version.
        </p>
      )}

      {previewing && (
        <VersionPreview
          connectionId={connectionId}
          bucket={bucket}
          objectKey={objectKey}
          head={head}
          version={previewing}
          onClose={() => setPreviewing(null)}
        />
      )}

      {versions.length === 0 ? (
        <Notice>
          <p>No versions found for this file.</p>
        </Notice>
      ) : (
        <ul
          className="divide-y divide-border rounded-lg border border-border"
          aria-label="Versions"
        >
          {versions.map((version) => (
            <VersionRow
              key={version.versionId}
              version={version}
              permissions={permissions}
              previewing={previewing?.versionId === version.versionId}
              onPreview={() => setPreviewing(version)}
              onDownload={() => void handleDownload(version)}
              onRestore={() => setPending({ kind: "restore", version })}
              onDelete={() => setPending({ kind: "delete", version })}
            />
          ))}
        </ul>
      )}

      {versionsQuery.hasNextPage && (
        <Button
          variant="outline"
          size="xs"
          className="w-full"
          disabled={versionsQuery.isFetchingNextPage}
          onClick={() => void versionsQuery.fetchNextPage()}
        >
          {versionsQuery.isFetchingNextPage ? "Loading…" : "Load older versions"}
        </Button>
      )}

      <ConfirmDialog
        open={pending?.kind === "restore"}
        onOpenChange={(open) => !open && setPending(null)}
        variant="default"
        title="Restore this version?"
        description={
          <>
            A copy of version <span className="font-mono text-foreground">{pendingLabel}</span>{" "}
            becomes the latest version of{" "}
            <span className="font-mono text-foreground">{filename}</span>. The current version stays
            in the history.
          </>
        }
        confirmLabel="Restore version"
        onConfirm={handleConfirm}
      />

      <ConfirmDialog
        open={pending?.kind === "delete"}
        onOpenChange={(open) => !open && setPending(null)}
        title={
          pending?.version.isDeleteMarker ? "Remove delete marker?" : "Delete version permanently?"
        }
        description={
          pending?.version.isDeleteMarker ? (
            <>
              Removing this delete marker permanently erases it from the history.
              {pending.version.isLatest ? " The previous version becomes current again." : ""}
            </>
          ) : (
            <>
              Version <span className="font-mono text-foreground">{pendingLabel}</span> of{" "}
              <span className="font-mono text-foreground">{filename}</span> will be permanently
              deleted. This cannot be undone.
            </>
          )
        }
        confirmLabel="Delete permanently"
        onConfirm={handleConfirm}
      />
    </div>
  );
}

function VersionRow({
  version,
  permissions,
  previewing,
  onPreview,
  onDownload,
  onRestore,
  onDelete,
}: {
  version: ObjectVersionDto;
  permissions: BrowserPermissions;
  previewing: boolean;
  onPreview: () => void;
  onDownload: () => void;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const label = shortVersionId(version.versionId);
  const canRestore = !version.isLatest && !version.isDeleteMarker && permissions.can("edit");

  const restoreHint = version.isDeleteMarker
    ? "Delete markers can't be restored"
    : version.isLatest
      ? "This is already the latest version"
      : (permissions.reason("edit") ?? "Restore as latest");

  return (
    <li
      className={`flex items-center justify-between gap-2 px-2.5 py-2 ${previewing ? "bg-muted/50" : ""}`}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className="truncate font-mono text-[11px] text-foreground"
            title={version.versionId}
          >
            {label}
          </span>
          {version.isLatest && <Badge variant="signal">Latest</Badge>}
          {version.isDeleteMarker && <Badge variant="amber">Delete marker</Badge>}
        </div>
        <div className="font-mono text-[10px] text-muted-foreground">
          {version.isDeleteMarker ? "—" : formatBytes(version.size)} ·{" "}
          {version.lastModified ? (
            <time dateTime={version.lastModified}>{formatModified(version.lastModified)}</time>
          ) : (
            "—"
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center">
        {!version.isDeleteMarker && (
          <>
            <HintTooltip content="Preview">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Preview version ${label}`}
                aria-pressed={previewing}
                onClick={onPreview}
              >
                <Eye strokeWidth={1.5} />
              </Button>
            </HintTooltip>
            <HintTooltip content="Download">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Download version ${label}`}
                onClick={onDownload}
              >
                <Download strokeWidth={1.5} />
              </Button>
            </HintTooltip>
            <HintTooltip content={restoreHint} wrapDisabled={!canRestore}>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Restore version ${label}`}
                disabled={!canRestore}
                onClick={onRestore}
              >
                <RotateCcw strokeWidth={1.5} />
              </Button>
            </HintTooltip>
          </>
        )}
        <HintTooltip
          content={permissions.reason("delete") ?? "Delete permanently"}
          wrapDisabled={!permissions.can("delete")}
        >
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground hover:text-destructive"
            aria-label={`Delete version ${label} permanently`}
            disabled={!permissions.can("delete")}
            onClick={onDelete}
          >
            <Trash2 strokeWidth={1.5} />
          </Button>
        </HintTooltip>
      </div>
    </li>
  );
}

function VersionPreview({
  connectionId,
  bucket,
  objectKey,
  head,
  version,
  onClose,
}: {
  connectionId: string;
  bucket: string;
  objectKey: string;
  head: ObjectHeadDto | undefined;
  version: ObjectVersionDto;
  onClose: () => void;
}) {
  const urlQuery = useQuery(
    versionUrlQueryOptions(connectionId, bucket, objectKey, version.versionId),
  );

  const label = shortVersionId(version.versionId);

  const versionHead: ObjectHeadDto = {
    key: objectKey,
    contentType: head?.contentType ?? "",
    cacheControl: head?.cacheControl ?? "",
    contentDisposition: head?.contentDisposition ?? "",
    metadata: {},
    size: version.size,
    etag: version.etag,
    lastModified: version.lastModified,
    storageClass: version.storageClass,
  };

  return (
    <section className="space-y-2" aria-label={`Preview of version ${label}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-muted-foreground">
          Previewing version <span className="text-foreground">{label}</span>
        </span>
        <HintTooltip content="Close version preview">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Close version preview"
            onClick={onClose}
          >
            <X strokeWidth={1.5} />
          </Button>
        </HintTooltip>
      </div>
      {urlQuery.isError ? (
        <InlineError
          error={urlQuery.error}
          fallback="Could not open this version."
          onRetry={() => void urlQuery.refetch()}
        />
      ) : (
        <ObjectPreview
          key={version.versionId}
          connectionId={connectionId}
          bucket={bucket}
          objectKey={objectKey}
          head={versionHead}
          previewUrl={urlQuery.data?.url ?? null}
          canEdit={false}
          onSaved={() => {}}
        />
      )}
    </section>
  );
}
