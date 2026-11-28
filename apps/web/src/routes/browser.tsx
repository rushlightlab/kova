import {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  FileUp,
  Folder,
  FolderPlus,
  FolderUp,
  LayoutGrid,
  Link2,
  List,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { BrowserSidebar } from "@/components/browser/browser-sidebar";
import { VirtualizedBrowserGrid, type BrowserItemRow } from "@/components/browser/browser-grid";
import { FileTypeIcon } from "@/components/browser/file-icon";
import { PinsManagerDialog } from "@/components/browser/pins-manager-dialog";
import { TransferTray } from "@/components/browser/transfer-tray";
import { InlineError } from "@/components/inline-error";
import { KovaShell } from "@/components/kova-shell";
import { ShareLinkDialog } from "@/components/share-link-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ShortcutKbd } from "@/components/ui/kbd";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { HintTooltip } from "@/components/ui/tooltip";
import {
  ApiError,
  authApi,
  bookmarksApi,
  bucketsApi,
  connectionsApi,
  objectsApi,
  sharesApi,
  type BookmarkDto,
  type SearchHitDto,
} from "@/lib/api";
import {
  formatBytes,
  formatShortDate,
  sendAbortMultipartBeacon,
  uploadFileToBucket,
  type UploadTaskState,
} from "@/lib/uploader";
import { cn } from "@/lib/utils";

function parseModifiedMs(value: string | null | undefined): number {
  if (!value) return 0;

  const ms = Date.parse(value);

  return Number.isNaN(ms) ? 0 : ms;
}

type FileCategoryFilter = "all" | "images" | "media" | "docs" | "code";

function extOf(key: string): string {
  const name = key.split("/").pop() ?? "";
  const idx = name.lastIndexOf(".");

  return idx === -1 ? "" : name.slice(idx + 1).toLowerCase();
}

function matchesCategory(key: string, filter: FileCategoryFilter): boolean {
  if (filter === "all") return true;
  const ext = extOf(key);

  if (filter === "images") {
    return ["png", "jpg", "jpeg", "webp", "avif", "gif", "svg", "ico", "bmp"].includes(ext);
  }

  if (filter === "media") {
    return ["mp4", "webm", "mov", "mp3", "wav", "ogg", "flac", "m4a", "aac"].includes(ext);
  }

  if (filter === "docs") {
    return ["pdf", "md", "mdx", "txt", "csv", "tsv", "doc", "docx"].includes(ext);
  }

  if (filter === "code") {
    return [
      "ts",
      "tsx",
      "js",
      "jsx",
      "json",
      "jsonc",
      "html",
      "css",
      "scss",
      "yaml",
      "yml",
      "toml",
      "sql",
      "py",
      "go",
      "rs",
      "sh",
      "xml",
    ].includes(ext);
  }

  return true;
}

const LAST_CONN_STORAGE_KEY = "kova:last-connection";
const LAST_BUCKET_STORAGE_KEY = "kova:last-bucket";

const LazyObjectInspector = lazy(() =>
  import("@/components/browser/object-inspector").then((m) => ({ default: m.ObjectInspector })),
);

const LazyCommandPalette = lazy(() =>
  import("@/components/browser/command-palette").then((m) => ({ default: m.CommandPalette })),
);

function readStorageItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function InspectorLoadingFallback() {
  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-48 w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-lg" />
    </div>
  );
}

export function BrowserPage() {
  const queryClient = useQueryClient();

  const [selectedConnId, setSelectedConnId] = useState<string | null>(() =>
    readStorageItem(LAST_CONN_STORAGE_KEY),
  );

  const [selectedBucket, setSelectedBucket] = useState<string | null>(() =>
    readStorageItem(LAST_BUCKET_STORAGE_KEY),
  );

  const [prefix, setPrefix] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [sortBy, setSortBy] = useState<"name" | "size" | "modified">("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [typeFilter, setTypeFilter] = useState<FileCategoryFilter>("all");
  const [quickFilter, setQuickFilter] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [inspectedKey, setInspectedKey] = useState<string | null>(null);
  const [reindexing, setReindexing] = useState(false);
  const [refreshingBuckets, setRefreshingBuckets] = useState(false);
  const [refreshingObjects, setRefreshingObjects] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [createBucketOpen, setCreateBucketOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [shareDialogPrefix, setShareDialogPrefix] = useState<string | null>(null);
  const [managePinsOpen, setManagePinsOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [draggingOver, setDraggingOver] = useState(false);
  const [uploads, setUploads] = useState<UploadTaskState[]>([]);

  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true,
  );

  const [inspectorWidth, setInspectorWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("kova:inspector-width"));

      return Number.isFinite(saved) && saved >= 300 && saved <= 900 ? saved : 420;
    } catch {
      return 420;
    }
  });

  const [resizingInspector, setResizingInspector] = useState(false);

  const startInspectorResize = useCallback(
    (startX: number) => {
      setResizingInspector(true);
      const startWidth = inspectorWidth;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      let latestWidth = startWidth;

      const updateWidth = (clientX: number) => {
        const maxWidth = Math.max(360, Math.min(880, Math.floor(window.innerWidth * 0.65)));
        latestWidth = Math.max(300, Math.min(maxWidth, startWidth + (startX - clientX)));
        setInspectorWidth(latestWidth);
      };

      const onPointerMove = (ev: PointerEvent) => updateWidth(ev.clientX);
      const onMouseMove = (ev: MouseEvent) => updateWidth(ev.clientX);

      const onEnd = () => {
        setResizingInspector(false);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("mouseup", onEnd);

        try {
          localStorage.setItem("kova:inspector-width", String(Math.round(latestWidth)));
        } catch {
          // ignore storage errors
        }
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("mouseup", onEnd);
    },
    [inspectorWidth],
  );

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener("change", update);

    return () => mq.removeEventListener("change", update);
  }, []);

  const pausedRef = useRef<Set<string>>(new Set());
  const cancelledRef = useRef<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);

  const handleScrollParentRef = useCallback((el: HTMLDivElement | null) => {
    scrollParentRef.current = el;
    setScrollElement(el);
  }, []);

  const meQuery = useQuery({
    queryKey: ["auth", "me"],
    queryFn: authApi.me,
    retry: false,
  });

  const isAuthed = Boolean(meQuery.data?.user && !meQuery.data.user.mustChangePassword);

  const connectionsQuery = useQuery({
    queryKey: ["connections"],
    queryFn: () => connectionsApi.list(),
    enabled: isAuthed,
  });

  const connections = connectionsQuery.data?.connections ?? [];

  const activeConnection =
    connections.find((c) => c.id === selectedConnId) ?? connections[0] ?? null;

  const effectiveConnId =
    activeConnection?.id ?? (!connectionsQuery.isFetched ? selectedConnId : null);

  const bucketsQuery = useQuery({
    queryKey: ["buckets", effectiveConnId],
    queryFn: () => bucketsApi.list(effectiveConnId!),
    enabled: isAuthed && Boolean(effectiveConnId),
    retry: activeConnection ? 1 : false,
  });

  const buckets = bucketsQuery.data?.buckets ?? [];

  const activeBucket =
    buckets.find((b) => b.name === selectedBucket)?.name ?? buckets[0]?.name ?? null;

  const canSpeculateBucket =
    !connectionsQuery.isFetched || !selectedConnId || activeConnection?.id === selectedConnId;

  const effectiveBucket =
    activeBucket ?? (canSpeculateBucket && !bucketsQuery.isFetched ? selectedBucket : null);

  const objectsQuery = useQuery({
    queryKey: ["objects", effectiveConnId, effectiveBucket, prefix],
    queryFn: () =>
      objectsApi.list({
        connectionId: effectiveConnId!,
        bucket: effectiveBucket!,
        prefix,
      }),
    enabled: isAuthed && Boolean(effectiveConnId && effectiveBucket),
    retry: activeConnection && activeBucket ? 1 : false,
  });

  const bookmarksQuery = useQuery({
    queryKey: ["bookmarks"],
    queryFn: bookmarksApi.list,
    enabled: isAuthed,
  });

  const bookmarks = bookmarksQuery.data?.bookmarks ?? [];

  const sharesQuery = useQuery({
    queryKey: ["shares"],
    queryFn: () => sharesApi.list(),
    enabled: isAuthed,
  });

  const [mountedAt] = useState(() => Date.now());

  const activeSharesInBucket = useMemo(() => {
    if (!activeConnection || !activeBucket) return [];

    return (sharesQuery.data?.shares ?? []).filter(
      (s) =>
        s.connectionId === activeConnection.id &&
        s.bucket === activeBucket &&
        (!s.expiresAt || s.expiresAt > mountedAt) &&
        (!s.maxDownloads || s.downloadCount < s.maxDownloads),
    );
  }, [sharesQuery.data, activeConnection, activeBucket, mountedAt]);

  const sharedKeysInBucket = useMemo(
    () => new Set(activeSharesInBucket.map((s) => s.prefix)),
    [activeSharesInBucket],
  );

  const findActiveFolderShare = useCallback(
    (folderPrefix: string) =>
      activeSharesInBucket.find((s) => {
        const isFolder = s.targetKind
          ? s.targetKind === "folder"
          : !s.prefix || s.prefix.endsWith("/");

        return isFolder && s.prefix === folderPrefix;
      }) ?? null,
    [activeSharesInBucket],
  );

  const activeCurrentFolderShare = findActiveFolderShare(prefix);

  const indexStatusQuery = useQuery({
    queryKey: ["index-status", effectiveConnId, effectiveBucket],
    queryFn: () => bucketsApi.indexStatus(effectiveConnId!, effectiveBucket!),
    enabled: isAuthed && Boolean(effectiveConnId && effectiveBucket),
    retry: activeConnection && activeBucket ? 1 : false,
  });

  useEffect(() => {
    if (activeConnection) {
      writeStorageItem(LAST_CONN_STORAGE_KEY, activeConnection.id);
    }
  }, [activeConnection]);

  useEffect(() => {
    if (activeBucket) {
      writeStorageItem(LAST_BUCKET_STORAGE_KEY, activeBucket);
    }
  }, [activeBucket]);

  const handleReindexBucket = async () => {
    if (!activeConnection || !activeBucket) return;
    setReindexing(true);

    try {
      const res = await bucketsApi.reindex(activeConnection.id, activeBucket);
      toast.success(`Indexed ${res.indexedCount} object(s) in ${res.durationMs}ms`);
      await queryClient.invalidateQueries({
        queryKey: ["index-status", activeConnection.id, activeBucket],
      });
      await queryClient.invalidateQueries({
        queryKey: ["objects", activeConnection.id, activeBucket],
      });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Reindex failed");
    } finally {
      setReindexing(false);
    }
  };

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

  // Keyboard shortcuts: Cmd/Ctrl+K opens search palette, '/' focuses filter, Backspace goes up a folder
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((open) => !open);

        return;
      }

      const tag = e.target instanceof HTMLElement ? e.target.tagName : undefined;

      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if (e.key === "/") {
        e.preventDefault();
        filterInputRef.current?.focus();
      } else if (e.key === "Backspace" && prefix) {
        e.preventDefault();
        const trimmed = prefix.replace(/\/$/, "");
        const idx = trimmed.lastIndexOf("/");
        setPrefix(idx === -1 ? "" : trimmed.slice(0, idx + 1));
        setSelectedKeys(new Set());
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [prefix]);

  const deferredQuickFilter = useDeferredValue(quickFilter);

  const rows = useMemo(() => {
    const data = objectsQuery.data;

    if (!data) return [];

    const q = deferredQuickFilter.trim().toLowerCase();
    const folderRows: BrowserItemRow[] = [];

    for (const p of data.prefixes) {
      if (q && !p.toLowerCase().includes(q)) continue;

      const stat = data.prefixStats?.[p];
      const lastModified = stat?.lastModified ?? null;

      folderRows.push({
        kind: "folder",
        key: p,
        name: p.slice(prefix.length).replace(/\/$/, ""),
        size: stat ? stat.size : null,
        itemCount: stat ? stat.count : null,
        lastModified,
        modifiedMs: parseModifiedMs(lastModified),
        modifiedLabel: formatShortDate(lastModified),
      });
    }

    const fileRows: BrowserItemRow[] = [];

    for (const o of data.objects) {
      if (!matchesCategory(o.key, typeFilter)) continue;

      if (q && !o.key.toLowerCase().includes(q)) continue;

      fileRows.push({
        kind: "file",
        key: o.key,
        name: o.key.slice(prefix.length),
        size: o.size,
        itemCount: null,
        lastModified: o.lastModified,
        modifiedMs: parseModifiedMs(o.lastModified),
        modifiedLabel: formatShortDate(o.lastModified),
      });
    }

    const dir = sortDir === "asc" ? 1 : -1;

    folderRows.sort((a, b) => {
      if (sortBy === "size") return ((a.size ?? -1) - (b.size ?? -1)) * dir;

      if (sortBy === "modified") {
        return ((a.modifiedMs ?? 0) - (b.modifiedMs ?? 0)) * dir;
      }

      return a.name.localeCompare(b.name) * dir;
    });
    fileRows.sort((a, b) => {
      if (sortBy === "size") return ((a.size ?? 0) - (b.size ?? 0)) * dir;

      if (sortBy === "modified") {
        return ((a.modifiedMs ?? 0) - (b.modifiedMs ?? 0)) * dir;
      }

      return a.name.localeCompare(b.name) * dir;
    });

    return [...folderRows, ...fileRows];
  }, [objectsQuery.data, prefix, deferredQuickFilter, typeFilter, sortBy, sortDir]);

  const toggleSort = (col: "name" | "size" | "modified") => {
    if (sortBy === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(col);
      setSortDir(col === "name" ? "asc" : "desc");
    }
  };

  const rowVirtualizer = useVirtualizer({
    count: viewMode === "list" ? rows.length : 0,
    getScrollElement: () => scrollElement,
    estimateSize: () => 38,
    overscan: 12,
    enabled: viewMode === "list",
  });

  useEffect(() => {
    scrollParentRef.current?.scrollTo({ top: 0 });
  }, [viewMode, prefix, activeBucket, activeConnection?.id]);

  const startUploads = useCallback(
    async (files: FileList | File[] | Array<{ file: File; relativePath?: string }>) => {
      if (!activeConnection || !activeBucket) {
        toast.error("Select a bucket first");

        return;
      }

      const rawEntries = files instanceof FileList ? Array.from(files) : files;

      const items = rawEntries.map((entry) => {
        if ("file" in entry) {
          return {
            file: entry.file,
            relPath: (entry.relativePath || entry.file.name).replace(/^\/+/, ""),
          };
        }

        const rel = entry.webkitRelativePath || entry.name;

        return { file: entry, relPath: rel.replace(/^\/+/, "") };
      });

      if (items.length === 0) return;

      const connId = activeConnection.id;
      const bucketName = activeBucket;
      const proxyMode = activeConnection.proxyMode;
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

      // Upload up to 6 files concurrently so large folders don't flood the browser
      const CONCURRENCY = 6;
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
        Array.from({ length: Math.min(CONCURRENCY, queued.length) }, () => runWorker()),
      );

      void queryClient.invalidateQueries({
        queryKey: ["objects", connId, bucketName, basePrefix],
      });
    },
    [activeConnection, activeBucket, prefix, queryClient],
  );

  // Clipboard paste upload (e.g. screenshots)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.clipboardData?.files && e.clipboardData.files.length > 0) {
        void startUploads(e.clipboardData.files);
      }
    };

    window.addEventListener("paste", onPaste);

    return () => window.removeEventListener("paste", onPaste);
  }, [startUploads]);

  if (meQuery.isLoading) {
    return (
      <div className="flex h-dvh items-center justify-center bg-sidebar font-mono text-xs text-muted-foreground">
        Loading Kova...
      </div>
    );
  }

  if (meQuery.isError || !meQuery.data?.user) {
    return <Navigate to="/login" replace />;
  }

  const user = meQuery.data.user;

  if (user.mustChangePassword) {
    return <Navigate to="/change-password" replace />;
  }

  const isPinned = Boolean(
    activeConnection &&
    activeBucket &&
    bookmarks.some(
      (b) =>
        b.connectionId === activeConnection.id && b.bucket === activeBucket && b.prefix === prefix,
    ),
  );

  const togglePinCurrent = async () => {
    if (!activeConnection || !activeBucket) return;

    const existing = bookmarks.find(
      (b) =>
        b.connectionId === activeConnection.id && b.bucket === activeBucket && b.prefix === prefix,
    );

    if (existing) {
      await bookmarksApi.remove(existing.id);
      toast.success("Unpinned folder");
    } else {
      const label = prefix.replace(/\/$/, "").split("/").pop() || activeBucket;
      await bookmarksApi.create({
        connectionId: activeConnection.id,
        bucket: activeBucket,
        prefix,
        label,
      });
      toast.success(`Pinned ${label}`);
    }

    await queryClient.invalidateQueries({ queryKey: ["bookmarks"] });
  };

  const handleRenameBookmark = async (id: string, label: string) => {
    try {
      await bookmarksApi.update(id, { label });
      await queryClient.invalidateQueries({ queryKey: ["bookmarks"] });
      toast.success("Renamed pin");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to rename pin");
    }
  };

  const handleCreateFolder = async (e: FormEvent) => {
    e.preventDefault();

    if (!activeConnection || !activeBucket || !newFolderName.trim()) return;

    try {
      await objectsApi.createFolder({
        connectionId: activeConnection.id,
        bucket: activeBucket,
        prefix: `${prefix}${newFolderName.trim().replace(/^\/+|\/+$/g, "")}/`,
      });
      setNewFolderOpen(false);
      setNewFolderName("");
      toast.success("Folder created");
      await queryClient.invalidateQueries({
        queryKey: ["objects", activeConnection.id, activeBucket, prefix],
      });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create folder");
    }
  };

  const handleDownloadFile = async (key: string) => {
    if (!activeConnection || !activeBucket) return;

    try {
      if (activeConnection.proxyMode) {
        const qs = new URLSearchParams({
          connectionId: activeConnection.id,
          bucket: activeBucket,
          key,
          download: "1",
        });

        window.open(`/api/objects/proxy?${qs.toString()}`, "_blank");

        return;
      }

      const { url } = await objectsApi.presignGet({
        connectionId: activeConnection.id,
        bucket: activeBucket,
        key,
        download: true,
      });

      window.open(url, "_blank");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Download failed");
    }
  };

  const handleAfterDelete = async (deletedKeys: string[], deletedPrefixes: string[]) => {
    if (!activeConnection || !activeBucket) return;

    const deletedKeySet = new Set(deletedKeys);
    const deletedPrefixSet = new Set(deletedPrefixes);

    if (
      inspectedKey &&
      (deletedKeySet.has(inspectedKey) || deletedPrefixes.some((p) => inspectedKey.startsWith(p)))
    ) {
      setInspectedKey(null);
    }

    const data = objectsQuery.data;

    const remainingFiles = data ? data.objects.filter((o) => !deletedKeySet.has(o.key)).length : 0;

    const remainingFolders = data
      ? data.prefixes.filter((p) => !deletedPrefixSet.has(p)).length
      : 0;

    if (prefix && data && !data.isTruncated && remainingFiles === 0 && remainingFolders === 0) {
      const trimmed = prefix.replace(/\/$/, "");
      const idx = trimmed.lastIndexOf("/");
      const parentPrefix = idx === -1 ? "" : trimmed.slice(0, idx + 1);

      setPrefix(parentPrefix);
      setSelectedKeys(new Set());
    }

    await queryClient.invalidateQueries({
      queryKey: ["objects", activeConnection.id, activeBucket],
    });
  };

  const handleDeleteSelected = async () => {
    if (!activeConnection || !activeBucket || selectedKeys.size === 0) return;
    const keys: string[] = [];
    const prefixes: string[] = [];

    for (const k of selectedKeys) {
      if (k.endsWith("/")) prefixes.push(k);
      else keys.push(k);
    }

    try {
      const res = await objectsApi.remove({
        connectionId: activeConnection.id,
        bucket: activeBucket,
        keys,
        prefixes,
      });

      toast.success(`Deleted ${res.deleted} item(s)`);
      setSelectedKeys(new Set());
      await handleAfterDelete(keys, prefixes);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Delete failed");
    }
  };

  const handleDownloadZip = async () => {
    if (!activeConnection || !activeBucket) return;
    const fileKeys = [...selectedKeys].filter((k) => !k.endsWith("/"));

    if (fileKeys.length === 0) {
      toast.error("Select at least one file to download as ZIP");

      return;
    }

    try {
      const res = await fetch("/api/objects/zip", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionId: activeConnection.id,
          bucket: activeBucket,
          keys: fileKeys,
          filename: `${activeBucket}-selection.zip`,
        }),
      });

      if (!res.ok) throw new Error("ZIP download failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${activeBucket}-selection.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "ZIP download failed");
    }
  };

  const handleJumpBookmark = (bm: BookmarkDto) => {
    setSelectedConnId(bm.connectionId);
    setSelectedBucket(bm.bucket);
    setPrefix(bm.prefix);
    setSelectedKeys(new Set());
  };

  const handleJumpSearchHit = (hit: SearchHitDto) => {
    setSelectedConnId(hit.connectionId);
    setSelectedBucket(hit.bucket);
    const idx = hit.key.lastIndexOf("/");
    setPrefix(idx === -1 ? "" : hit.key.slice(0, idx + 1));
    setSelectedKeys(new Set([hit.key]));
  };

  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    setDraggingOver(true);
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDraggingOver(false);

    const items = e.dataTransfer.items;

    if (items && items.length > 0 && items[0]?.webkitGetAsEntry instanceof Function) {
      const entries: FileSystemEntry[] = [];

      for (let i = 0; i < items.length; i++) {
        const entry = items[i]?.webkitGetAsEntry();

        if (entry) entries.push(entry);
      }

      if (entries.length > 0) {
        const collected: Array<{ file: File; relativePath: string }> = [];

        const walk = async (entry: FileSystemEntry, parentPath: string) => {
          if (entry.isFile) {
            // SAFETY: entry.isFile guarantees FileSystemFileEntry per File and Directory Entries API.
            const fileEntry = entry as FileSystemFileEntry;

            const file = await new Promise<File>((resolve, reject) =>
              fileEntry.file(resolve, reject),
            );

            collected.push({
              file,
              relativePath: parentPath ? `${parentPath}/${entry.name}` : entry.name,
            });
          } else if (entry.isDirectory) {
            // SAFETY: entry.isDirectory guarantees FileSystemDirectoryEntry per File and Directory Entries API.
            const dirEntry = entry as FileSystemDirectoryEntry;
            const reader = dirEntry.createReader();
            const dirPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;

            while (true) {
              const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
                reader.readEntries(resolve, reject),
              );

              if (batch.length === 0) break;

              for (const child of batch) {
                await walk(child, dirPath);
              }
            }
          }
        };

        for (const entry of entries) {
          await walk(entry, "");
        }

        if (collected.length > 0) {
          void startUploads(collected);

          return;
        }
      }
    }

    if (e.dataTransfer.files.length > 0) {
      void startUploads(e.dataTransfer.files);
    }
  };

  const breadcrumbs = prefix.split("/").filter(Boolean);

  return (
    <KovaShell
      user={user}
      mode="browser"
      sidebarContent={
        <BrowserSidebar
          user={user}
          connections={connections}
          activeConnection={activeConnection}
          onSelectConnection={(id) => {
            setSelectedConnId(id);
            setSelectedBucket(null);
            setPrefix("");
            setSelectedKeys(new Set());
          }}
          buckets={buckets}
          bucketsLoading={bucketsQuery.isFetching || refreshingBuckets}
          activeBucket={activeBucket}
          onSelectBucket={(b) => {
            setSelectedBucket(b);
            setPrefix("");
            setSelectedKeys(new Set());
          }}
          onRefreshBuckets={() => {
            if (!activeConnection || refreshingBuckets) return;
            setRefreshingBuckets(true);

            const minSpin = new Promise((resolve) => setTimeout(resolve, 350));

            void Promise.all([
              queryClient.fetchQuery({
                queryKey: ["buckets", activeConnection.id],
                queryFn: () => bucketsApi.list(activeConnection.id, true),
              }),
              minSpin,
            ])
              .catch(() => {})
              .finally(() => setRefreshingBuckets(false));
          }}
          activePrefix={prefix}
          bookmarks={bookmarks}
          onJumpBookmark={handleJumpBookmark}
          onRenameBookmark={handleRenameBookmark}
          onDeleteBookmark={async (id) => {
            await bookmarksApi.remove(id);
            await queryClient.invalidateQueries({ queryKey: ["bookmarks"] });
          }}
          onOpenManagePins={() => setManagePinsOpen(true)}
          createBucketOpen={createBucketOpen}
          onCreateBucketOpenChange={setCreateBucketOpen}
        />
      }
      headerContent={
        <>
          {/* Breadcrumbs + Pin star */}
          <div className="flex min-w-0 items-center gap-1 font-mono text-xs">
            {activeBucket ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setPrefix("");
                    setSelectedKeys(new Set());
                  }}
                  className="truncate font-medium text-foreground hover:text-primary"
                >
                  {activeBucket}
                </button>
                {breadcrumbs.map((seg, idx) => {
                  const target = `${breadcrumbs.slice(0, idx + 1).join("/")}/`;

                  return (
                    <span key={target} className="flex items-center gap-1">
                      <ChevronRight className="h-3 w-3 text-muted-foreground" />
                      <button
                        type="button"
                        onClick={() => {
                          setPrefix(target);
                          setSelectedKeys(new Set());
                        }}
                        className="truncate text-muted-foreground hover:text-foreground"
                      >
                        {seg}
                      </button>
                    </span>
                  );
                })}
                <HintTooltip content={isPinned ? "Unpin folder" : "Pin folder"}>
                  <button
                    type="button"
                    onClick={() => void togglePinCurrent()}
                    aria-label={isPinned ? "Unpin folder" : "Pin folder"}
                    className="ml-1 rounded p-1 text-muted-foreground transition-transform active:scale-125 hover:text-primary"
                  >
                    <Star
                      strokeWidth={1.5}
                      className={cn("h-3.5 w-3.5", isPinned && "fill-primary text-primary")}
                    />
                  </button>
                </HintTooltip>
              </>
            ) : (
              <span className="text-muted-foreground">Workspace</span>
            )}
          </div>

          {/* Right uniform h-8 controls */}
          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="outline" size="toolbar" type="button" onClick={() => setCmdOpen(true)}>
              <Search strokeWidth={1.5} className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search</span>
              <ShortcutKbd keys={["⌘", "K"]} className="hidden sm:inline-flex" />
            </Button>

            <ToggleGroup
              type="single"
              value={viewMode}
              onValueChange={(v) => {
                if (v === "list" || v === "grid") setViewMode(v);
              }}
              className="h-8 rounded-md border border-input bg-background p-0.5"
            >
              <ToggleGroupItem
                value="list"
                aria-label="List view"
                className="h-7 w-7 p-0 data-[state=on]:bg-foreground data-[state=on]:text-background"
              >
                <List strokeWidth={1.5} className="h-3.5 w-3.5" />
              </ToggleGroupItem>
              <ToggleGroupItem
                value="grid"
                aria-label="Grid view"
                className="h-7 w-7 p-0 data-[state=on]:bg-foreground data-[state=on]:text-background"
              >
                <LayoutGrid strokeWidth={1.5} className="h-3.5 w-3.5" />
              </ToggleGroupItem>
            </ToggleGroup>

            {(() => {
              const firstFile = rows.find((r) => r.kind === "file");
              const canInspect = Boolean(inspectedKey || firstFile);

              const inspectLabel = inspectedKey
                ? "Close inspector"
                : firstFile
                  ? "Open file inspector & preview"
                  : "No files in this folder to preview";

              return (
                <HintTooltip content={inspectLabel} wrapDisabled={!canInspect}>
                  <Button
                    variant={inspectedKey ? "ink" : "outline"}
                    size="icon-sm"
                    type="button"
                    disabled={!canInspect}
                    aria-label={inspectLabel}
                    onClick={() => {
                      if (inspectedKey) {
                        setInspectedKey(null);
                      } else if (firstFile) {
                        setInspectedKey(firstFile.key);
                      }
                    }}
                  >
                    <Eye strokeWidth={1.5} className="h-3.5 w-3.5" />
                  </Button>
                </HintTooltip>
              );
            })()}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="signal" size="sm" type="button" disabled={!activeBucket}>
                  <Upload strokeWidth={1.5} className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Upload</span>
                  <ChevronDown strokeWidth={1.5} className="h-3 w-3 opacity-80" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>
                  <FileUp className="h-3.5 w-3.5" />
                  <span>Upload files</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => folderInputRef.current?.click()}>
                  <FolderUp className="h-3.5 w-3.5" />
                  <span>Upload folder</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void startUploads(e.target.files);
                  e.target.value = "";
                }
              }}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              // SAFETY: webkitdirectory and directory are standard browser folder-picker attributes omitted from React's InputHTMLAttributes.
              {...({
                webkitdirectory: "",
                directory: "",
              } as React.InputHTMLAttributes<HTMLInputElement>)}
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void startUploads(e.target.files);
                  e.target.value = "";
                }
              }}
            />
          </div>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className="relative flex min-h-0 min-w-0 flex-1 flex-col"
          onDragOver={onDragOver}
          onDragLeave={() => setDraggingOver(false)}
          onDrop={onDrop}
        >
          {/* Full-sheet drag-and-drop halo */}
          {draggingOver && activeBucket && (
            <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10 backdrop-blur-[1px]">
              <div className="rounded-lg bg-foreground px-4 py-2 font-mono text-xs text-background">
                Drop files or folders to upload into {activeBucket}/{prefix}
              </div>
            </div>
          )}

          {connectionsQuery.isLoading ||
          (connections.length > 0 && bucketsQuery.isLoading && !activeBucket) ? (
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
          ) : connectionsQuery.isError ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <InlineError
                error={connectionsQuery.error}
                fallback="Could not load storage connections."
                onRetry={() => void connectionsQuery.refetch()}
                className="w-full max-w-lg"
              />
            </div>
          ) : connections.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-6">
              {user.role === "admin" ? (
                <div className="w-full max-w-lg rounded-xl border border-border bg-card p-6">
                  <h2 className="font-display text-lg font-bold tracking-tight">
                    Connect your first bucket
                  </h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Add an S3-compatible storage account to browse, preview, and share objects.
                  </p>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    {(
                      [
                        { label: "Cloudflare R2", provider: "cloudflare-r2" },
                        { label: "AWS S3", provider: "aws-s3" },
                        { label: "MinIO / Garage", provider: "minio" },
                        { label: "Backblaze B2", provider: "backblaze-b2" },
                      ] as const
                    ).map(({ label, provider }) => (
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
          ) : bucketsQuery.isError ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <InlineError
                error={bucketsQuery.error}
                fallback="Could not load buckets for this connection."
                onRetry={() => void bucketsQuery.refetch()}
                className="w-full max-w-lg"
              />
            </div>
          ) : !activeBucket ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center">
                <Folder strokeWidth={1.5} className="mx-auto h-7 w-7 text-primary" />
                <h2 className="mt-3 font-display text-base font-bold tracking-tight">
                  {bucketsQuery.isLoading
                    ? "Checking buckets..."
                    : `No buckets in ${activeConnection?.name ?? "this connection"} yet`}
                </h2>
                {!bucketsQuery.isLoading && (
                  <>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {activeConnection?.capabilities?.scopedKey
                        ? "This API key is bucket-scoped and cannot list buckets automatically. Edit the connection to add your allowed bucket name(s)."
                        : "Create your first bucket to start uploading, previewing, and sharing files."}
                    </p>
                    <div className="mt-4 flex justify-center gap-2">
                      {activeConnection?.capabilities?.scopedKey ||
                      activeConnection?.capabilities?.createBuckets === "no" ? (
                        <Link to="/settings/$tab" params={{ tab: "connections" }}>
                          <Button variant="signal" size="sm" type="button">
                            Edit connection
                          </Button>
                        </Link>
                      ) : (
                        <Button
                          variant="signal"
                          size="sm"
                          type="button"
                          onClick={() => setCreateBucketOpen(true)}
                        >
                          <Plus strokeWidth={1.75} className="h-3.5 w-3.5" />
                          <span>Create your first bucket</span>
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* h-11 File Toolbar */}
              <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3 sm:px-3.5">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <Checkbox
                    aria-label="Select all items"
                    checked={rows.length > 0 && selectedKeys.size === rows.length}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setSelectedKeys(new Set(rows.map((r) => r.key)));
                      } else {
                        setSelectedKeys(new Set());
                      }
                    }}
                  />
                  {selectedKeys.size > 0 ? (
                    <div className="flex items-center gap-1.5">
                      <Badge variant="signal" className="h-7 px-2">
                        {selectedKeys.size} selected
                      </Badge>
                      <Button
                        variant="outline"
                        size="xs"
                        className="h-7 px-2.5"
                        onClick={() => void handleDownloadZip()}
                      >
                        <Download strokeWidth={1.5} className="h-3 w-3" />
                        <span>ZIP</span>
                      </Button>
                      <Button
                        variant="destructive"
                        size="xs"
                        className="h-7 px-2.5"
                        onClick={() => setConfirmDeleteOpen(true)}
                      >
                        <Trash2 strokeWidth={1.5} className="h-3 w-3" />
                        <span>Delete</span>
                      </Button>
                    </div>
                  ) : (
                    <Input
                      ref={filterInputRef}
                      mono
                      value={quickFilter}
                      onChange={(e) => setQuickFilter(e.target.value)}
                      placeholder="Filter prefix (/)"
                      className="h-7 min-w-0 flex-1 text-[11px] sm:w-44 sm:flex-none"
                    />
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {activeBucket && (
                    <HintTooltip
                      content="Index bucket into local SQLite FTS5 for instant ⌘ + K search"
                      wrapDisabled={reindexing}
                    >
                      <button
                        type="button"
                        disabled={reindexing}
                        onClick={() => void handleReindexBucket()}
                        className="hidden h-7 items-center gap-1.5 rounded-md border border-input bg-background px-2 font-mono text-[10px] text-muted-foreground transition-colors hover:border-primary hover:text-foreground xl:flex"
                      >
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            (indexStatusQuery.data?.indexedCount ?? 0) > 0
                              ? "bg-emerald-500"
                              : "bg-muted-foreground/40",
                          )}
                        />
                        <span>
                          {reindexing
                            ? "Indexing..."
                            : (indexStatusQuery.data?.indexedCount ?? 0) > 0
                              ? `${indexStatusQuery.data!.indexedCount} indexed`
                              : "Index search"}
                        </span>
                        <RefreshCw
                          strokeWidth={1.5}
                          className={cn("h-2.5 w-2.5", reindexing && "animate-spin")}
                        />
                      </button>
                    </HintTooltip>
                  )}
                  <div className="hidden h-7 items-center gap-0.5 rounded-md border border-input bg-background p-0.5 md:flex">
                    {(["all", "images", "media", "docs", "code"] as const).map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setTypeFilter(cat)}
                        className={cn(
                          "flex h-full items-center rounded px-2 font-mono text-[10px] capitalize transition-colors",
                          typeFilter === cat
                            ? "bg-foreground text-background"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    className="h-7 px-2.5"
                    disabled={!activeBucket}
                    onClick={() => setNewFolderOpen(true)}
                  >
                    <FolderPlus strokeWidth={1.5} className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Folder</span>
                  </Button>
                  <Button
                    variant={activeCurrentFolderShare ? "signal" : "outline"}
                    size="xs"
                    className="h-7 px-2.5"
                    disabled={!activeBucket}
                    onClick={() => setShareDialogPrefix(prefix)}
                  >
                    <Link2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">
                      {activeCurrentFolderShare ? "Shared" : "Share"}
                    </span>
                  </Button>
                  <HintTooltip
                    content={
                      refreshingObjects || objectsQuery.isFetching ? "Refreshing..." : "Refresh"
                    }
                    wrapDisabled={
                      !activeConnection ||
                      !activeBucket ||
                      refreshingObjects ||
                      objectsQuery.isFetching
                    }
                  >
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="h-7 w-7"
                      aria-label="Refresh"
                      disabled={
                        !activeConnection ||
                        !activeBucket ||
                        refreshingObjects ||
                        objectsQuery.isFetching
                      }
                      onClick={() => {
                        if (!activeConnection || !activeBucket || refreshingObjects) return;
                        setRefreshingObjects(true);

                        const minSpin = new Promise((resolve) => setTimeout(resolve, 350));

                        void Promise.all([
                          queryClient.fetchQuery({
                            queryKey: ["objects", activeConnection.id, activeBucket, prefix],
                            queryFn: () =>
                              objectsApi.list({
                                connectionId: activeConnection.id,
                                bucket: activeBucket,
                                prefix,
                                refresh: true,
                              }),
                          }),
                          minSpin,
                        ])
                          .catch(() => {})
                          .finally(() => setRefreshingObjects(false));
                      }}
                    >
                      <RefreshCw
                        strokeWidth={1.5}
                        className={cn(
                          "h-3.5 w-3.5",
                          (refreshingObjects || objectsQuery.isFetching) && "animate-spin",
                        )}
                      />
                    </Button>
                  </HintTooltip>
                </div>
              </div>

              {/* List View Column Headers / Grid View Sort Bar */}
              {!objectsQuery.isError &&
                rows.length > 0 &&
                (viewMode === "list" ? (
                  <div className="flex shrink-0 items-center gap-3 border-b border-border bg-muted/35 px-3.5 py-1.5 font-mono text-[10px] font-medium tracking-wider text-muted-foreground uppercase select-none">
                    <div className="w-4 shrink-0" />
                    <button
                      type="button"
                      onClick={() => toggleSort("name")}
                      className="flex min-w-0 flex-1 items-center gap-1 text-left transition-colors hover:text-foreground"
                    >
                      <span>Name</span>
                      {sortBy === "name" &&
                        (sortDir === "asc" ? (
                          <ArrowUp className="h-3 w-3 text-foreground" />
                        ) : (
                          <ArrowDown className="h-3 w-3 text-foreground" />
                        ))}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleSort("size")}
                      className="flex w-20 items-center justify-end gap-1 text-right transition-colors hover:text-foreground"
                    >
                      {sortBy === "size" &&
                        (sortDir === "asc" ? (
                          <ArrowUp className="h-3 w-3 text-foreground" />
                        ) : (
                          <ArrowDown className="h-3 w-3 text-foreground" />
                        ))}
                      <span>Size</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleSort("modified")}
                      className="hidden w-32 items-center justify-end gap-1 text-right transition-colors hover:text-foreground sm:flex"
                    >
                      {sortBy === "modified" &&
                        (sortDir === "asc" ? (
                          <ArrowUp className="h-3 w-3 text-foreground" />
                        ) : (
                          <ArrowDown className="h-3 w-3 text-foreground" />
                        ))}
                      <span>Modified</span>
                    </button>
                    <div className="w-8 shrink-0" />
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-muted/35 px-3.5 py-1.5 font-mono text-[10px] font-medium tracking-wider text-muted-foreground uppercase select-none">
                    <div className="flex items-center gap-3">
                      <span className="text-muted-foreground/70">Sort</span>
                      <button
                        type="button"
                        onClick={() => toggleSort("name")}
                        className={cn(
                          "flex items-center gap-1 transition-colors hover:text-foreground",
                          sortBy === "name" && "text-foreground",
                        )}
                      >
                        <span>Name</span>
                        {sortBy === "name" &&
                          (sortDir === "asc" ? (
                            <ArrowUp className="h-3 w-3 text-foreground" />
                          ) : (
                            <ArrowDown className="h-3 w-3 text-foreground" />
                          ))}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleSort("size")}
                        className={cn(
                          "flex items-center gap-1 transition-colors hover:text-foreground",
                          sortBy === "size" && "text-foreground",
                        )}
                      >
                        <span>Size</span>
                        {sortBy === "size" &&
                          (sortDir === "asc" ? (
                            <ArrowUp className="h-3 w-3 text-foreground" />
                          ) : (
                            <ArrowDown className="h-3 w-3 text-foreground" />
                          ))}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleSort("modified")}
                        className={cn(
                          "flex items-center gap-1 transition-colors hover:text-foreground",
                          sortBy === "modified" && "text-foreground",
                        )}
                      >
                        <span>Modified</span>
                        {sortBy === "modified" &&
                          (sortDir === "asc" ? (
                            <ArrowUp className="h-3 w-3 text-foreground" />
                          ) : (
                            <ArrowDown className="h-3 w-3 text-foreground" />
                          ))}
                      </button>
                    </div>
                    <span>
                      {rows.length} {rows.length === 1 ? "item" : "items"}
                    </span>
                  </div>
                ))}

              {/* Virtualized List or Grid Pane */}
              <div ref={handleScrollParentRef} className="min-h-0 flex-1 overflow-auto">
                {objectsQuery.isError ? (
                  <div className="flex h-full items-center justify-center p-6">
                    <InlineError
                      error={objectsQuery.error}
                      fallback="Could not load objects in this bucket."
                      onRetry={() => void objectsQuery.refetch()}
                      className="w-full max-w-lg"
                    />
                  </div>
                ) : objectsQuery.isLoading && rows.length === 0 ? (
                  viewMode === "list" ? (
                    <div className="divide-y divide-border/60">
                      {Array.from({ length: 8 }).map((_, i) => (
                        <div key={i} className="flex h-[38px] items-center gap-3 px-3.5">
                          <Skeleton className="h-4 w-4 rounded" />
                          <Skeleton className="h-4 w-4 rounded" />
                          <Skeleton
                            className="h-3.5"
                            style={{ width: `${140 + ((i * 37) % 160)}px` }}
                          />
                          <Skeleton className="ml-auto h-3 w-14" />
                          <Skeleton className="hidden h-3 w-20 sm:block" />
                          <div className="w-8 shrink-0" />
                        </div>
                      ))}
                    </div>
                  ) : (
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
                  )
                ) : rows.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center p-8 text-center">
                    <Upload strokeWidth={1.5} className="h-7 w-7 text-muted-foreground/60" />
                    <div className="mt-2 font-mono text-xs text-muted-foreground">
                      Drop files or folders here, or click Upload
                    </div>
                  </div>
                ) : viewMode === "list" ? (
                  <div
                    style={{
                      height: `${rowVirtualizer.getTotalSize()}px`,
                      position: "relative",
                      width: "100%",
                    }}
                  >
                    {rowVirtualizer.getVirtualItems().map((vRow) => {
                      const item = rows[vRow.index]!;
                      const checked = selectedKeys.has(item.key);
                      const isInspected = item.kind === "file" && inspectedKey === item.key;

                      return (
                        <div
                          key={item.key}
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: "100%",
                            height: `${vRow.size}px`,
                            transform: `translateY(${vRow.start}px)`,
                          }}
                          className={cn(
                            "flex items-center gap-3 border-b border-border/60 px-3.5 text-xs hover:bg-muted/60",
                            checked && "bg-primary/5",
                            !checked && isInspected && "bg-muted/50",
                          )}
                        >
                          <Checkbox
                            aria-label={`Select ${item.name}`}
                            checked={checked}
                            onCheckedChange={(v) => {
                              const next = new Set(selectedKeys);

                              if (v) next.add(item.key);
                              else next.delete(item.key);
                              setSelectedKeys(next);
                            }}
                          />
                          {item.kind === "folder" ? (
                            <button
                              type="button"
                              onClick={() => {
                                setPrefix(item.key);
                                setSelectedKeys(new Set());
                              }}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left font-mono text-xs font-medium text-foreground hover:text-primary"
                            >
                              <Folder strokeWidth={1.5} className="h-4 w-4 shrink-0 text-primary" />
                              <span className="truncate">{item.name}/</span>
                              {item.itemCount !== null && (
                                <span className="shrink-0 font-mono text-[10px] font-normal text-muted-foreground">
                                  {item.itemCount} {item.itemCount === 1 ? "item" : "items"}
                                </span>
                              )}
                              {sharedKeysInBucket.has(item.key) && (
                                <Badge variant="signal" className="shrink-0">
                                  <Link2 className="h-2.5 w-2.5" />
                                  Shared
                                </Badge>
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setInspectedKey(item.key)}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left font-mono text-xs hover:text-primary"
                            >
                              <FileTypeIcon filename={item.name} size="sm" />
                              <span className="truncate">{item.name}</span>
                              {sharedKeysInBucket.has(item.key) && (
                                <Badge variant="signal" className="shrink-0">
                                  <Link2 className="h-2.5 w-2.5" />
                                  Shared
                                </Badge>
                              )}
                            </button>
                          )}
                          <div className="w-20 text-right font-mono text-[11px] text-muted-foreground">
                            {item.size !== null ? formatBytes(item.size) : "—"}
                          </div>
                          <div className="hidden w-32 text-right font-mono text-[10.5px] text-muted-foreground sm:block">
                            {item.modifiedLabel ?? formatShortDate(item.lastModified)}
                          </div>
                          <div className="w-8 text-right">
                            {item.kind === "file" ? (
                              <HintTooltip content="Download">
                                <button
                                  type="button"
                                  onClick={() => void handleDownloadFile(item.key)}
                                  aria-label="Download"
                                  className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                                >
                                  <Download strokeWidth={1.5} className="h-3.5 w-3.5" />
                                </button>
                              </HintTooltip>
                            ) : (
                              <HintTooltip
                                content={
                                  sharedKeysInBucket.has(item.key)
                                    ? "Manage share & passcode"
                                    : "Share folder"
                                }
                              >
                                <button
                                  type="button"
                                  onClick={() => setShareDialogPrefix(item.key)}
                                  aria-label={
                                    sharedKeysInBucket.has(item.key)
                                      ? "Manage share"
                                      : "Share folder"
                                  }
                                  className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                                >
                                  <Link2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                                </button>
                              </HintTooltip>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <VirtualizedBrowserGrid
                    rows={rows}
                    scrollElement={scrollElement}
                    selectedKeys={selectedKeys}
                    sharedKeys={sharedKeysInBucket}
                    inspectedKey={inspectedKey}
                    onToggleSelect={(key, checked) => {
                      const next = new Set(selectedKeys);

                      if (checked) next.add(key);
                      else next.delete(key);
                      setSelectedKeys(next);
                    }}
                    onOpenItem={(item) => {
                      if (item.kind === "folder") {
                        setPrefix(item.key);
                        setSelectedKeys(new Set());
                      } else {
                        setInspectedKey(item.key);
                      }
                    }}
                    onDownloadFile={(key) => {
                      void handleDownloadFile(key);
                    }}
                    onShareFolder={(key) => setShareDialogPrefix(key)}
                  />
                )}
              </div>

              {/* Compact Floating Bottom-Right Transfer Card */}
              <TransferTray
                uploads={uploads}
                isPaused={(id) => pausedRef.current.has(id)}
                onTogglePause={(id) => {
                  if (pausedRef.current.has(id)) {
                    pausedRef.current.delete(id);
                  } else {
                    pausedRef.current.add(id);
                  }

                  setUploads((prev) => [...prev]);
                }}
                onCancel={(id) => {
                  cancelledRef.current.add(id);
                }}
                onClearFinished={() =>
                  setUploads((prev) =>
                    prev.filter((u) => u.status === "uploading" || u.status === "queued"),
                  )
                }
              />
            </>
          )}
        </div>

        {/* Desktop Side-by-Side Resizable Inspector (no backdrop!) + Mobile Sheet */}
        {inspectedKey && activeConnection && activeBucket && isDesktop && (
          <>
            <HintTooltip content="Drag to resize · Double-click to reset" side="left">
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize inspector panel"
                onPointerDown={(e) => {
                  e.preventDefault();
                  startInspectorResize(e.clientX);
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  startInspectorResize(e.clientX);
                }}
                onDoubleClick={() => {
                  setInspectorWidth(420);

                  try {
                    localStorage.setItem("kova:inspector-width", "420");
                  } catch {
                    // ignore
                  }
                }}
                className={cn(
                  "group relative z-20 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-l border-border bg-transparent transition-colors hover:bg-primary/25",
                  resizingInspector && "bg-primary/30",
                )}
              >
                <div
                  className={cn(
                    "h-8 w-0.5 rounded-full bg-border transition-colors group-hover:bg-primary",
                    resizingInspector && "bg-primary",
                  )}
                />
              </div>
            </HintTooltip>
            <aside
              style={{ width: `${inspectorWidth}px` }}
              className={cn(
                "relative h-full shrink-0 overflow-hidden bg-background",
                resizingInspector && "pointer-events-none select-none",
              )}
            >
              <Suspense fallback={<InspectorLoadingFallback />}>
                <LazyObjectInspector
                  connection={activeConnection}
                  bucket={activeBucket}
                  objectKey={inspectedKey}
                  onClose={() => setInspectedKey(null)}
                  onDownload={(k) => void handleDownloadFile(k)}
                  onDeleted={() => {
                    const deletedKey = inspectedKey;
                    setInspectedKey(null);
                    void handleAfterDelete([deletedKey], []);
                  }}
                  onRenamed={(newKey) => {
                    setInspectedKey(newKey);
                    void queryClient.invalidateQueries({
                      queryKey: ["objects", activeConnection.id, activeBucket, prefix],
                    });
                  }}
                />
              </Suspense>
            </aside>
          </>
        )}
      </div>

      {inspectedKey && activeConnection && activeBucket && !isDesktop && (
        <Sheet
          open={Boolean(inspectedKey)}
          onOpenChange={(o) => {
            if (!o) setInspectedKey(null);
          }}
        >
          <SheetContent side="right" showCloseButton={false} className="w-full p-0 sm:max-w-md">
            <SheetHeader className="sr-only">
              <SheetTitle>Object inspector</SheetTitle>
              <SheetDescription>Preview and edit metadata for {inspectedKey}</SheetDescription>
            </SheetHeader>
            <Suspense fallback={<InspectorLoadingFallback />}>
              <LazyObjectInspector
                connection={activeConnection}
                bucket={activeBucket}
                objectKey={inspectedKey}
                onClose={() => setInspectedKey(null)}
                onDownload={(k) => void handleDownloadFile(k)}
                onDeleted={() => {
                  const deletedKey = inspectedKey;
                  setInspectedKey(null);
                  void handleAfterDelete([deletedKey], []);
                }}
                onRenamed={(newKey) => {
                  setInspectedKey(newKey);
                  void queryClient.invalidateQueries({
                    queryKey: ["objects", activeConnection.id, activeBucket, prefix],
                  });
                }}
              />
            </Suspense>
          </SheetContent>
        </Sheet>
      )}

      {/* New Folder Dialog */}
      <Dialog open={newFolderOpen} onOpenChange={setNewFolderOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="font-display text-base font-bold">New folder</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateFolder}>
            <div className="p-5">
              <Input
                mono
                required
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="folder-name"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setNewFolderOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="signal" size="sm">
                Create folder
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {(() => {
        const selectedList = [...selectedKeys];
        const folderCount = selectedList.filter((k) => k.endsWith("/")).length;
        const fileCount = selectedList.length - folderCount;
        const parts: string[] = [];

        if (fileCount > 0) parts.push(`${fileCount} file${fileCount === 1 ? "" : "s"}`);

        if (folderCount > 0) parts.push(`${folderCount} folder${folderCount === 1 ? "" : "s"}`);

        return (
          <ConfirmDialog
            open={confirmDeleteOpen}
            onOpenChange={setConfirmDeleteOpen}
            title={`Delete ${parts.join(" and ") || "selected items"}?`}
            description={
              <>
                Permanently delete {parts.join(" and ")} from{" "}
                <span className="font-mono text-foreground">{activeBucket}</span>
                {folderCount > 0
                  ? ", including all nested objects inside the selected folders"
                  : ""}
                ? This cannot be undone.
              </>
            }
            confirmLabel={`Delete ${selectedList.length === 1 ? "item" : `${selectedList.length} items`}`}
            onConfirm={handleDeleteSelected}
          />
        );
      })()}

      {cmdOpen && (
        <Suspense fallback={null}>
          <LazyCommandPalette
            open={cmdOpen}
            onOpenChange={setCmdOpen}
            user={user}
            connections={connections}
            bookmarks={bookmarks}
            onSelectConnection={(id) => {
              setSelectedConnId(id);
              setSelectedBucket(null);
              setPrefix("");
            }}
            onJumpBookmark={handleJumpBookmark}
            onJumpSearchHit={handleJumpSearchHit}
            onTriggerUpload={() => fileInputRef.current?.click()}
            onManagePins={() => setManagePinsOpen(true)}
          />
        </Suspense>
      )}

      <PinsManagerDialog
        open={managePinsOpen}
        onOpenChange={setManagePinsOpen}
        bookmarks={bookmarks}
        connections={connections}
        activeConnectionId={activeConnection?.id ?? null}
        activeBucket={activeBucket}
        activePrefix={prefix}
        onJumpBookmark={handleJumpBookmark}
        onRenameBookmark={handleRenameBookmark}
        onDeleteBookmark={async (id) => {
          await bookmarksApi.remove(id);
          await queryClient.invalidateQueries({ queryKey: ["bookmarks"] });
          toast.success("Unpinned folder");
        }}
      />

      {activeConnection && activeBucket && (
        <ShareLinkDialog
          open={shareDialogPrefix !== null}
          onOpenChange={(open) => {
            if (!open) setShareDialogPrefix(null);
          }}
          target={
            shareDialogPrefix !== null
              ? {
                  connectionId: activeConnection.id,
                  connectionName: activeConnection.name,
                  bucket: activeBucket,
                  prefix: shareDialogPrefix,
                  targetKind: "folder",
                }
              : null
          }
          existingShare={
            shareDialogPrefix !== null ? findActiveFolderShare(shareDialogPrefix) : null
          }
          onChanged={async () => {
            await queryClient.invalidateQueries({ queryKey: ["shares"] });
          }}
        />
      )}
    </KovaShell>
  );
}
