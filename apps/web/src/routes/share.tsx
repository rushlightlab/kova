import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Clock,
  Download,
  File,
  Folder,
  Lock,
  Upload,
  X,
} from "lucide-react";
import { KovaMark } from "@/components/kova-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, ApiError } from "@/lib/api";
import {
  checkFileAgainstLimits,
  describeUploadLimits,
  type ShareUploadLimits,
} from "@/lib/share-limits";
import { formatBytes } from "@/lib/uploader";

/** Parallel anonymous uploads per page (each is one signed PUT straight to storage). */
const MAX_PARALLEL_UPLOADS = 3;

interface PublicShareResponse {
  locked: boolean;
  mode: "download" | "upload" | "both";
  targetKind?: "object" | "folder";
  expiresAt?: number | null;
  upload?: ShareUploadLimits | null;
  subPath?: string;
  nextContinuationToken?: string | null;
  prefixes?: string[];
  objects?: Array<{
    subPath: string;
    name: string;
    size: number;
    lastModified: string | null;
  }>;
}

interface UploadUrlResponse {
  url: string;
  key: string;
  renamed: boolean;
  headers: Record<string, string>;
}

interface UploadItem {
  id: string;
  file: File;
  progress: number;
  status: "queued" | "uploading" | "done" | "error";
  error?: string;
  savedAs?: string;
}

export interface ShareErrorDescription {
  title: string;
  body: string;
  retryable: boolean;
}

/** Maps public share API errors to a specific, user-facing state. */
export function describeShareError(err: Error | null): ShareErrorDescription {
  const code = err instanceof ApiError ? err.code : "";
  const status = err instanceof ApiError ? err.status : 0;

  if (code === "SHARE_EXPIRED") {
    return {
      title: "This link has expired",
      body: "Ask the sender for a new link.",
      retryable: false,
    };
  }

  if (code === "DOWNLOAD_LIMIT_REACHED") {
    return {
      title: "Download limit reached",
      body: "This link has been used the maximum number of times. Ask the sender for a new one.",
      retryable: false,
    };
  }

  if (code === "RATE_LIMITED") {
    return {
      title: "Too many requests",
      body: "Wait a minute, then try again.",
      retryable: true,
    };
  }

  if (code === "NOT_FOUND" || status === 404) {
    return {
      title: "Link not found or revoked",
      body: "This share link does not exist or the sender turned it off.",
      retryable: false,
    };
  }

  if (status === 0 || status >= 500) {
    return {
      title: "Can't reach Kova",
      body: "The server did not respond. Check your connection and try again.",
      retryable: true,
    };
  }

  return {
    title: "This link can't be opened",
    body: err?.message ?? "Something went wrong.",
    retryable: true,
  };
}

/** "Expires in 3 days" style label for the share header. */
export function formatShareExpiry(expiresAt: number | null | undefined, now = Date.now()): string {
  if (!expiresAt) return "No expiry";

  const ms = expiresAt - now;

  if (ms <= 0) return "Expired";

  const hours = Math.round(ms / 3600_000);

  if (hours < 1) return "Expires in less than an hour";

  if (hours < 48) return `Expires in ${hours} hour${hours === 1 ? "" : "s"}`;

  return `Expires in ${Math.round(hours / 24)} days · ${new Date(expiresAt).toLocaleDateString()}`;
}

function describeUnlockError(err: Error): string {
  if (err instanceof ApiError) {
    if (err.code === "INVALID_PASSCODE") return "That passcode is incorrect.";

    if (err.code === "RATE_LIMITED") {
      return "Too many incorrect attempts. Wait 15 minutes, then try again.";
    }

    if (err.status === 0 || err.status >= 500) return "Can't reach Kova. Try again.";

    return err.message;
  }

  return "Could not unlock this link.";
}

function describeUploadError(err: Error): string {
  if (err instanceof ApiError) {
    if (err.code === "FILE_TOO_LARGE") return "File is larger than this link allows";

    if (err.code === "FILE_TYPE_NOT_ALLOWED") return err.message;

    if (err.code === "LOCKED") return "Passcode expired. Reload the page and unlock again";

    return err.message;
  }

  return err.message || "Upload failed";
}

/** Signed PUT with upload progress (fetch has no upload progress events). */
function putWithProgress(
  target: UploadUrlResponse,
  file: File,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", target.url);

    for (const [name, value] of Object.entries(target.headers)) {
      xhr.setRequestHeader(name, value);
    }

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else if (xhr.status === 412) {
        reject(new Error("A file with this name appeared meanwhile. Upload it again"));
      } else {
        reject(new Error(`Storage rejected the upload (${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error("Network error. Check your connection and retry"));
    xhr.send(file);
  });
}

export function PublicSharePage() {
  const { token } = useParams({ from: "/s/$token" });

  return <PublicShareView token={token} />;
}

export function PublicShareView({ token }: { token: string }) {
  const [subPath, setSubPath] = useState("");
  const encodedToken = encodeURIComponent(token);

  const shareQuery = useInfiniteQuery({
    queryKey: ["public-share", token, subPath],
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams();

      if (subPath) qs.set("subPath", subPath);

      if (pageParam) qs.set("continuationToken", pageParam);

      const suffix = qs.toString() ? `?${qs.toString()}` : "";

      return apiFetch<PublicShareResponse>(`/api/public/shares/${encodedToken}${suffix}`);
    },
    // "" = first page; later pages carry the provider's continuation token
    initialPageParam: "",
    getNextPageParam: (last) => last.nextContinuationToken ?? undefined,
    retry: false,
  });

  const first = shareQuery.data?.pages[0];

  return (
    <div className="flex min-h-dvh flex-col bg-sidebar">
      <header className="flex h-14 items-center justify-between gap-3 border-b border-sidebar-border px-5">
        <div className="kova-mark-group flex items-center gap-2">
          <KovaMark className="h-5 w-5 text-foreground" />
          <span className="font-display text-base font-bold tracking-tight">kova</span>
          <Badge variant="concrete">Shared</Badge>
        </div>
        <div className="flex items-center gap-3">
          {first && !first.locked && (
            <span className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
              <Clock className="h-3 w-3" />
              {formatShareExpiry(first.expiresAt)}
            </span>
          )}
          <ThemeToggle />
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center p-5">
        {shareQuery.isLoading ? (
          <div className="font-mono text-xs text-muted-foreground">Loading shared link...</div>
        ) : shareQuery.isError || !first ? (
          <ShareUnavailable error={shareQuery.error} onRetry={() => void shareQuery.refetch()} />
        ) : first.locked ? (
          <UnlockForm token={token} targetKind={first.targetKind} />
        ) : (
          <SharedContent
            token={token}
            subPath={subPath}
            onNavigate={setSubPath}
            pages={shareQuery.data?.pages ?? [first]}
            hasMore={Boolean(shareQuery.hasNextPage)}
            loadingMore={shareQuery.isFetchingNextPage}
            onLoadMore={() => void shareQuery.fetchNextPage()}
          />
        )}
      </main>
    </div>
  );
}

function ShareUnavailable({ error, onRetry }: { error: Error | null; onRetry: () => void }) {
  const described = describeShareError(error);

  return (
    <div
      role="alert"
      className="w-full max-w-md rounded-xl border border-input bg-background p-6 text-center shadow-sm"
    >
      <AlertTriangle strokeWidth={1.5} className="mx-auto mb-2 h-5 w-5 text-muted-foreground" />
      <h1 className="font-display text-lg font-bold">{described.title}</h1>
      <p className="mt-1 text-xs text-muted-foreground">{described.body}</p>
      {described.retryable && (
        <Button variant="outline" size="sm" className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

function UnlockForm({ token, targetKind }: { token: string; targetKind?: "object" | "folder" }) {
  const queryClient = useQueryClient();
  const [passcode, setPasscode] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setUnlocking(true);
    setUnlockError(null);

    try {
      await apiFetch<{ ok: boolean }>(`/api/public/shares/${encodeURIComponent(token)}/unlock`, {
        method: "POST",
        body: JSON.stringify({ password: passcode }),
      });
      setPasscode("");
      await queryClient.invalidateQueries({ queryKey: ["public-share", token] });
    } catch (err) {
      setUnlockError(err instanceof Error ? describeUnlockError(err) : "Could not unlock");
    } finally {
      setUnlocking(false);
    }
  };

  return (
    <form
      onSubmit={handleUnlock}
      className="w-full max-w-sm overflow-hidden rounded-xl border border-input bg-background shadow-xl"
    >
      <div className="border-b border-border px-5 py-4">
        <div className="flex items-center gap-2 font-display text-base font-bold">
          <Lock strokeWidth={1.5} className="h-4 w-4 text-primary" />
          <h1>Passcode required</h1>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Enter the passcode the sender gave you to open this shared{" "}
          {targetKind === "object" ? "file" : "folder"}.
        </p>
      </div>
      <div className="space-y-3 p-5">
        <div className="space-y-1">
          <label
            htmlFor="share-unlock-passcode"
            className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground"
          >
            Passcode
          </label>
          <Input
            id="share-unlock-passcode"
            type="password"
            mono
            required
            autoFocus
            autoComplete="off"
            value={passcode}
            aria-invalid={unlockError ? true : undefined}
            aria-describedby={unlockError ? "share-unlock-error" : undefined}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder="xxxx-xxxx"
          />
          {unlockError && (
            <p id="share-unlock-error" role="alert" className="font-mono text-xs text-destructive">
              {unlockError}
            </p>
          )}
        </div>
        <Button type="submit" variant="signal" className="w-full" disabled={unlocking}>
          {unlocking ? "Unlocking..." : "Unlock share"}
        </Button>
      </div>
    </form>
  );
}

function SharedContent({
  token,
  subPath,
  onNavigate,
  pages,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  token: string;
  subPath: string;
  onNavigate: (subPath: string) => void;
  pages: PublicShareResponse[];
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  const first = pages[0]!;
  const encodedToken = encodeURIComponent(token);
  const canDownload = first.mode !== "upload";
  const canUpload = first.mode !== "download" && first.targetKind !== "object";
  const prefixes = pages.flatMap((p) => p.prefixes ?? []);
  const objects = pages.flatMap((p) => p.objects ?? []);
  const zipQuery = subPath ? `?subPath=${encodeURIComponent(subPath)}` : "";

  return (
    <div className="w-full max-w-3xl space-y-4">
      {canUpload && <UploadPanel token={token} subPath={subPath} limits={first.upload ?? null} />}

      {canDownload && (
        <div className="overflow-hidden rounded-xl border border-input bg-background shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3.5">
            {first.targetKind === "object" ? (
              <div className="font-mono text-xs text-muted-foreground">Shared file</div>
            ) : (
              <nav aria-label="Folder path" className="flex items-center gap-1 font-mono text-xs">
                <button
                  type="button"
                  onClick={() => onNavigate("")}
                  className="font-medium hover:text-primary"
                >
                  root
                </button>
                {subPath
                  .split("/")
                  .filter(Boolean)
                  .map((seg, i, arr) => {
                    const next = `${arr.slice(0, i + 1).join("/")}/`;

                    return (
                      <span key={next} className="flex items-center gap-1">
                        <ChevronRight className="h-3 w-3 text-muted-foreground" />
                        <button
                          type="button"
                          onClick={() => onNavigate(next)}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          {seg}
                        </button>
                      </span>
                    );
                  })}
              </nav>
            )}

            {first.targetKind !== "object" && objects.length + prefixes.length > 0 && (
              <a
                href={`/api/public/shares/${encodedToken}/zip${zipQuery}`}
                className="inline-flex items-center gap-1 rounded-md border border-input px-2 py-1 font-mono text-[10.5px] hover:border-primary hover:text-primary"
              >
                <Download className="h-3 w-3" /> Download all (ZIP)
              </a>
            )}
          </div>

          <div className="divide-y divide-border">
            {prefixes.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => onNavigate(p)}
                className="flex w-full items-center gap-2.5 px-5 py-3 text-left font-mono text-xs hover:bg-muted/60"
              >
                <Folder strokeWidth={1.5} className="h-4 w-4 text-primary" />
                <span>{p.slice(subPath.length)}</span>
              </button>
            ))}

            {objects.map((o) => (
              <div
                key={o.subPath}
                className="flex items-center justify-between gap-3 px-5 py-3 font-mono text-xs"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <File strokeWidth={1.5} className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{o.name}</span>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-[11px] text-muted-foreground">{formatBytes(o.size)}</span>
                  <a
                    href={`/api/public/shares/${encodedToken}/download?subPath=${encodeURIComponent(o.subPath)}`}
                    aria-label={`Download ${o.name}`}
                    className="rounded-md border border-input px-2 py-1 text-[10.5px] hover:border-primary hover:text-primary"
                  >
                    <Download className="inline h-3 w-3" /> Download
                  </a>
                </div>
              </div>
            ))}

            {prefixes.length === 0 && objects.length === 0 && (
              <div className="p-8 text-center font-mono text-xs text-muted-foreground">
                This shared folder is empty.
              </div>
            )}
          </div>

          {hasMore && (
            <div className="border-t border-border p-3 text-center">
              <Button variant="outline" size="sm" disabled={loadingMore} onClick={onLoadMore}>
                {loadingMore ? "Loading..." : "Load more"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function UploadPanel({
  token,
  subPath,
  limits,
}: {
  token: string;
  subPath: string;
  limits: ShareUploadLimits | null;
}) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<UploadItem[]>([]);
  const activeRef = useRef(0);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const limitsText = describeUploadLimits(limits);

  const patch = (id: string, changes: Partial<UploadItem>) =>
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...changes } : it)));

  const runUpload = async (item: UploadItem) => {
    patch(item.id, { status: "uploading", progress: 0 });

    try {
      const target = await apiFetch<UploadUrlResponse>(
        `/api/public/shares/${encodeURIComponent(token)}/upload-url`,
        {
          method: "POST",
          body: JSON.stringify({ filename: `${subPath}${item.file.name}`, size: item.file.size }),
        },
      );

      await putWithProgress(target, item.file, (progress) => patch(item.id, { progress }));
      patch(item.id, {
        status: "done",
        progress: 1,
        savedAs: target.renamed ? target.key.split("/").pop() : undefined,
      });
    } catch (err) {
      patch(item.id, {
        status: "error",
        error: err instanceof Error ? describeUploadError(err) : "Upload failed",
      });
    }
  };

  const pump = () => {
    while (activeRef.current < MAX_PARALLEL_UPLOADS && queueRef.current.length > 0) {
      const next = queueRef.current.shift()!;
      activeRef.current++;

      void runUpload(next).finally(() => {
        activeRef.current--;
        pump();

        if (activeRef.current === 0 && queueRef.current.length === 0) {
          void queryClient.invalidateQueries({ queryKey: ["public-share", token] });
        }
      });
    }
  };

  const addFiles = (files: FileList | File[]) => {
    const added: UploadItem[] = Array.from(files).map((file) => {
      const problem = checkFileAgainstLimits(file, limits);

      return {
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        progress: 0,
        status: problem ? "error" : "queued",
        error: problem ?? undefined,
      };
    });

    if (added.length === 0) return;

    setItems((prev) => [...prev, ...added]);
    queueRef.current.push(...added.filter((it) => it.status === "queued"));
    pump();
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);

    if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files);
  };

  return (
    <section
      aria-label="Upload files"
      className="overflow-hidden rounded-xl border border-input bg-background shadow-sm"
    >
      <div
        data-testid="share-drop-zone"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`m-4 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-center transition-colors ${
          dragging ? "border-primary bg-primary/5" : "border-border"
        }`}
      >
        <Upload strokeWidth={1.5} className="h-5 w-5 text-primary" />
        <div className="text-sm">
          <span className="font-medium">Drop files here</span> or{" "}
          <button
            type="button"
            className="font-medium text-primary underline underline-offset-2"
            onClick={() => fileRef.current?.click()}
          >
            browse
          </button>
        </div>
        <p id="share-upload-limits" className="font-mono text-[11px] text-muted-foreground">
          {limitsText || "Any file type"} · Existing files are never replaced
        </p>
        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          aria-describedby="share-upload-limits"
          onChange={(e) => {
            if (e.target.files?.length) {
              addFiles(e.target.files);
              e.target.value = "";
            }
          }}
        />
      </div>

      {items.length > 0 && (
        <ul aria-label="Uploads" className="space-y-2 border-t border-border px-5 py-3">
          {items.map((it) => (
            <li key={it.id} className="space-y-1 font-mono text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate">{it.file.name}</span>
                <span
                  className={
                    it.status === "error"
                      ? "shrink-0 text-destructive"
                      : it.status === "done"
                        ? "shrink-0 text-emerald-600 dark:text-emerald-400"
                        : "shrink-0 text-muted-foreground"
                  }
                >
                  {it.status === "done" ? (
                    <span className="inline-flex items-center gap-1">
                      <Check className="h-3 w-3" />
                      {it.savedAs ? `uploaded as ${it.savedAs}` : "uploaded"}
                    </span>
                  ) : it.status === "error" ? (
                    <span className="inline-flex items-center gap-1">
                      <X className="h-3 w-3" />
                      {it.error}
                    </span>
                  ) : it.status === "queued" ? (
                    "waiting"
                  ) : (
                    `${Math.round(it.progress * 100)}%`
                  )}
                </span>
              </div>
              {(it.status === "uploading" || it.status === "queued") && (
                <div
                  role="progressbar"
                  aria-label={`Uploading ${it.file.name}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(it.progress * 100)}
                  className="h-1 overflow-hidden rounded bg-muted"
                >
                  <div
                    className="h-full bg-primary transition-[width]"
                    style={{ width: `${Math.round(it.progress * 100)}%` }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
