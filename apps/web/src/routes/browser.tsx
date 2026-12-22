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
} from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { DeleteSelectionDialog, NewFolderDialog } from "@/components/browser/browser-dialogs";
import { VirtualizedBrowserGrid, type BrowserItemRow } from "@/components/browser/browser-grid";
import { GRID_THUMB_CARD_HEIGHT, GridThumbnail } from "@/components/browser/grid-thumbnail";
import {
  BrowserBreadcrumbs,
  BrowserHeaderActions,
  type BrowserViewMode,
} from "@/components/browser/browser-header";
import {
  BrowserGridSortBar,
  BrowserListHeader,
  BrowserListView,
  type SortState,
} from "@/components/browser/browser-list";
import { BrowserSidebar } from "@/components/browser/browser-sidebar";
import {
  BrowserGridSkeleton,
  BrowserListSkeleton,
  BrowserPaneSkeleton,
  EmptyFolderState,
  InspectorLoadingFallback,
  NoBucketState,
  NoConnectionsState,
} from "@/components/browser/browser-states";
import { BrowserToolbar } from "@/components/browser/browser-toolbar";
import { BulkRenameDialog } from "@/components/browser/bulk-rename-dialog";
import { CopyToDialog, type CopySource } from "@/components/browser/copy-to-dialog";
import { DownloadTray } from "@/components/browser/download-tray";
import {
  compactFolderSummary,
  FolderSummaryBar,
  FolderSummaryText,
  MobileFilterChips,
  LoadMoreFooter,
  TypeFilterGroup,
} from "@/components/browser/folder-summary";
import { InspectorPanel } from "@/components/browser/inspector-panel";
import { JobsTray } from "@/components/browser/jobs-tray";
import { PinsManagerDialog } from "@/components/browser/pins-manager-dialog";
import { RenameFolderDialog } from "@/components/browser/rename-folder-dialog";
import { RenameObjectDialog } from "@/components/browser/rename-object-dialog";
import { TransferTray, TrayStack } from "@/components/browser/transfer-tray";
import { InlineError } from "@/components/inline-error";
import { KovaShell } from "@/components/kova-shell";
import { isSignedOutError, SessionErrorScreen } from "@/components/session-error";
import { ShareLinkDialog } from "@/components/share-link-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useBrowserPermissions } from "@/hooks/use-browser-permissions";
import { useBrowserLocation } from "@/hooks/use-browser-location";
import { useBrowserSelection } from "@/hooks/use-browser-selection";
import { useBrowserShortcuts } from "@/hooks/use-browser-shortcuts";
import { useFolderDownloads } from "@/hooks/use-folder-downloads";
import { useInspectorResize } from "@/hooks/use-inspector-resize";
import { useIsDesktop, useIsMobile } from "@/hooks/use-mobile";
import { useObjectJobs } from "@/hooks/use-object-jobs";
import { usePrefixPreview } from "@/hooks/use-prefix-preview";
import { useUploads } from "@/hooks/use-uploads";
import {
  ApiError,
  bookmarksApi,
  bucketsApi,
  objectJobsApi,
  objectsApi,
  type BookmarkDto,
  type JobDto,
  type PrefixPreviewDto,
  type SearchHitDto,
} from "@/lib/api";
import { parseObjectJobParams } from "@kova/shared/object-jobs";
import {
  buildBrowserRows,
  countByCategory,
  parentPrefixOf,
  summarizeFolder,
  type FileCategoryFilter,
  type SortColumn,
  type SortDirection,
} from "@/lib/browser-rows";
import { buildAwsS3SyncCommand, buildRcloneCopyCommand } from "@/lib/cli-commands";
import { collectDroppedFiles } from "@/lib/drop-files";
import { pickLocalDirectory, supportsDirectoryDownload } from "@/lib/folder-download";
import { downloadZip } from "@/lib/zip-download";
import { isFileDrag, moveDestination } from "@/lib/move-drag";
import { describePreviewCount } from "@/lib/object-jobs";
import { createPasteNamer, shouldIgnoreGlobalKeys } from "@/lib/keyboard";
import {
  bookmarksQueryOptions,
  bucketsQueryOptions,
  connectionsQueryOptions,
  findCachedPrefixStat,
  indexStatusQueryOptions,
  meQueryOptions,
  objectsInfiniteQueryOptions,
  permissionsQueryOptions,
  queryKeys,
  sharesQueryOptions,
} from "@/lib/queries";
import { recordRecentFile } from "@/lib/recent-files";
import { readStorageItem, writeStorageItem } from "@/lib/storage";
import { normalizeUploadConcurrency } from "@/lib/uploader";

const LAST_CONN_STORAGE_KEY = "kova:last-connection";
const LAST_BUCKET_STORAGE_KEY = "kova:last-bucket";

const LazyObjectInspector = lazy(() =>
  import("@/components/browser/object-inspector").then((m) => ({ default: m.ObjectInspector })),
);

const LazyCommandPalette = lazy(() =>
  import("@/components/browser/command-palette").then((m) => ({ default: m.CommandPalette })),
);

interface SelectionDownloadTarget {
  keys: string[];
  prefixes: string[];
  basePrefix: string;
}

interface PendingMove {
  target: string;
  /** Files, moved one by one with the synchronous rename API. */
  keys: string[];
  /** Folders, moved by one background job. */
  folders: string[];
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function describeMove(move: PendingMove): string {
  const parts: string[] = [];

  if (move.keys.length > 0) parts.push(plural(move.keys.length, "file"));

  if (move.folders.length > 0) parts.push(plural(move.folders.length, "folder"));

  return parts.join(" and ");
}

/** Object count for the folders in a drag-to-move confirmation. */
function MoveFolderCount({
  connectionId,
  bucket,
  folders,
}: {
  connectionId: string | null;
  bucket: string | null;
  folders: string[];
}) {
  const preview = usePrefixPreview(connectionId, bucket, folders, folders.length > 0);

  if (folders.length === 0) return null;

  const counted = preview.data ? describePreviewCount(preview.data) : null;

  return (
    <span className="mt-2 block text-xs" aria-live="polite">
      {counted
        ? `The ${folders.length === 1 ? "folder holds" : "folders hold"} ${counted.detail}, moved in the background.`
        : preview.isError
          ? "Everything inside the folders moves in the background."
          : "Counting objects in the folders…"}
    </span>
  );
}

function minSpin(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 350));
}

export function BrowserPage() {
  const queryClient = useQueryClient();

  const { location, go } = useBrowserLocation();
  const [storedConnId] = useState(() => readStorageItem(LAST_CONN_STORAGE_KEY));
  const [storedBucket] = useState(() => readStorageItem(LAST_BUCKET_STORAGE_KEY));
  const selectedConnId = location.connectionId ?? storedConnId;
  const selectedBucket = location.bucket ?? (location.connectionId ? null : storedBucket);
  const { prefix } = location;
  const inspectedKey = location.file;
  const [viewMode, setViewMode] = useState<BrowserViewMode>("list");
  const [sortBy, setSortBy] = useState<SortColumn>("name");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [typeFilter, setTypeFilter] = useState<FileCategoryFilter>("all");
  const [quickFilter, setQuickFilter] = useState("");
  const [reindexing, setReindexing] = useState(false);
  const [refreshingBuckets, setRefreshingBuckets] = useState(false);
  const [refreshingObjects, setRefreshingObjects] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [createBucketOpen, setCreateBucketOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [shareDialogPrefix, setShareDialogPrefix] = useState<string | null>(null);
  const [managePinsOpen, setManagePinsOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [draggingOver, setDraggingOver] = useState(false);
  const [inspectorDirty, setInspectorDirty] = useState(false);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [gridColumns, setGridColumns] = useState(1);
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null);
  const [pendingInspect, setPendingInspect] = useState<{ next: string | null } | null>(null);
  const [renameKey, setRenameKey] = useState<string | null>(null);
  const [bulkRenameKeys, setBulkRenameKeys] = useState<string[] | null>(null);
  const [copySource, setCopySource] = useState<CopySource | null>(null);
  const [creatingZip, setCreatingZip] = useState(false);
  const zipAbortRef = useRef<AbortController | null>(null);
  const zipToastTimerRef = useRef<number | null>(null);
  const zipToastIdRef = useRef<string | number | null>(null);
  const folderDownloads = useFolderDownloads();
  const supportsFolderSync = useMemo(() => supportsDirectoryDownload(), []);
  // A file opened any way (row click, ⌘K palette, `?f=` link) becomes the focused row,
  // so it is highlighted like a clicked row and scrolled into view once its row loads.
  const [focusFollowsFile, setFocusFollowsFile] = useState<string | null>(null);

  if (inspectedKey !== focusFollowsFile) {
    setFocusFollowsFile(inspectedKey);

    if (inspectedKey) setFocusedKey(inspectedKey);
  }

  const isDesktop = useIsDesktop();
  const isMobile = useIsMobile();
  const inspectorResize = useInspectorResize();
  const selection = useBrowserSelection(`${selectedConnId}\n${selectedBucket}\n${prefix}`);
  const { selectedKeys } = selection;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);

  const handleScrollParentRef = useCallback((el: HTMLDivElement | null) => {
    scrollParentRef.current = el;
    setScrollElement(el);
  }, []);

  const meQuery = useQuery(meQueryOptions());
  const isAuthed = Boolean(meQuery.data?.user && !meQuery.data.user.mustChangePassword);
  const connectionsQuery = useQuery({ ...connectionsQueryOptions(), enabled: isAuthed });
  const connections = connectionsQuery.data?.connections ?? [];

  const activeConnection =
    connections.find((c) => c.id === selectedConnId) ?? connections[0] ?? null;

  const effectiveConnId =
    activeConnection?.id ?? (!connectionsQuery.isFetched ? selectedConnId : null);

  const bucketsQuery = useQuery({
    ...bucketsQueryOptions(effectiveConnId),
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

  const objectsQuery = useInfiniteQuery({
    ...objectsInfiniteQueryOptions(effectiveConnId, effectiveBucket, prefix),
    enabled: isAuthed && Boolean(effectiveConnId && effectiveBucket),
    retry: activeConnection && activeBucket ? 1 : false,
  });

  const objectPages = useMemo(() => objectsQuery.data?.pages ?? [], [objectsQuery.data]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = objectsQuery;

  const loadNextPage = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const bookmarksQuery = useQuery({ ...bookmarksQueryOptions(), enabled: isAuthed });
  const bookmarks = bookmarksQuery.data?.bookmarks ?? [];
  const sharesQuery = useQuery({ ...sharesQueryOptions(), enabled: isAuthed });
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
    ...indexStatusQueryOptions(effectiveConnId, effectiveBucket),
    enabled: isAuthed && Boolean(effectiveConnId && effectiveBucket),
    retry: activeConnection && activeBucket ? 1 : false,
  });

  const rootPermissionsQuery = useQuery({
    ...permissionsQueryOptions(activeConnection?.id ?? null, activeBucket, ""),
    enabled: Boolean(
      isAuthed &&
      meQuery.data?.user.role !== "admin" &&
      activeConnection &&
      activeBucket &&
      prefix !== "",
    ),
  });

  useEffect(() => {
    return () => {
      zipAbortRef.current?.abort();

      if (zipToastTimerRef.current !== null) {
        window.clearTimeout(zipToastTimerRef.current);
        zipToastTimerRef.current = null;
      }

      if (zipToastIdRef.current !== null) {
        toast.dismiss(zipToastIdRef.current);
        zipToastIdRef.current = null;
      }
    };
  }, [activeConnection?.id, activeBucket]);

  useEffect(() => {
    if (activeConnection) writeStorageItem(LAST_CONN_STORAGE_KEY, activeConnection.id);
  }, [activeConnection]);

  useEffect(() => {
    if (activeBucket) writeStorageItem(LAST_BUCKET_STORAGE_KEY, activeBucket);
  }, [activeBucket]);

  // Remember opened files for the palette's Recent group (per user, this browser only).
  const meUserId = meQuery.data?.user.id ?? null;

  useEffect(() => {
    if (meUserId && activeConnection && activeBucket && inspectedKey) {
      recordRecentFile(meUserId, {
        connectionId: activeConnection.id,
        bucket: activeBucket,
        key: inspectedKey,
      });
    }
  }, [meUserId, activeConnection, activeBucket, inspectedKey]);

  // Uploads, deletes, moves and renames change what the search index holds.
  const refreshIndexStatus = (connectionId: string, bucket: string) => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.indexStatus(connectionId, bucket) });
  };

  const uploadsState = useUploads({
    connection: activeConnection,
    bucket: activeBucket,
    prefix,
    concurrency: normalizeUploadConcurrency(meQuery.data?.uploads?.maxConcurrency),
    onSettled: (connectionId, bucket) => refreshIndexStatus(connectionId, bucket),
    proxyPartMaxBytes: meQuery.data?.uploads?.proxyPartMaxBytes ?? null,
  });

  const { startUploads } = uploadsState;

  // Folder deletes/moves, bulk renames and copies run as jobs; refresh listings when one ends.
  const handleObjectJobFinished = (job: JobDto) => {
    const params = parseObjectJobParams(job.params);

    const gone = [
      ...(job.type === "prefix-delete" ? params.prefixes : []),
      ...params.moves.map((m) => m.from),
    ];

    const jobBucket = params.bucket || params.sourceBucket;

    if (jobBucket === location.bucket) {
      if (inspectedKey && gone.some((root) => inspectedKey.startsWith(root))) {
        go({ file: null }, { replace: true });
      }

      const enclosing = gone.find((root) => prefix.startsWith(root));

      if (enclosing) go({ prefix: parentPrefixOf(enclosing), file: null });
    }

    void queryClient.invalidateQueries({ queryKey: ["objects"] });
    void queryClient.invalidateQueries({ queryKey: ["index-status"] });
    void queryClient.invalidateQueries({ queryKey: ["object-jobs", "preview"] });
  };

  const objectJobs = useObjectJobs({
    userId: meQuery.data?.user.id ?? null,
    onFinished: handleObjectJobFinished,
  });

  const setInspectedKey = (file: string | null) => go({ file }, { replace: true });

  const navigateToPrefix = (next: string) => go({ prefix: next });

  // Write the resolved connection/bucket into the URL so it can be shared and reloaded.
  useEffect(() => {
    if (!activeConnection || !activeBucket) return;

    if (location.connectionId !== activeConnection.id || location.bucket !== activeBucket) {
      go({ connectionId: activeConnection.id, bucket: activeBucket }, { replace: true });
    }
  }, [activeConnection, activeBucket, location.connectionId, location.bucket, go]);

  // Unsaved editor/metadata changes: confirm before switching files or closing.
  const requestInspect = (next: string | null) => {
    if (next === inspectedKey) return;

    if (inspectorDirty) {
      setPendingInspect({ next });

      return;
    }

    setInspectedKey(next);
  };

  const handleOpenItem = (item: BrowserItemRow) => {
    if (item.kind === "folder") navigateToPrefix(item.key);
    else requestInspect(item.key);
  };

  useEffect(() => {
    if (!inspectorDirty) return;

    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();

    window.addEventListener("beforeunload", onBeforeUnload);

    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [inspectorDirty]);

  const deferredQuickFilter = useDeferredValue(quickFilter);

  const rows = useMemo(
    () =>
      buildBrowserRows(objectPages, {
        prefix,
        filterText: deferredQuickFilter,
        typeFilter,
        sortBy,
        sortDir,
      }),
    [objectPages, prefix, deferredQuickFilter, typeFilter, sortBy, sortDir],
  );

  // Bulk actions only ever touch selected rows that the current filter shows.
  const visibleSelectedKeys = useMemo(() => {
    const visible = new Set<string>();

    for (const row of rows) {
      if (selectedKeys.has(row.key)) visible.add(row.key);
    }

    return visible;
  }, [rows, selectedKeys]);

  const hiddenSelectedCount = selectedKeys.size - visibleSelectedKeys.size;

  // Every key loaded in this folder, so bulk rename can flag names that already exist.
  const loadedKeys = useMemo(
    () => new Set(objectPages.flatMap((page) => page.objects.map((o) => o.key))),
    [objectPages],
  );

  const permissions = useBrowserPermissions(
    meQuery.data?.user ?? null,
    activeConnection?.id ?? null,
    activeBucket,
    prefix,
  );

  const categoryCounts = useMemo(() => countByCategory(objectPages), [objectPages]);

  const folderSummary = useMemo(() => {
    const currentStat =
      effectiveConnId && effectiveBucket
        ? findCachedPrefixStat(
            queryClient,
            effectiveConnId,
            effectiveBucket,
            prefix,
            parentPrefixOf(prefix),
          )
        : null;

    return summarizeFolder(objectPages, currentStat);
  }, [objectPages, queryClient, effectiveConnId, effectiveBucket, prefix]);

  const focusedIndex = focusedKey ? rows.findIndex((r) => r.key === focusedKey) : -1;

  const focusRow = (index: number) => {
    const row = rows[index];

    if (!row) return;

    setFocusedKey(row.key);
    // Keep keyboard focus on the list so Space/Enter act on the focused row.
    scrollParentRef.current?.focus({ preventScroll: true });
  };

  useBrowserShortcuts({
    onToggleCommandPalette: () => setCmdOpen((open) => !open),
    onFocusFilter: () => filterInputRef.current?.focus(),
    onGoUp: () => {
      if (!prefix) return false;
      navigateToPrefix(parentPrefixOf(prefix));

      return true;
    },
    onMoveFocus: (delta, vertical) => {
      if (rows.length === 0 || (viewMode === "list" && !vertical)) return;

      const step = viewMode === "grid" && vertical ? gridColumns : 1;

      const next =
        focusedIndex < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, focusedIndex + delta * step));

      focusRow(next);
    },
    onOpenFocused: () => {
      const row = rows[focusedIndex];

      if (row) handleOpenItem(row);
    },
    onQuickLook: () => {
      const row = rows[focusedIndex] ?? rows.find((r) => r.kind === "file");

      if (!row) return;

      if (row.kind === "folder") {
        setFocusedKey(row.key);

        return;
      }

      setFocusedKey(row.key);
      requestInspect(inspectedKey === row.key ? null : row.key);
    },
    onSelectAll: () => selection.selectOnly(rows.map((r) => r.key)),
    onEscape: () => {
      if (selectedKeys.size > 0) selection.clear();
      else if (inspectedKey && isDesktop) requestInspect(null);
    },
  });

  const sort: SortState = {
    sortBy,
    sortDir,
    onToggleSort: (col) => {
      if (sortBy === col) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
      } else {
        setSortBy(col);
        setSortDir(col === "name" ? "asc" : "desc");
      }
    },
  };

  useEffect(() => {
    scrollParentRef.current?.scrollTo({ top: 0 });
  }, [viewMode, prefix, activeBucket, activeConnection?.id]);

  // Clipboard paste upload (e.g. screenshots), named uniquely so pastes never collide
  const [pasteNamer] = useState(createPasteNamer);
  const canUpload = permissions.can("upload");
  const uploadDeniedReason = permissions.reason("upload");

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files;

      if (!files || files.length === 0 || shouldIgnoreGlobalKeys(e.target)) return;

      e.preventDefault();

      if (!canUpload) {
        toast.error(uploadDeniedReason);

        return;
      }

      const now = new Date();

      void startUploads(Array.from(files, (file) => pasteNamer(file, now)));
    };

    window.addEventListener("paste", onPaste);

    return () => window.removeEventListener("paste", onPaste);
  }, [startUploads, pasteNamer, canUpload, uploadDeniedReason]);

  if (meQuery.isLoading) {
    return (
      <div className="flex h-dvh items-center justify-center bg-sidebar font-mono text-xs text-muted-foreground">
        Loading Kova...
      </div>
    );
  }

  if (meQuery.isError && !isSignedOutError(meQuery.error)) {
    return <SessionErrorScreen error={meQuery.error} onRetry={() => void meQuery.refetch()} />;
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

    try {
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
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : existing ? "Failed to unpin" : "Failed to pin",
      );
    }

    await queryClient.invalidateQueries({ queryKey: queryKeys.bookmarks });
  };

  const handleRenameBookmark = async (id: string, label: string) => {
    try {
      await bookmarksApi.update(id, { label });
      await queryClient.invalidateQueries({ queryKey: queryKeys.bookmarks });
      toast.success("Renamed pin");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to rename pin");
    }
  };

  const handleReorderBookmarks = async (ids: string[]) => {
    await queryClient.cancelQueries({ queryKey: queryKeys.bookmarks });

    const previous = queryClient.getQueryData<{ bookmarks: BookmarkDto[] }>(queryKeys.bookmarks);

    // Show the new order right away; the server's answer replaces it.
    if (previous) {
      const byId = new Map(previous.bookmarks.map((bm) => [bm.id, bm]));

      queryClient.setQueryData(queryKeys.bookmarks, {
        bookmarks: ids.flatMap((id) => byId.get(id) ?? []),
      });
    }

    try {
      queryClient.setQueryData(queryKeys.bookmarks, await bookmarksApi.reorder(ids));
    } catch (err) {
      if (previous) queryClient.setQueryData(queryKeys.bookmarks, previous);

      toast.error(err instanceof ApiError ? err.message : "Failed to reorder pins");
    }
  };

  const handleCreateFolder = async (name: string): Promise<boolean> => {
    if (!activeConnection || !activeBucket) return false;

    try {
      await objectsApi.createFolder({
        connectionId: activeConnection.id,
        bucket: activeBucket,
        prefix: `${prefix}${name.replace(/^\/+|\/+$/g, "")}/`,
      });
      toast.success("Folder created");
      await queryClient.invalidateQueries({
        queryKey: queryKeys.objects(activeConnection.id, activeBucket, prefix),
      });

      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create folder");

      return false;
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

    refreshIndexStatus(activeConnection.id, activeBucket);

    const deletedKeySet = new Set(deletedKeys);
    const deletedPrefixSet = new Set(deletedPrefixes);

    if (
      inspectedKey &&
      (deletedKeySet.has(inspectedKey) || deletedPrefixes.some((p) => inspectedKey.startsWith(p)))
    ) {
      setInspectedKey(null);
    }

    const remainingFiles = objectPages.reduce(
      (sum, page) => sum + page.objects.filter((o) => !deletedKeySet.has(o.key)).length,
      0,
    );

    const remainingFolders = objectPages.reduce(
      (sum, page) => sum + page.prefixes.filter((p) => !deletedPrefixSet.has(p)).length,
      0,
    );

    if (
      prefix &&
      objectPages.length > 0 &&
      !hasNextPage &&
      remainingFiles === 0 &&
      remainingFolders === 0
    ) {
      navigateToPrefix(parentPrefixOf(prefix));
    }

    await queryClient.invalidateQueries({
      queryKey: queryKeys.objectsInBucket(activeConnection.id, activeBucket),
    });
  };

  const handleDeleteSelected = async (preview: PrefixPreviewDto | null) => {
    if (!activeConnection || !activeBucket || visibleSelectedKeys.size === 0) return;

    const keys: string[] = [];
    const prefixes: string[] = [];

    for (const k of visibleSelectedKeys) {
      if (k.endsWith("/")) prefixes.push(k);
      else keys.push(k);
    }

    // Folders can hold any number of objects: delete them (and the files) as one background job.
    if (prefixes.length > 0) {
      try {
        const { job } = await objectJobsApi.deleteFolders({
          connectionId: activeConnection.id,
          bucket: activeBucket,
          prefixes,
          keys,
          estimatedTotal: preview && !preview.truncated ? preview.objects + keys.length : null,
        });

        objectJobs.track(job);
        selection.clear();
        toast.success(`Deleting ${plural(prefixes.length, "folder")} in the background`);
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Delete failed");
      }

      return;
    }

    try {
      const res = await objectsApi.remove({
        connectionId: activeConnection.id,
        bucket: activeBucket,
        keys,
        prefixes,
      });

      const failedKeys = res.errors.map((e) => e.key);
      const failedSet = new Set(failedKeys);

      if (res.deleted > 0) toast.success(`Deleted ${res.deleted} item(s)`);

      if (res.failed > 0) {
        // Keep what failed selected so it can be retried.
        toast.error(`${res.failed} item(s) could not be deleted`, {
          description: res.errors
            .slice(0, 3)
            .map((e) => `${e.key}: ${e.message}`)
            .join("\n"),
        });
        selection.selectOnly(failedKeys);
      } else {
        selection.clear();
      }

      await handleAfterDelete(
        keys.filter((k) => !failedSet.has(k)),
        prefixes.filter((p) => !failedSet.has(p)),
      );
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Delete failed");
    }
  };

  // Creates the ZIP link and starts the browser download; folders expand on the server.
  const requestZipDownload = async (
    zipSelection: { keys: string[]; prefixes: string[]; basePrefix?: string },
    filename: string,
  ) => {
    if (!activeConnection || !activeBucket || creatingZip) return;

    if (zipSelection.keys.length === 0 && zipSelection.prefixes.length === 0) return;

    const controller = new AbortController();
    zipAbortRef.current = controller;
    setCreatingZip(true);

    zipToastTimerRef.current = window.setTimeout(() => {
      zipToastIdRef.current = toast.loading("Preparing ZIP download…", {
        action: {
          label: "Cancel",
          onClick: () => controller.abort(),
        },
      });
    }, 600);

    try {
      await downloadZip(
        {
          connectionId: activeConnection.id,
          bucket: activeBucket,
          ...zipSelection,
          filename,
        },
        window,
        {
          signal: controller.signal,
          onStreamError: (msg) => toast.error(msg),
        },
      );
    } catch (err) {
      if (controller.signal.aborted) {
        toast.info("ZIP preparation cancelled");

        return;
      }

      toast.error(err instanceof Error ? err.message : "ZIP download failed");
    } finally {
      if (zipToastTimerRef.current !== null) {
        window.clearTimeout(zipToastTimerRef.current);
        zipToastTimerRef.current = null;
      }

      if (zipToastIdRef.current !== null) {
        toast.dismiss(zipToastIdRef.current);
        zipToastIdRef.current = null;
      }

      if (zipAbortRef.current === controller) {
        zipAbortRef.current = null;
      }

      setCreatingZip(false);
    }
  };

  const allUnfilteredRowsSelected =
    rows.length > 0 &&
    visibleSelectedKeys.size === rows.length &&
    !quickFilter.trim() &&
    typeFilter === "all";

  const canDownloadBucket =
    user.role === "admin" ||
    (prefix === ""
      ? permissions.can("read")
      : !rootPermissionsQuery.data ||
        rootPermissionsQuery.data.permissions.includes("objects:read"));

  const buildSelectionTarget = (): SelectionDownloadTarget => {
    if (allUnfilteredRowsSelected) {
      return { keys: [], prefixes: [prefix], basePrefix: prefix };
    }

    const selected = [...visibleSelectedKeys];

    return {
      keys: selected.filter((k) => !k.endsWith("/")),
      prefixes: selected.filter((k) => k.endsWith("/")),
      basePrefix: prefix,
    };
  };

  const handleDownloadSelectionZip = async () => {
    const target = buildSelectionTarget();

    if (target.keys.length === 0 && target.prefixes.length === 0) {
      toast.error("Select at least one file or folder to download as ZIP");

      return;
    }

    await requestZipDownload(target, `${activeBucket}-selection.zip`);
  };

  const handleDownloadFolderZip = async (folderPrefix: string) => {
    if (!activeBucket) return;

    const folderName = folderPrefix.replace(/\/+$/, "").split("/").pop() || activeBucket;

    await requestZipDownload(
      { keys: [], prefixes: [folderPrefix], basePrefix: parentPrefixOf(folderPrefix) },
      `${folderName}.zip`,
    );
  };

  const handleDownloadBucketZip = async () => {
    if (!activeBucket) return;

    await requestZipDownload({ keys: [], prefixes: [""], basePrefix: "" }, `${activeBucket}.zip`);
  };

  const runFolderSync = async (
    target: { keys: string[]; prefixes: string[]; basePrefix: string },
    label: string,
  ) => {
    if (!activeConnection || !activeBucket) return;

    let dirHandle;

    try {
      dirHandle = await pickLocalDirectory();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not open the folder picker");

      return;
    }

    if (!dirHandle) return;

    void folderDownloads.startFolderSync({
      connection: activeConnection,
      bucket: activeBucket,
      ...target,
      label,
      dirHandle,
      skipExisting: true,
    });
  };

  const handleSyncSelectionToFolder = async () => {
    if (!activeBucket) return;

    const target = buildSelectionTarget();

    if (target.keys.length === 0 && target.prefixes.length === 0) {
      toast.error("Select at least one file or folder to sync");

      return;
    }

    await runFolderSync(target, `${activeBucket} selection`);
  };

  const handleSyncFolderToFolder = async (folderPrefix: string) => {
    if (!activeBucket) return;

    const folderName = folderPrefix.replace(/\/+$/, "").split("/").pop() || activeBucket;

    await runFolderSync(
      { keys: [], prefixes: [folderPrefix], basePrefix: parentPrefixOf(folderPrefix) },
      `${folderName}/`,
    );
  };

  const handleSyncBucketToFolder = async () => {
    if (!activeBucket) return;

    await runFolderSync({ keys: [], prefixes: [""], basePrefix: "" }, activeBucket);
  };

  const copyCliCommand = async (command: string, label: string) => {
    try {
      await navigator.clipboard.writeText(command);
      toast.success(`Copied ${label} command`);
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  };

  const handleCopyRcloneCommand = () => {
    if (!activeConnection || !activeBucket) return;

    void copyCliCommand(buildRcloneCopyCommand(activeConnection, activeBucket, prefix), "rclone");
  };

  const handleCopyAwsCliCommand = () => {
    if (!activeConnection || !activeBucket) return;

    void copyCliCommand(buildAwsS3SyncCommand(activeConnection, activeBucket, prefix), "AWS CLI");
  };

  const handleReindexBucket = async () => {
    if (!activeConnection || !activeBucket) return;

    setReindexing(true);

    try {
      const res = await bucketsApi.reindex(activeConnection.id, activeBucket);
      toast.success(`Indexed ${res.indexedCount} object(s) in ${res.durationMs}ms`);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.indexStatus(activeConnection.id, activeBucket),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.objectsInBucket(activeConnection.id, activeBucket),
      });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Reindex failed");
    } finally {
      setReindexing(false);
    }
  };

  const handleRefreshObjects = () => {
    if (!activeConnection || !activeBucket || refreshingObjects) return;

    setRefreshingObjects(true);

    // Bypass the server listing cache for the first page, then refetch the loaded pages.
    const refreshFirstPage = objectsApi
      .list({ connectionId: activeConnection.id, bucket: activeBucket, prefix, refresh: true })
      .then(() =>
        queryClient.refetchQueries({
          queryKey: queryKeys.objects(activeConnection.id, activeBucket, prefix),
          exact: true,
        }),
      );

    void Promise.all([refreshFirstPage, minSpin()])
      .catch(() => {})
      .finally(() => setRefreshingObjects(false));
  };

  const handleRefreshBuckets = () => {
    if (!activeConnection || refreshingBuckets) return;

    setRefreshingBuckets(true);
    void Promise.all([
      queryClient.fetchQuery({
        queryKey: queryKeys.buckets(activeConnection.id),
        queryFn: () => bucketsApi.list(activeConnection.id, true),
      }),
      minSpin(),
    ])
      .catch(() => {})
      .finally(() => setRefreshingBuckets(false));
  };

  const handleDeleteBookmark = async (id: string): Promise<boolean> => {
    try {
      await bookmarksApi.remove(id);

      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to unpin folder");

      return false;
    } finally {
      await queryClient.invalidateQueries({ queryKey: queryKeys.bookmarks });
    }
  };

  const handleJumpBookmark = (bm: BookmarkDto) => {
    go({ connectionId: bm.connectionId, bucket: bm.bucket, prefix: bm.prefix, file: null });
  };

  // Opens the exact file: its folder in the list and the file in the inspector.
  const handleJumpSearchHit = (hit: SearchHitDto) => {
    go({
      connectionId: hit.connectionId,
      bucket: hit.bucket,
      prefix: parentPrefixOf(hit.key),
      file: hit.key,
    });
  };

  const handleSelectConnection = (id: string) => {
    go({ connectionId: id, bucket: null, prefix: "", file: null });
  };

  const rowKeys = rows.map((r) => r.key);

  // Plain click opens, Shift extends the selection, ⌘/Ctrl toggles a row.
  const handleRowClick = (item: BrowserItemRow, _index: number, e: React.MouseEvent) => {
    setFocusedKey(item.key);

    if (e.shiftKey) {
      e.preventDefault();
      selection.selectRange(rowKeys, item.key);

      return;
    }

    if (e.metaKey || e.ctrlKey) {
      selection.toggle(item.key, !selectedKeys.has(item.key));

      return;
    }

    handleOpenItem(item);
  };

  const handleCheckboxClick = (item: BrowserItemRow, _index: number, e: React.MouseEvent) => {
    setFocusedKey(item.key);

    if (e.shiftKey) {
      // Stop the checkbox toggling itself; the range includes this row.
      e.preventDefault();
      selection.selectRange(rowKeys, item.key);
    }
  };

  // Dragging a selected row drags the whole visible selection (files and folders).
  const getDragKeys = permissions.can("rename")
    ? (item: BrowserItemRow) =>
        visibleSelectedKeys.has(item.key) ? [...visibleSelectedKeys] : [item.key]
    : undefined;

  const handleMoveDrop = (target: string, keys: string[]) => {
    const files = keys.filter((k) => !k.endsWith("/") && parentPrefixOf(k) !== target);

    // A folder can't move into itself, a subfolder of itself, or where it already is.
    const folders = keys.filter(
      (k) => k.endsWith("/") && !target.startsWith(k) && parentPrefixOf(k) !== target,
    );

    if (files.length === 0 && folders.length === 0) {
      toast.info(
        keys.some((k) => k.endsWith("/") && target.startsWith(k))
          ? "A folder can't be moved into itself"
          : "Already in that folder",
      );

      return;
    }

    setPendingMove({ target, keys: files, folders });
  };

  const performMove = async () => {
    if (!activeConnection || !activeBucket || !pendingMove) return;

    const { target, keys, folders } = pendingMove;
    let moved = 0;
    const failures: string[] = [];

    if (folders.length > 0) {
      try {
        const { job } = await objectJobsApi.moveFolders({
          connectionId: activeConnection.id,
          sourceBucket: activeBucket,
          destBucket: activeBucket,
          moves: folders.map((from) => ({ from, to: moveDestination(from, target) })),
        });

        objectJobs.track(job);
        toast.success(`Moving ${plural(folders.length, "folder")} in the background`);
      } catch (err) {
        failures.push(
          `${plural(folders.length, "folder")}: ${err instanceof ApiError ? err.message : "move failed"}`,
        );
      }
    }

    for (const key of keys) {
      const destKey = moveDestination(key, target);

      try {
        await objectsApi.rename({
          connectionId: activeConnection.id,
          bucket: activeBucket,
          sourceKey: key,
          destKey,
        });
        moved++;

        if (key === inspectedKey) setInspectedKey(destKey);
      } catch (err) {
        failures.push(err instanceof ApiError ? `${key}: ${err.message}` : key);
      }
    }

    const where = target || activeBucket;

    if (moved > 0) toast.success(`Moved ${moved} file${moved === 1 ? "" : "s"} to ${where}`);

    if (failures.length > 0) {
      toast.error(`${failures.length} file${failures.length === 1 ? "" : "s"} could not be moved`, {
        description: failures.slice(0, 3).join("\n"),
      });
    }

    selection.clear();
    setPendingMove(null);
    refreshIndexStatus(activeConnection.id, activeBucket);
    await queryClient.invalidateQueries({
      queryKey: queryKeys.objectsInBucket(activeConnection.id, activeBucket),
    });
  };

  const onDragOver = (e: DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;

    e.preventDefault();

    if (!draggingOver) setDraggingOver(true);
  };

  // Only leaving the pane itself hides the halo; moving between children doesn't flicker.
  const onDragLeave = (e: DragEvent) => {
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;

    setDraggingOver(false);
  };

  const onDrop = async (e: DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;

    e.preventDefault();
    setDraggingOver(false);

    if (!permissions.can("upload")) {
      toast.error(permissions.reason("upload"));

      return;
    }

    const dropped = await collectDroppedFiles(e.dataTransfer);

    if (dropped) void startUploads(dropped);
  };

  const firstFileKey = rows.find((r) => r.kind === "file")?.key ?? null;
  const objectsRefreshing = refreshingObjects || objectsQuery.isFetching;

  const inspector =
    inspectedKey && activeConnection && activeBucket ? (
      <Suspense fallback={<InspectorLoadingFallback />}>
        <LazyObjectInspector
          key={`${activeConnection.id}:${activeBucket}:${inspectedKey}`}
          connection={activeConnection}
          bucket={activeBucket}
          objectKey={inspectedKey}
          permissions={permissions}
          isAdmin={user.role === "admin"}
          mobile={isMobile}
          onDirtyChange={setInspectorDirty}
          onClose={() => requestInspect(null)}
          onDownload={(k) => void handleDownloadFile(k)}
          onDeleted={() => {
            const deletedKey = inspectedKey;
            setInspectedKey(null);
            void handleAfterDelete([deletedKey], []);
          }}
          onRenamed={(newKey) => {
            setInspectedKey(newKey);
            refreshIndexStatus(activeConnection.id, activeBucket);
            void queryClient.invalidateQueries({
              queryKey: queryKeys.objects(activeConnection.id, activeBucket, prefix),
            });
          }}
        />
      </Suspense>
    ) : null;

  return (
    <KovaShell
      user={user}
      mode="browser"
      sidebarContent={
        <BrowserSidebar
          user={user}
          connections={connections}
          activeConnection={activeConnection}
          onSelectConnection={handleSelectConnection}
          buckets={buckets}
          bucketsLoading={bucketsQuery.isFetching || refreshingBuckets}
          activeBucket={activeBucket}
          onSelectBucket={(b) => go({ bucket: b, prefix: "", file: null })}
          onRefreshBuckets={handleRefreshBuckets}
          activePrefix={prefix}
          bookmarks={bookmarks}
          onJumpBookmark={handleJumpBookmark}
          onRenameBookmark={handleRenameBookmark}
          onDeleteBookmark={handleDeleteBookmark}
          onOpenManagePins={() => setManagePinsOpen(true)}
          createBucketOpen={createBucketOpen}
          onCreateBucketOpenChange={setCreateBucketOpen}
        />
      }
      headerContent={
        <>
          <BrowserBreadcrumbs
            bucket={activeBucket}
            prefix={prefix}
            isPinned={isPinned}
            onNavigate={navigateToPrefix}
            onTogglePin={() => void togglePinCurrent()}
            onMoveDrop={getDragKeys ? handleMoveDrop : undefined}
            collapsed={isMobile}
            caption={
              isMobile && activeBucket && !objectsQuery.isError && objectPages.length > 0 ? (
                <>
                  <span className="truncate">{compactFolderSummary(folderSummary)}</span>
                  {(indexStatusQuery.data?.indexedCount ?? 0) > 0 && (
                    <span className="flex shrink-0 items-center gap-1">
                      <span aria-hidden>·</span>
                      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      <span>
                        {(indexStatusQuery.data?.indexedCount ?? 0).toLocaleString()} indexed
                      </span>
                    </span>
                  )}
                </>
              ) : undefined
            }
          />
          <BrowserHeaderActions
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            onOpenSearch={() => setCmdOpen(true)}
            inspectorOpen={Boolean(inspectedKey)}
            firstFileKey={firstFileKey}
            onToggleInspector={() => requestInspect(inspectedKey ? null : firstFileKey)}
            uploadDisabled={!activeBucket || !permissions.can("upload")}
            uploadDisabledReason={permissions.reason("upload")}
            onUpload={(files) => void startUploads(files)}
            fileInputRef={fileInputRef}
            compact={isMobile}
            index={
              activeBucket
                ? {
                    indexedCount: indexStatusQuery.data?.indexedCount ?? 0,
                    reindexing,
                    onReindex: () => void handleReindexBucket(),
                  }
                : undefined
            }
          />
        </>
      }
    >
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className="@container relative flex min-h-0 min-w-0 flex-1 flex-col"
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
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
            <BrowserPaneSkeleton />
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
            <NoConnectionsState isAdmin={user.role === "admin"} />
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
            <NoBucketState
              connection={activeConnection}
              loading={bucketsQuery.isLoading}
              onCreateBucket={() => setCreateBucketOpen(true)}
            />
          ) : (
            <>
              <BrowserToolbar
                filterInputRef={filterInputRef}
                filterText={quickFilter}
                onFilterTextChange={setQuickFilter}
                selectedCount={visibleSelectedKeys.size}
                hiddenSelectedCount={hiddenSelectedCount}
                allSelected={rows.length > 0 && visibleSelectedKeys.size === rows.length}
                onSelectAll={(checked) => {
                  if (checked) selection.selectOnly(rows.map((r) => r.key));
                  else selection.clear();
                }}
                onClearSelection={selection.clear}
                permissions={permissions}
                onDownloadSelection={() => void handleDownloadSelectionZip()}
                downloadingZip={creatingZip}
                currentFolderName={
                  prefix ? (prefix.replace(/\/+$/, "").split("/").pop() ?? null) : null
                }
                canDownloadBucket={canDownloadBucket}
                onDownloadFolder={() => void handleDownloadFolderZip(prefix)}
                onDownloadBucket={() => void handleDownloadBucketZip()}
                supportsFolderSync={supportsFolderSync}
                onSyncSelectionToFolder={() => void handleSyncSelectionToFolder()}
                onSyncFolderToFolder={() => void handleSyncFolderToFolder(prefix)}
                onSyncBucketToFolder={() => void handleSyncBucketToFolder()}
                onCopyRcloneCommand={handleCopyRcloneCommand}
                onCopyAwsCliCommand={handleCopyAwsCliCommand}
                onDeleteSelected={() => setConfirmDeleteOpen(true)}
                onRename={() => {
                  const keys = [...visibleSelectedKeys];

                  // One item: plain rename/move. Several: bulk rename (folders add their files).
                  if (keys.length === 1) setRenameKey(keys[0]!);
                  else if (keys.length > 1) setBulkRenameKeys(keys);
                }}
                renameDisabledReason={permissions.reason("rename")}
                onCopyTo={() => {
                  if (!activeConnection || !activeBucket) return;

                  const keys = [...visibleSelectedKeys];

                  setCopySource({
                    connectionId: activeConnection.id,
                    bucket: activeBucket,
                    base: prefix,
                    keys: keys.filter((k) => !k.endsWith("/")),
                    prefixes: keys.filter((k) => k.endsWith("/")),
                  });
                }}
                indexedCount={indexStatusQuery.data?.indexedCount ?? 0}
                reindexing={reindexing}
                onReindex={() => void handleReindexBucket()}
                summary={
                  !objectsQuery.isError && objectPages.length > 0 ? (
                    <FolderSummaryText summary={folderSummary} />
                  ) : undefined
                }
                filters={
                  !objectsQuery.isError && objectPages.length > 0 ? (
                    <TypeFilterGroup
                      value={typeFilter}
                      counts={categoryCounts}
                      onChange={setTypeFilter}
                    />
                  ) : undefined
                }
                onNewFolder={() => setNewFolderOpen(true)}
                folderShared={Boolean(activeCurrentFolderShare)}
                onShareFolder={() => setShareDialogPrefix(prefix)}
                refreshing={objectsRefreshing}
                onRefresh={handleRefreshObjects}
                mobile={isMobile}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
              />

              {!objectsQuery.isError &&
                objectPages.length > 0 &&
                (isMobile ? (
                  <MobileFilterChips
                    value={typeFilter}
                    counts={categoryCounts}
                    onChange={setTypeFilter}
                    sort={sort}
                  />
                ) : (
                  <FolderSummaryBar summary={folderSummary} className="@5xl:hidden">
                    <TypeFilterGroup
                      value={typeFilter}
                      counts={categoryCounts}
                      onChange={setTypeFilter}
                    />
                  </FolderSummaryBar>
                ))}

              {!objectsQuery.isError &&
                rows.length > 0 &&
                !isMobile &&
                (viewMode === "list" ? (
                  <BrowserListHeader sort={sort} />
                ) : (
                  <BrowserGridSortBar sort={sort} itemCount={rows.length} />
                ))}

              <div
                ref={handleScrollParentRef}
                tabIndex={0}
                data-browser-list
                aria-label="Files and folders. Arrow keys move, Enter opens, Space previews."
                className="min-h-0 flex-1 overflow-auto outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--ring)]"
              >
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
                    <BrowserListSkeleton />
                  ) : (
                    <BrowserGridSkeleton />
                  )
                ) : rows.length === 0 ? (
                  <EmptyFolderState />
                ) : viewMode === "list" ? (
                  <BrowserListView
                    rows={rows}
                    scrollElement={scrollElement}
                    selectedKeys={selectedKeys}
                    sharedKeys={sharedKeysInBucket}
                    inspectedKey={inspectedKey}
                    onToggleSelect={selection.toggle}
                    onRowClick={handleRowClick}
                    onCheckboxClick={handleCheckboxClick}
                    onOpenItem={handleOpenItem}
                    onDownloadFile={(key) => void handleDownloadFile(key)}
                    onDownloadFolder={(folderPrefix) => void handleDownloadFolderZip(folderPrefix)}
                    onShareFolder={permissions.can("share") ? setShareDialogPrefix : undefined}
                    getDragKeys={getDragKeys}
                    onMoveDrop={getDragKeys ? handleMoveDrop : undefined}
                    focusedIndex={focusedIndex}
                    onNearEnd={loadNextPage}
                  />
                ) : (
                  <VirtualizedBrowserGrid
                    rows={rows}
                    scrollElement={scrollElement}
                    selectedKeys={selectedKeys}
                    sharedKeys={sharedKeysInBucket}
                    inspectedKey={inspectedKey}
                    onToggleSelect={selection.toggle}
                    onRowClick={handleRowClick}
                    onCheckboxClick={handleCheckboxClick}
                    onOpenItem={handleOpenItem}
                    onDownloadFile={(key) => void handleDownloadFile(key)}
                    onDownloadFolder={(folderPrefix) => void handleDownloadFolderZip(folderPrefix)}
                    onShareFolder={permissions.can("share") ? setShareDialogPrefix : undefined}
                    getDragKeys={getDragKeys}
                    onMoveDrop={getDragKeys ? handleMoveDrop : undefined}
                    focusedIndex={focusedIndex}
                    onColumnCountChange={setGridColumns}
                    cardHeight={GRID_THUMB_CARD_HEIGHT}
                    renderThumbnail={(item) =>
                      activeConnection ? (
                        <GridThumbnail
                          connection={activeConnection}
                          bucket={activeBucket}
                          item={item}
                        />
                      ) : null
                    }
                    onNearEnd={loadNextPage}
                  />
                )}
                {!objectsQuery.isError && (
                  <LoadMoreFooter
                    summary={folderSummary}
                    loading={isFetchingNextPage}
                    onLoadMore={loadNextPage}
                  />
                )}
              </div>

              {isMobile && permissions.can("upload") && (
                <Button
                  variant="signal"
                  size="icon"
                  aria-label="Upload files"
                  onClick={() => fileInputRef.current?.click()}
                  className="fixed right-4 bottom-4 z-30 h-12 w-12 rounded-full shadow-lg"
                >
                  <Upload strokeWidth={1.75} className="h-5 w-5" />
                </Button>
              )}

              <TrayStack>
                <DownloadTray
                  jobs={folderDownloads.jobs}
                  onTogglePause={folderDownloads.togglePause}
                  onCancel={folderDownloads.cancel}
                  onRetryFailed={folderDownloads.retryFailed}
                  onDismiss={folderDownloads.dismiss}
                  onClearFinished={folderDownloads.clearFinished}
                />
                <JobsTray
                  jobs={objectJobs.jobs}
                  onCancel={(id) => {
                    objectJobs.cancel(id).catch((err: Error) => {
                      toast.error(
                        err instanceof ApiError ? err.message : "Could not cancel the job",
                      );
                    });
                  }}
                  onDismiss={objectJobs.dismiss}
                  onClearFinished={objectJobs.clearFinished}
                />
                <TransferTray
                  uploads={uploadsState.uploads}
                  isPaused={uploadsState.isPaused}
                  onTogglePause={uploadsState.togglePause}
                  onCancel={uploadsState.cancel}
                  onRetry={uploadsState.retry}
                  onResolveConflict={uploadsState.resolveConflict}
                  replaceDeniedReason={
                    permissions.can("edit")
                      ? null
                      : "Replacing an existing file needs edit access to this folder"
                  }
                  onClearFinished={uploadsState.clearFinished}
                />
              </TrayStack>
            </>
          )}
        </div>

        {activeConnection && activeBucket && (
          <InspectorPanel
            open={Boolean(inspector && inspectedKey)}
            docked={isDesktop}
            motion={viewMode === "grid" ? "overlay" : "resize"}
            mobile={isMobile}
            objectKey={inspectedKey ?? ""}
            width={inspectorResize.width}
            resizing={inspectorResize.resizing}
            onStartResize={inspectorResize.startResize}
            onResetWidth={inspectorResize.resetWidth}
            onClose={() => requestInspect(null)}
          >
            {inspector}
          </InspectorPanel>
        )}
      </div>

      <ConfirmDialog
        open={pendingInspect !== null}
        onOpenChange={(open) => {
          if (!open) setPendingInspect(null);
        }}
        title="Discard unsaved changes?"
        description="You have edits in the inspector that haven't been saved. Leaving this file discards them."
        confirmLabel="Discard changes"
        onConfirm={() => {
          setInspectorDirty(false);
          setInspectedKey(pendingInspect?.next ?? null);
          setPendingInspect(null);
        }}
      />

      <ConfirmDialog
        open={pendingMove !== null}
        onOpenChange={(open) => {
          if (!open) setPendingMove(null);
        }}
        variant="default"
        title={pendingMove ? `Move ${describeMove(pendingMove)}?` : "Move items?"}
        description={
          pendingMove && (
            <>
              Move {describeMove(pendingMove)} to{" "}
              <span className="font-mono text-foreground">
                {activeBucket}/{pendingMove.target}
              </span>
              ?
              <MoveFolderCount
                connectionId={activeConnection?.id ?? null}
                bucket={activeBucket}
                folders={pendingMove.folders}
              />
            </>
          )
        }
        confirmLabel="Move"
        onConfirm={performMove}
      />

      <NewFolderDialog
        open={newFolderOpen}
        onOpenChange={setNewFolderOpen}
        onCreate={handleCreateFolder}
      />

      <DeleteSelectionDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        keys={[...visibleSelectedKeys]}
        connectionId={activeConnection?.id ?? null}
        bucket={activeBucket}
        onConfirm={handleDeleteSelected}
      />

      {activeConnection && activeBucket && renameKey?.endsWith("/") && (
        <RenameFolderDialog
          open
          onOpenChange={(open) => {
            if (!open) setRenameKey(null);
          }}
          connection={activeConnection}
          bucket={activeBucket}
          folderPrefix={renameKey}
          canOverwrite={permissions.can("edit")}
          onStarted={(job) => {
            objectJobs.track(job);
            selection.clear();
          }}
        />
      )}

      {copySource && (
        <CopyToDialog
          open
          onOpenChange={(open) => {
            if (!open) setCopySource(null);
          }}
          connections={connections}
          source={copySource}
          onStarted={(job) => {
            objectJobs.track(job);
            selection.clear();
          }}
        />
      )}

      {activeConnection && activeBucket && bulkRenameKeys && (
        <BulkRenameDialog
          open
          onOpenChange={(open) => {
            if (!open) setBulkRenameKeys(null);
          }}
          connectionId={activeConnection.id}
          bucket={activeBucket}
          keys={bulkRenameKeys.filter((k) => !k.endsWith("/"))}
          folders={bulkRenameKeys.filter((k) => k.endsWith("/"))}
          existingKeys={loadedKeys}
          canOverwrite={permissions.can("edit")}
          onStarted={(job) => {
            objectJobs.track(job);
            selection.clear();
          }}
        />
      )}

      {activeConnection && activeBucket && renameKey && !renameKey.endsWith("/") && (
        <RenameObjectDialog
          open
          onOpenChange={(open) => {
            if (!open) setRenameKey(null);
          }}
          connectionId={activeConnection.id}
          bucket={activeBucket}
          objectKey={renameKey}
          onRenamed={(newKey) => {
            if (inspectedKey === renameKey) setInspectedKey(newKey);

            selection.clear();
            refreshIndexStatus(activeConnection.id, activeBucket);
            void queryClient.invalidateQueries({
              queryKey: queryKeys.objectsInBucket(activeConnection.id, activeBucket),
            });
          }}
        />
      )}

      {cmdOpen && (
        <Suspense fallback={null}>
          <LazyCommandPalette
            open={cmdOpen}
            onOpenChange={setCmdOpen}
            user={user}
            connections={connections}
            bookmarks={bookmarks}
            onSelectConnection={handleSelectConnection}
            onJumpBookmark={handleJumpBookmark}
            onJumpSearchHit={handleJumpSearchHit}
            onOpenFolder={(connectionId, bucket, folder) =>
              go({ connectionId, bucket, prefix: folder, file: null })
            }
            activeConnectionId={activeConnection?.id ?? null}
            activeBucket={activeBucket}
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
          if (await handleDeleteBookmark(id)) toast.success("Unpinned folder");
        }}
        onReorderBookmarks={handleReorderBookmarks}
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
            await queryClient.invalidateQueries({ queryKey: queryKeys.shares });
          }}
        />
      )}
    </KovaShell>
  );
}
