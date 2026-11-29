import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { objectsApi, type ConnectionDto, type ObjectPageDto } from "@/lib/api";
import { parentPrefixOf } from "@/lib/browser-rows";
import { queryKeys } from "@/lib/queries";
import {
  DEFAULT_CONCURRENCY,
  describeUploadError,
  keepBothKey,
  sendAbortMultipartBeacon,
  UploadCancelledError,
  uploadFileToBucket,
  uploadModeFor,
  type UploadTaskState,
  type UploadTransport,
} from "@/lib/uploader";

export type UploadSource = FileList | File[] | Array<{ file: File; relativePath?: string }>;

export type ConflictChoice = "keep-both" | "replace" | "skip";

/** HEAD requests made per batch to find existing keys that no cached listing covers. */
const MAX_EXISTENCE_PROBES = 25;

interface TaskRuntime {
  file: File;
  proxyMode: boolean;
  controller: AbortController;
  paused: boolean;
}

function toUploadItems(files: UploadSource): Array<{ file: File; relPath: string }> {
  const rawEntries = files instanceof FileList ? Array.from(files) : files;

  return rawEntries.map((entry) => {
    if ("file" in entry) {
      return {
        file: entry.file,
        relPath: (entry.relativePath || entry.file.name).replace(/^\/+/, ""),
      };
    }

    const rel = entry.webkitRelativePath || entry.name;

    return { file: entry, relPath: rel.replace(/^\/+/, "") };
  });
}

/**
 * Keys known to exist, from every cached listing in the bucket, plus the folders
 * whose listing is cached in full (so absence there means the key is free).
 */
function readCachedKeys(queryClient: QueryClient, connectionId: string, bucket: string) {
  const existing = new Set<string>();
  const completePrefixes = new Set<string>();

  const cached = queryClient.getQueriesData<InfiniteData<ObjectPageDto>>({
    queryKey: queryKeys.objectsInBucket(connectionId, bucket),
  });

  for (const [key, data] of cached) {
    const listedPrefix = String(key[3] ?? "");

    if (!data?.pages) continue;

    for (const page of data.pages) {
      for (const o of page.objects) existing.add(o.key);
    }

    if (!data.pages.at(-1)?.isTruncated) completePrefixes.add(listedPrefix);
  }

  return { existing, completePrefixes };
}

async function findExistingKeys(
  queryClient: QueryClient,
  connectionId: string,
  bucket: string,
  keys: readonly string[],
): Promise<Set<string>> {
  const { existing, completePrefixes } = readCachedKeys(queryClient, connectionId, bucket);
  const found = new Set(keys.filter((k) => existing.has(k)));

  const unknown = keys
    .filter((k) => !existing.has(k) && !completePrefixes.has(parentPrefixOf(k)))
    .slice(0, MAX_EXISTENCE_PROBES);

  await Promise.all(
    unknown.map(async (key) => {
      try {
        await objectsApi.head(connectionId, bucket, key);
        found.add(key);
      } catch {
        // 404 (or no access): treat as free; the upload itself reports real errors
      }
    }),
  );

  return found;
}

function createTaskId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Upload queue for the browser: bounded concurrency, real cancel (aborts the
 * request), pause for multipart uploads, retry, removal of queued items, and a
 * Keep both / Replace / Skip decision when a key already exists.
 */
export function useUploads(target: {
  connection: ConnectionDto | null;
  bucket: string | null;
  prefix: string;
  /** Files uploading at once and parts per multipart upload (server-provided). */
  concurrency?: number;
  /** Server limit for proxied multipart parts; null when the server has no proxy-part route. */
  proxyPartMaxBytes?: number | null;
  /** Network edges, replaceable in tests. */
  transport?: UploadTransport;
  /** Called once the queue drains after uploads touched a bucket. */
  onSettled?: (connectionId: string, bucket: string) => void;
}) {
  const queryClient = useQueryClient();
  const [uploads, setUploads] = useState<UploadTaskState[]>([]);
  const tasksRef = useRef(new Map<string, UploadTaskState>());
  const runtimeRef = useRef(new Map<string, TaskRuntime>());
  const queueRef = useRef<string[]>([]);
  const activeRef = useRef(0);
  const touchedRef = useRef(new Map<string, { connectionId: string; bucket: string }>());
  const optionsRef = useRef(target);
  const pumpRef = useRef<() => void>(() => {});

  useEffect(() => {
    optionsRef.current = target;
  });

  const commit = useCallback(() => setUploads([...tasksRef.current.values()]), []);

  const patch = useCallback(
    (id: string, next: Partial<UploadTaskState>) => {
      const task = tasksRef.current.get(id);

      if (!task) return;

      tasksRef.current.set(id, { ...task, ...next });
      commit();
    },
    [commit],
  );

  const remove = useCallback(
    (id: string) => {
      tasksRef.current.delete(id);
      runtimeRef.current.delete(id);
      queueRef.current = queueRef.current.filter((q) => q !== id);
      commit();
    },
    [commit],
  );

  const settle = useCallback(() => {
    const touched = [...touchedRef.current.values()];

    touchedRef.current.clear();

    for (const { connectionId, bucket } of touched) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.objectsInBucket(connectionId, bucket),
      });
      optionsRef.current.onSettled?.(connectionId, bucket);
    }
  }, [queryClient]);

  const run = useCallback(
    async (id: string) => {
      const task = tasksRef.current.get(id);
      const runtime = runtimeRef.current.get(id);

      if (!task || !runtime) return;

      patch(id, { status: "uploading", error: undefined });

      const concurrency = optionsRef.current.concurrency ?? DEFAULT_CONCURRENCY;

      try {
        await uploadFileToBucket({
          file: runtime.file,
          connectionId: task.connectionId,
          bucket: task.bucket,
          key: task.key,
          proxyMode: runtime.proxyMode,
          signal: runtime.controller.signal,
          isPaused: () => runtime.paused,
          partConcurrency: concurrency,
          proxyPartMaxBytes: optionsRef.current.proxyPartMaxBytes ?? null,
          transport: optionsRef.current.transport,
          onProgress: (loaded, uploadId) => {
            const current = tasksRef.current.get(id);

            patch(id, { loaded, uploadId: uploadId ?? current?.uploadId });
          },
        });
        patch(id, { status: "completed", loaded: task.size });
        touchedRef.current.set(`${task.connectionId}\n${task.bucket}`, {
          connectionId: task.connectionId,
          bucket: task.bucket,
        });
      } catch (err) {
        if (err instanceof UploadCancelledError || runtime.controller.signal.aborted) {
          patch(id, { status: "cancelled" });

          return;
        }

        const msg = err instanceof Error ? describeUploadError(err) : "Upload failed";

        toast.error(msg);
        patch(id, { status: "error", error: msg });
      }
    },
    [patch],
  );

  const pump = useCallback(() => {
    const limit = Math.max(1, optionsRef.current.concurrency ?? DEFAULT_CONCURRENCY);

    while (activeRef.current < limit && queueRef.current.length > 0) {
      const id = queueRef.current.shift()!;

      if (tasksRef.current.get(id)?.status !== "queued") continue;

      activeRef.current += 1;

      void run(id).finally(() => {
        activeRef.current -= 1;

        if (activeRef.current === 0 && queueRef.current.length === 0) settle();

        pumpRef.current();
      });
    }
  }, [run, settle]);

  useEffect(() => {
    pumpRef.current = pump;
  }, [pump]);

  const enqueue = useCallback((id: string) => {
    if (!queueRef.current.includes(id)) queueRef.current.push(id);
  }, []);

  // Abort any active multipart uploads if user closes tab
  useEffect(() => {
    const onUnload = () => {
      for (const task of tasksRef.current.values()) {
        if ((task.status === "uploading" || task.status === "paused") && task.uploadId) {
          sendAbortMultipartBeacon({
            connectionId: task.connectionId,
            bucket: task.bucket,
            key: task.key,
            uploadId: task.uploadId,
          });
        }
      }
    };

    window.addEventListener("beforeunload", onUnload);

    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  const startUploads = useCallback(
    async (files: UploadSource) => {
      const { connection, bucket, prefix } = optionsRef.current;

      if (!connection || !bucket) {
        toast.error("Select a bucket first");

        return;
      }

      const items = toUploadItems(files);

      if (items.length === 0) return;

      const keys = items.map(({ relPath }) => `${prefix}${relPath}`);
      const existing = await findExistingKeys(queryClient, connection.id, bucket, keys);

      items.forEach(({ file }, index) => {
        const id = createTaskId();
        const key = keys[index]!;
        const conflict = existing.has(key);

        tasksRef.current.set(id, {
          id,
          connectionId: connection.id,
          bucket,
          key,
          filename: key.slice(prefix.length) || file.name,
          size: file.size,
          loaded: 0,
          status: "queued",
          mode: uploadModeFor(
            file.size,
            connection.proxyMode,
            optionsRef.current.proxyPartMaxBytes ?? null,
          ),
          conflict,
        });
        runtimeRef.current.set(id, {
          file,
          proxyMode: connection.proxyMode,
          controller: new AbortController(),
          paused: false,
        });

        if (!conflict) enqueue(id);
      });

      commit();
      pump();
    },
    [queryClient, commit, enqueue, pump],
  );

  const resolveConflict = useCallback(
    (id: string, choice: ConflictChoice, applyToAll = false) => {
      const targets = applyToAll
        ? [...tasksRef.current.values()].filter((t) => t.conflict)
        : [tasksRef.current.get(id)].filter((t): t is UploadTaskState => Boolean(t?.conflict));

      const taken = new Set<string>([...tasksRef.current.values()].map((t) => t.key));

      for (const task of targets) {
        if (choice === "skip") {
          remove(task.id);
          continue;
        }

        let key = task.key;

        if (choice === "keep-both") {
          const cached = readCachedKeys(queryClient, task.connectionId, task.bucket).existing;

          key = keepBothKey(task.key, new Set([...taken, ...cached]));
          taken.add(key);
        }

        const prefixLength = task.key.length - task.filename.length;

        patch(task.id, { key, filename: key.slice(prefixLength), conflict: false });
        enqueue(task.id);
      }

      pump();
    },
    [queryClient, patch, remove, enqueue, pump],
  );

  const isPaused = useCallback((id: string) => runtimeRef.current.get(id)?.paused ?? false, []);

  const togglePause = useCallback(
    (id: string) => {
      const runtime = runtimeRef.current.get(id);
      const task = tasksRef.current.get(id);

      if (!runtime || !task || task.mode !== "multipart") return;

      runtime.paused = !runtime.paused;
      patch(id, { status: runtime.paused ? "paused" : "uploading" });
    },
    [patch],
  );

  /** Cancels an upload in flight; removes queued, failed or finished items from the tray. */
  const cancel = useCallback(
    (id: string) => {
      const task = tasksRef.current.get(id);

      if (!task) return;

      if (task.status === "uploading" || task.status === "paused") {
        runtimeRef.current.get(id)?.controller.abort();

        return;
      }

      remove(id);
    },
    [remove],
  );

  const retry = useCallback(
    (id: string) => {
      const task = tasksRef.current.get(id);
      const runtime = runtimeRef.current.get(id);

      if (!task || !runtime || (task.status !== "error" && task.status !== "cancelled")) return;

      runtime.controller = new AbortController();
      runtime.paused = false;
      patch(id, { status: "queued", loaded: 0, error: undefined, uploadId: undefined });
      enqueue(id);
      pump();
    },
    [patch, enqueue, pump],
  );

  const clearFinished = useCallback(() => {
    for (const task of tasksRef.current.values()) {
      if (task.status === "completed" || task.status === "cancelled" || task.status === "error") {
        tasksRef.current.delete(task.id);
        runtimeRef.current.delete(task.id);
      }
    }

    commit();
  }, [commit]);

  return {
    uploads,
    startUploads,
    resolveConflict,
    isPaused,
    togglePause,
    cancel,
    retry,
    clearFinished,
  };
}
