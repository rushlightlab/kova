import { Link } from "@tanstack/react-router";
import { Folder, Plus, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { ConnectionDto } from "@/lib/api";

export function InspectorLoadingFallback() {
  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-48 w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-lg" />
    </div>
  );
}

/** Whole-pane placeholder while connections or buckets are still loading. */
export function BrowserPaneSkeleton() {
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3.5">
        <div className="flex items-center gap-2">
          <Skeleton className="h-4 w-4 rounded" />
          <Skeleton className="h-7 w-44 rounded-md" />
        </div>
        <div className="flex items-center gap-1.5">
          <Skeleton className="hidden h-7 w-24 rounded-md xl:block" />
          <Skeleton className="hidden h-7 w-52 rounded-md md:block" />
          <Skeleton className="h-7 w-20 rounded-md" />
        </div>
      </div>
      <div className="divide-y divide-border/60">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="flex h-[38px] items-center gap-3 px-3.5">
            <Skeleton className="h-4 w-4 rounded" />
            <Skeleton className="h-4 w-4 rounded" />
            <Skeleton className="h-3.5 flex-1 max-w-[260px]" />
            <Skeleton className="ml-auto h-3 w-14" />
            <Skeleton className="hidden h-3 w-20 sm:block" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function BrowserListSkeleton() {
  return (
    <div className="divide-y divide-border/60">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex h-[38px] items-center gap-3 px-3.5">
          <Skeleton className="h-4 w-4 rounded" />
          <Skeleton className="h-4 w-4 rounded" />
          <Skeleton className="h-3.5" style={{ width: `${140 + ((i * 37) % 160)}px` }} />
          <Skeleton className="ml-auto h-3 w-14" />
          <Skeleton className="hidden h-3 w-20 sm:block" />
          <div className="w-8 shrink-0" />
        </div>
      ))}
    </div>
  );
}

export function BrowserGridSkeleton() {
  return (
    <div className="grid content-start auto-rows-max grid-cols-1 gap-2.5 p-4 min-[440px]:grid-cols-2 min-[680px]:grid-cols-3 min-[920px]:grid-cols-4 min-[1180px]:grid-cols-5 min-[1460px]:grid-cols-6">
      {Array.from({ length: 12 }).map((_, i) => (
        <div
          key={i}
          className="flex h-[120px] flex-col justify-between rounded-lg border border-border bg-card p-3"
        >
          <div className="flex h-7 items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Skeleton className="h-4 w-4 rounded" />
              <Skeleton className="h-5 w-5 rounded" />
            </div>
            <Skeleton className="h-5 w-5 rounded" />
          </div>
          <Skeleton className="h-3.5 w-3/4" />
          <div className="flex items-center justify-between border-t border-border/60 pt-2">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-3 w-16" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyFolderState() {
  return (
    <div className="flex h-full flex-col items-center justify-center p-8 text-center">
      <Upload strokeWidth={1.5} className="h-7 w-7 text-muted-foreground/60" />
      <div className="mt-2 font-mono text-xs text-muted-foreground">
        Drop files or folders here, or click Upload
      </div>
    </div>
  );
}

const PROVIDER_SHORTCUTS = [
  { label: "Cloudflare R2", provider: "cloudflare-r2" },
  { label: "AWS S3", provider: "aws-s3" },
  { label: "MinIO / Garage", provider: "minio" },
  { label: "Backblaze B2", provider: "backblaze-b2" },
] as const;

export function NoConnectionsState({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      {isAdmin ? (
        <div className="w-full max-w-lg rounded-xl border border-border bg-card p-6">
          <h2 className="font-display text-lg font-bold tracking-tight">
            Connect your first bucket
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Add an S3-compatible storage account to browse, preview, and share objects.
          </p>
          <div className="mt-4 grid grid-cols-2 gap-2">
            {PROVIDER_SHORTCUTS.map(({ label, provider }) => (
              <Link
                key={provider}
                to="/settings/$tab"
                params={{ tab: "connections" }}
                search={{ new: "1", provider }}
                className="flex items-center justify-between rounded-lg border border-border px-3 py-2.5 font-mono text-xs transition-colors hover:border-primary hover:bg-accent"
              >
                <span>{label}</span>
                <Plus strokeWidth={1.5} className="h-3.5 w-3.5 text-primary" />
              </Link>
            ))}
          </div>
        </div>
      ) : (
        <div className="max-w-sm text-center">
          <h2 className="font-display text-base font-bold">No buckets assigned yet</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Ask your Kova administrator to grant access to a storage connection or bucket.
          </p>
        </div>
      )}
    </div>
  );
}

export function NoBucketState({
  connection,
  loading,
  onCreateBucket,
}: {
  connection: ConnectionDto | null;
  loading: boolean;
  onCreateBucket: () => void;
}) {
  const scopedKey = connection?.capabilities?.scopedKey;

  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center">
        <Folder strokeWidth={1.5} className="mx-auto h-7 w-7 text-primary" />
        <h2 className="mt-3 font-display text-base font-bold tracking-tight">
          {loading
            ? "Checking buckets..."
            : `No buckets in ${connection?.name ?? "this connection"} yet`}
        </h2>
        {!loading && (
          <>
            <p className="mt-1 text-xs text-muted-foreground">
              {scopedKey
                ? "This API key is bucket-scoped and cannot list buckets automatically. Edit the connection to add your allowed bucket name(s)."
                : "Create your first bucket to start uploading, previewing, and sharing files."}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              {scopedKey || connection?.capabilities?.createBuckets === "no" ? (
                <Link to="/settings/$tab" params={{ tab: "connections" }}>
                  <Button variant="signal" size="sm" type="button">
                    Edit connection
                  </Button>
                </Link>
              ) : (
                <Button variant="signal" size="sm" type="button" onClick={onCreateBucket}>
                  <Plus strokeWidth={1.75} className="h-3.5 w-3.5" />
                  <span>Create your first bucket</span>
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
