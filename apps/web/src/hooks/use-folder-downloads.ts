import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { objectsApi, type ConnectionDto } from "@/lib/api";
import { downloadObjectToLocalDirectory, type LocalDirectoryHandle } from "@/lib/folder-download";

export type FolderDownloadStatus =
  | "scanning"
  | "downloading"
  | "paused"
  | "completed"
  | "cancelled"
  | "failed";

export interface FolderDownloadFailure {
  key: string;
  message: string;
}

export interface FolderDownloadJob {
  id: string;
  label: string;
  targetName: string;
  bucket: string;
  status: FolderDownloadStatus;
  totalFiles: number;
  completedFiles: number;
  skippedFiles: number;
  failedFiles: number;
  totalBytes: number;
  loadedBytes: number;
  viaProxy: boolean;
  failures: FolderDownloadFailure[];
  error?: string;
}

export interface StartFolderSyncInput {
  connection: ConnectionDto;
  bucket: string;
  keys: string[];
  prefixes: string[];
  basePrefix: string;
  label: string;
  dirHandle: LocalDirectoryHandle;
  skipExisting?: boolean;
  concurrency?: number;
}

interface SyncItem {
  key: string;
  relativePath: string;
  size: number;
}

interface JobRuntime {
  connection: ConnectionDto;
  bucket: string;
  dirHandle: LocalDirectoryHandle;
  skipExisting: boolean;
  concurrency: number;
  controller: AbortController;
  paused: boolean;
  viaProxy: boolean;
  resumeWaiters: Array<() => void>;
  failedItems: SyncItem[];
  presignCache: Map<string, string>;
  pendingPresignKeys: string[];
  presignInFlight: Promise<void> | null;
}

const MAX_RECORDED_FAILURES = 100;
const PRESIGN_BATCH_SIZE = 50;
const DEFAULT_SYNC_CONCURRENCY = 4;

function createJobId(): string {
  return `dl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function relativeSyncPath(key: string, basePrefix: string): string {
  if (basePrefix !== "" && key.startsWith(basePrefix)) {
    const stripped = key.slice(basePrefix.length);

    if (stripped.length > 0) return stripped;
  }

  return key;
}

function proxyDownloadUrl(connectionId: string, bucket: string, key: string): string {
  const qs = new URLSearchParams({
    connectionId,
    bucket,
    key,
    download: "1",
  });

  return `/api/objects/proxy?${qs.toString()}`;
}

function isNetworkCorsError(err: Error | string): boolean {
  return err instanceof TypeError;
}

function waitForResume(runtime: JobRuntime): Promise<void> {
  if (!runtime.paused || runtime.controller.signal.aborted) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    runtime.resumeWaiters.push(resolve);
  });
}

function wakeWaiters(runtime: JobRuntime): void {
  const waiters = runtime.resumeWaiters.splice(0, runtime.resumeWaiters.length);

  for (const wake of waiters) {
    wake();
  }
}

/**
 * Manages rclone-style direct-to-folder downloads using the browser File System
 * Access API. Streams directly from presigned S3 URLs when possible, falling back
 * to Kova's proxy route automatically if CORS blocks browser fetches.
 */
export function useFolderDownloads() {
  const [jobs, setJobs] = useState<FolderDownloadJob[]>([]);
  const jobsRef = useRef(new Map<string, FolderDownloadJob>());
  const runtimeRef = useRef(new Map<string, JobRuntime>());

  // Leaving the browser cancels in-flight syncs instead of orphaning workers
  // that can no longer be seen or cancelled in the downloads tray.
  useEffect(() => {
    const runtimes = runtimeRef.current;
    const savedJobs = jobsRef.current;

    return () => {
      for (const runtime of runtimes.values()) {
        runtime.controller.abort();
        wakeWaiters(runtime);
      }

      runtimes.clear();
      savedJobs.clear();
    };
  }, []);

  const commit = useCallback(() => setJobs([...jobsRef.current.values()]), []);

  const patchJob = useCallback(
    (id: string, next: Partial<FolderDownloadJob>) => {
      const current = jobsRef.current.get(id);

      if (!current) return;

      jobsRef.current.set(id, { ...current, ...next });
      commit();
    },
    [commit],
  );

  const fetchUrlFor = useCallback(
    async (
      id: string,
      runtime: JobRuntime,
      key: string,
    ): Promise<{ url: string; proxied: boolean }> => {
      if (runtime.viaProxy) {
        return {
          url: proxyDownloadUrl(runtime.connection.id, runtime.bucket, key),
          proxied: true,
        };
      }

      const cached = runtime.presignCache.get(key);

      if (cached) {
        runtime.presignCache.delete(key);

        return { url: cached, proxied: false };
      }

      while (!runtime.presignCache.has(key) && runtime.pendingPresignKeys.length > 0) {
        if (runtime.presignInFlight) {
          await runtime.presignInFlight;
          continue;
        }

        const batch = runtime.pendingPresignKeys.splice(0, PRESIGN_BATCH_SIZE);

        if (!batch.includes(key)) {
          batch.unshift(key);
        }

        const loadBatch = (async () => {
          const { urls } = await objectsApi.presignGetBatch(
            {
              connectionId: runtime.connection.id,
              bucket: runtime.bucket,
              keys: batch,
            },
            runtime.controller.signal,
          );

          for (const entry of urls) {
            runtime.presignCache.set(entry.key, entry.url);
          }
        })();

        runtime.presignInFlight = loadBatch;

        try {
          await loadBatch;
        } finally {
          runtime.presignInFlight = null;
        }
      }

      const resolved = runtime.presignCache.get(key);

      if (resolved) {
        runtime.presignCache.delete(key);

        return { url: resolved, proxied: false };
      }

      const single = await objectsApi.presignGet({
        connectionId: runtime.connection.id,
        bucket: runtime.bucket,
        key,
        download: true,
      });

      if (runtime.viaProxy) {
        return {
          url: proxyDownloadUrl(runtime.connection.id, runtime.bucket, key),
          proxied: true,
        };
      }

      patchJob(id, { viaProxy: false });

      return { url: single.url, proxied: false };
    },
    [patchJob],
  );

  const runItems = useCallback(
    async (id: string, runtime: JobRuntime, items: SyncItem[]) => {
      runtime.pendingPresignKeys = items.map((item) => item.key);
      runtime.presignCache.clear();
      runtime.failedItems = [];

      let nextIndex = 0;
      const workerCount = Math.min(Math.max(1, runtime.concurrency), items.length);

      const workers = Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
          if (runtime.controller.signal.aborted) return;

          await waitForResume(runtime);

          if (runtime.controller.signal.aborted) return;

          const item = items[nextIndex];
          nextIndex++;

          if (!item) return;

          try {
            const target = await fetchUrlFor(id, runtime, item.key);
            let outcome;

            try {
              outcome = await downloadObjectToLocalDirectory({
                rootDir: runtime.dirHandle,
                relativePath: item.relativePath,
                url: target.url,
                expectedSize: item.size,
                skipExisting: runtime.skipExisting,
                signal: runtime.controller.signal,
                credentials: target.proxied ? "include" : "omit",
                onBytes: (delta) => {
                  const job = jobsRef.current.get(id);

                  if (job) {
                    patchJob(id, { loadedBytes: job.loadedBytes + delta });
                  }
                },
              });
            } catch (err) {
              if (
                !target.proxied &&
                !runtime.controller.signal.aborted &&
                isNetworkCorsError(err instanceof Error ? err : String(err))
              ) {
                runtime.viaProxy = true;
                patchJob(id, { viaProxy: true });
                outcome = await downloadObjectToLocalDirectory({
                  rootDir: runtime.dirHandle,
                  relativePath: item.relativePath,
                  url: proxyDownloadUrl(runtime.connection.id, runtime.bucket, item.key),
                  expectedSize: item.size,
                  skipExisting: runtime.skipExisting,
                  signal: runtime.controller.signal,
                  credentials: "include",
                  onBytes: (delta) => {
                    const job = jobsRef.current.get(id);

                    if (job) {
                      patchJob(id, { loadedBytes: job.loadedBytes + delta });
                    }
                  },
                });
              } else {
                throw err;
              }
            }

            const job = jobsRef.current.get(id);

            if (!job) return;

            if (outcome === "skipped") {
              patchJob(id, {
                skippedFiles: job.skippedFiles + 1,
                loadedBytes: job.loadedBytes + Math.max(0, item.size),
              });
            } else {
              patchJob(id, { completedFiles: job.completedFiles + 1 });
            }
          } catch (err) {
            if (runtime.controller.signal.aborted) return;

            runtime.failedItems.push(item);

            const job = jobsRef.current.get(id);

            if (!job) return;

            const message = err instanceof Error ? err.message : "Download failed";

            const nextFailures =
              job.failures.length < MAX_RECORDED_FAILURES
                ? [...job.failures, { key: item.key, message }]
                : job.failures;

            patchJob(id, {
              failedFiles: job.failedFiles + 1,
              failures: nextFailures,
            });
          }
        }
      });

      await Promise.all(workers);

      if (runtime.controller.signal.aborted) {
        patchJob(id, { status: "cancelled" });

        return;
      }

      const finalJob = jobsRef.current.get(id);

      if (!finalJob) return;

      if (
        finalJob.failedFiles > 0 &&
        finalJob.completedFiles === 0 &&
        finalJob.skippedFiles === 0
      ) {
        patchJob(id, { status: "failed", error: finalJob.failures[0]?.message });
      } else {
        patchJob(id, { status: "completed" });
      }
    },
    [fetchUrlFor, patchJob],
  );

  const startFolderSync = useCallback(
    async (input: StartFolderSyncInput): Promise<void> => {
      const id = createJobId();

      const runtime: JobRuntime = {
        connection: input.connection,
        bucket: input.bucket,
        dirHandle: input.dirHandle,
        skipExisting: input.skipExisting ?? true,
        concurrency: input.concurrency ?? DEFAULT_SYNC_CONCURRENCY,
        controller: new AbortController(),
        paused: false,
        viaProxy: input.connection.proxyMode,
        resumeWaiters: [],
        failedItems: [],
        presignCache: new Map(),
        pendingPresignKeys: [],
        presignInFlight: null,
      };

      jobsRef.current.set(id, {
        id,
        label: input.label,
        targetName: input.dirHandle.name,
        bucket: input.bucket,
        status: "scanning",
        totalFiles: 0,
        completedFiles: 0,
        skippedFiles: 0,
        failedFiles: 0,
        totalBytes: 0,
        loadedBytes: 0,
        viaProxy: input.connection.proxyMode,
        failures: [],
      });
      runtimeRef.current.set(id, runtime);
      commit();

      try {
        const seen = new Set<string>();
        const items: SyncItem[] = [];
        let totalBytes = 0;

        for (const key of input.keys) {
          if (runtime.controller.signal.aborted) {
            patchJob(id, { status: "cancelled" });

            return;
          }

          if (seen.has(key)) continue;

          seen.add(key);
          let size = 0;

          try {
            const head = await objectsApi.head(input.connection.id, input.bucket, key);
            size = head.size;
          } catch {
            // Let the actual GET report missing/denied errors.
          }

          items.push({
            key,
            relativePath: relativeSyncPath(key, input.basePrefix),
            size,
          });
          totalBytes += size;
          patchJob(id, { totalFiles: items.length, totalBytes });
        }

        for (const prefix of input.prefixes) {
          let token: string | undefined;

          do {
            if (runtime.controller.signal.aborted) {
              patchJob(id, { status: "cancelled" });

              return;
            }

            const page = await objectsApi.listRecursive({
              connectionId: input.connection.id,
              bucket: input.bucket,
              prefix,
              continuationToken: token,
              signal: runtime.controller.signal,
            });

            for (const obj of page.objects) {
              if (seen.has(obj.key)) continue;

              seen.add(obj.key);
              items.push({
                key: obj.key,
                relativePath: relativeSyncPath(obj.key, input.basePrefix),
                size: obj.size,
              });
              totalBytes += obj.size;
            }

            patchJob(id, { totalFiles: items.length, totalBytes });
            token =
              page.isTruncated && page.nextContinuationToken
                ? page.nextContinuationToken
                : undefined;
          } while (token);
        }

        if (items.length === 0) {
          toast.info("There are no files to sync");
          patchJob(id, { status: "completed" });

          return;
        }

        patchJob(id, { status: "downloading", totalFiles: items.length, totalBytes });
        await runItems(id, runtime, items);
      } catch (err) {
        if (runtime.controller.signal.aborted) {
          patchJob(id, { status: "cancelled" });

          return;
        }

        const message = err instanceof Error ? err.message : "Folder sync failed";
        toast.error(message);
        patchJob(id, { status: "failed", error: message });
      }
    },
    [commit, patchJob, runItems],
  );

  const togglePause = useCallback(
    (id: string) => {
      const runtime = runtimeRef.current.get(id);
      const job = jobsRef.current.get(id);

      if (!runtime || !job || (job.status !== "downloading" && job.status !== "paused")) return;

      runtime.paused = !runtime.paused;
      patchJob(id, { status: runtime.paused ? "paused" : "downloading" });

      if (!runtime.paused) {
        wakeWaiters(runtime);
      }
    },
    [patchJob],
  );

  const cancel = useCallback(
    (id: string) => {
      const runtime = runtimeRef.current.get(id);

      if (!runtime) return;

      runtime.controller.abort();
      wakeWaiters(runtime);
      patchJob(id, { status: "cancelled" });
    },
    [patchJob],
  );

  const retryFailed = useCallback(
    (id: string) => {
      const runtime = runtimeRef.current.get(id);
      const job = jobsRef.current.get(id);

      if (!runtime || !job || runtime.failedItems.length === 0) return;

      const items = [...runtime.failedItems];
      runtime.controller = new AbortController();
      runtime.paused = false;
      patchJob(id, {
        status: "downloading",
        failedFiles: 0,
        failures: [],
        error: undefined,
      });
      void runItems(id, runtime, items);
    },
    [patchJob, runItems],
  );

  const dismiss = useCallback(
    (id: string) => {
      runtimeRef.current.get(id)?.controller.abort();
      runtimeRef.current.delete(id);
      jobsRef.current.delete(id);
      commit();
    },
    [commit],
  );

  const clearFinished = useCallback(() => {
    for (const [id, job] of jobsRef.current) {
      if (job.status === "completed" || job.status === "cancelled" || job.status === "failed") {
        jobsRef.current.delete(id);
        runtimeRef.current.delete(id);
      }
    }

    commit();
  }, [commit]);

  return {
    jobs,
    startFolderSync,
    togglePause,
    cancel,
    retryFailed,
    dismiss,
    clearFinished,
  };
}
