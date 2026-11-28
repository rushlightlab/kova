import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { ConnectionDto } from "@/lib/api";
import { queryKeys } from "@/lib/queries";
import { sendAbortMultipartBeacon, uploadFileToBucket, type UploadTaskState } from "@/lib/uploader";

export type UploadSource = FileList | File[] | Array<{ file: File; relativePath?: string }>;

// Upload up to 6 files concurrently so large folders don't flood the browser
const FILE_CONCURRENCY = 6;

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
 * Upload queue for the browser: runs uploads with bounded concurrency, tracks
 * progress for the transfer tray, and aborts multipart uploads on tab close.
 */
export function useUploads(target: {
  connection: ConnectionDto | null;
  bucket: string | null;
  prefix: string;
}) {
  const queryClient = useQueryClient();
  const [uploads, setUploads] = useState<UploadTaskState[]>([]);
  const pausedRef = useRef<Set<string>>(new Set());
  const cancelledRef = useRef<Set<string>>(new Set());
  const { connection, bucket, prefix } = target;

  // Abort any active multipart uploads if user closes tab
  useEffect(() => {
    const onUnload = () => {
      for (const task of uploads) {
        if (task.status === "uploading" && task.uploadId) {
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
  }, [uploads]);

  const startUploads = useCallback(
    async (files: UploadSource) => {
      if (!connection || !bucket) {
        toast.error("Select a bucket first");

        return;
      }

      const items = toUploadItems(files);

      if (items.length === 0) return;

      const connId = connection.id;
      const bucketName = bucket;
      const proxyMode = connection.proxyMode;
      const basePrefix = prefix;

      const queued = items.map(({ file, relPath }) => {
        const key = `${basePrefix}${relPath}`;
        const taskId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        return { file, key, taskId };
      });

      setUploads((prev) => [
        ...prev,
        ...queued.map(({ file, key, taskId }) => ({
          id: taskId,
          connectionId: connId,
          bucket: bucketName,
          key,
          filename: key.slice(basePrefix.length) || file.name,
          size: file.size,
          loaded: 0,
          status: "queued" as const,
        })),
      ]);

      let cursor = 0;

      const runWorker = async () => {
        while (cursor < queued.length) {
          const item = queued[cursor++];

          if (!item || cancelledRef.current.has(item.taskId)) continue;
          const { file, key, taskId } = item;

          setUploads((prev) =>
            prev.map((u) => (u.id === taskId ? { ...u, status: "uploading" } : u)),
          );

          try {
            await uploadFileToBucket({
              file,
              connectionId: connId,
              bucket: bucketName,
              key,
              proxyMode,
              isPaused: () => pausedRef.current.has(taskId),
              isCancelled: () => cancelledRef.current.has(taskId),
              onProgress: (loaded, uploadId) => {
                setUploads((prev) =>
                  prev.map((u) =>
                    u.id === taskId ? { ...u, loaded, uploadId: uploadId ?? u.uploadId } : u,
                  ),
                );
              },
            });
            setUploads((prev) =>
              prev.map((u) =>
                u.id === taskId
                  ? {
                      ...u,
                      status: cancelledRef.current.has(taskId) ? "cancelled" : "completed",
                      loaded: u.size,
                    }
                  : u,
              ),
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : "Upload failed";
            toast.error(msg);
            setUploads((prev) =>
              prev.map((u) => (u.id === taskId ? { ...u, status: "error", error: msg } : u)),
            );
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(FILE_CONCURRENCY, queued.length) }, () => runWorker()),
      );

      void queryClient.invalidateQueries({
        queryKey: queryKeys.objects(connId, bucketName, basePrefix),
      });
    },
    [connection, bucket, prefix, queryClient],
  );

  const isPaused = useCallback((id: string) => pausedRef.current.has(id), []);

  const togglePause = useCallback((id: string) => {
    if (pausedRef.current.has(id)) {
      pausedRef.current.delete(id);
    } else {
      pausedRef.current.add(id);
    }

    setUploads((prev) => [...prev]);
  }, []);

  const cancel = useCallback((id: string) => {
    cancelledRef.current.add(id);
  }, []);

  const clearFinished = useCallback(() => {
    setUploads((prev) => prev.filter((u) => u.status === "uploading" || u.status === "queued"));
  }, []);

  return { uploads, startUploads, isPaused, togglePause, cancel, clearFinished };
}
