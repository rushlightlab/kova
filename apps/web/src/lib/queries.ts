import {
  infiniteQueryOptions,
  queryOptions,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import {
  apiFetch,
  bookmarksApi,
  bucketsApi,
  connectionsApi,
  objectsApi,
  permissionsApi,
  sharesApi,
  type AuthUserDto,
  type ConnectionDto,
  type ObjectPageDto,
  type PrefixStatDto,
} from "@/lib/api";
import { versionsApi, type ObjectVersionPageDto } from "@/lib/versions-api";

/**
 * Query keys shared across the app. Keep every key here so invalidations in one
 * place can't drift from the reads in another.
 */
export const queryKeys = {
  me: ["auth", "me"] as const,
  connections: ["connections"] as const,
  bucketsAll: ["buckets"] as const,
  buckets: (connectionId: string | null) => ["buckets", connectionId] as const,
  objectsInBucket: (connectionId: string | null, bucket: string | null) =>
    ["objects", connectionId, bucket] as const,
  objects: (connectionId: string | null, bucket: string | null, prefix: string) =>
    ["objects", connectionId, bucket, prefix] as const,
  bookmarks: ["bookmarks"] as const,
  shares: ["shares"] as const,
  indexStatus: (connectionId: string | null, bucket: string | null) =>
    ["index-status", connectionId, bucket] as const,
  objectHead: (connectionId: string, bucket: string, key: string) =>
    ["object-head", connectionId, bucket, key] as const,
  previewUrl: (connectionId: string, bucket: string, key: string) =>
    ["object-preview-url", connectionId, bucket, key] as const,
  permissions: (connectionId: string | null, bucket: string | null, prefix: string) =>
    ["permissions", connectionId, bucket, prefix] as const,
  versioningStatus: (connectionId: string, bucket: string) =>
    ["versioning-status", connectionId, bucket] as const,
  objectVersions: (connectionId: string, bucket: string, key: string) =>
    ["object-versions", connectionId, bucket, key] as const,
  versionUrl: (connectionId: string, bucket: string, key: string, versionId: string) =>
    ["object-version-url", connectionId, bucket, key, versionId] as const,
};

/** Upload limits from KOVA_MAX_UPLOAD_CONCURRENCY etc.; older servers omit them. */
export interface UploadLimitsDto {
  maxConcurrency?: number;
  /** Largest part `/api/multipart/proxy-part` accepts; present when proxied multipart exists. */
  proxyPartMaxBytes?: number;
}

export interface MeResponseDto {
  user: AuthUserDto;
  uploads?: UploadLimitsDto;
}

export function meQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.me,
    queryFn: () => apiFetch<MeResponseDto>("/api/auth/me"),
    retry: false,
  });
}

export function connectionsQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.connections,
    queryFn: () => connectionsApi.list(),
  });
}

export function bucketsQueryOptions(connectionId: string | null) {
  return queryOptions({
    queryKey: queryKeys.buckets(connectionId),
    queryFn: () => bucketsApi.list(connectionId ?? ""),
    enabled: Boolean(connectionId),
  });
}

/**
 * Paged folder listing. Each page is one `ListObjectsV2` call (up to 1,000 keys);
 * the next page is requested with the previous page's continuation token.
 */
export function objectsInfiniteQueryOptions(
  connectionId: string | null,
  bucket: string | null,
  prefix: string,
) {
  return infiniteQueryOptions({
    queryKey: queryKeys.objects(connectionId, bucket, prefix),
    queryFn: ({ pageParam }) =>
      objectsApi.list({
        connectionId: connectionId ?? "",
        bucket: bucket ?? "",
        prefix,
        continuationToken: pageParam || undefined,
      }),
    initialPageParam: "",
    getNextPageParam: (lastPage: ObjectPageDto) =>
      lastPage.isTruncated && lastPage.nextContinuationToken
        ? lastPage.nextContinuationToken
        : undefined,
    enabled: Boolean(connectionId && bucket),
  });
}

/**
 * Looks up a folder's recursive totals (from the search index) in its parent's
 * cached listing, if the parent has been loaded.
 */
export function findCachedPrefixStat(
  queryClient: QueryClient,
  connectionId: string,
  bucket: string,
  prefix: string,
  parentPrefix: string,
): PrefixStatDto | null {
  if (!prefix) return null;

  const parent = queryClient.getQueryData<InfiniteData<ObjectPageDto>>(
    queryKeys.objects(connectionId, bucket, parentPrefix),
  );

  for (const page of parent?.pages ?? []) {
    const stat = page.prefixStats?.[prefix];

    if (stat) return stat;
  }

  return null;
}

export function bookmarksQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.bookmarks,
    queryFn: bookmarksApi.list,
  });
}

export function sharesQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.shares,
    queryFn: () => sharesApi.list(),
  });
}

export function indexStatusQueryOptions(connectionId: string | null, bucket: string | null) {
  return queryOptions({
    queryKey: queryKeys.indexStatus(connectionId, bucket),
    queryFn: () => bucketsApi.indexStatus(connectionId ?? "", bucket ?? ""),
    enabled: Boolean(connectionId && bucket),
  });
}

export function objectHeadQueryOptions(connectionId: string, bucket: string, key: string) {
  return queryOptions({
    queryKey: queryKeys.objectHead(connectionId, bucket, key),
    queryFn: () => objectsApi.head(connectionId, bucket, key),
  });
}

export function permissionsQueryOptions(
  connectionId: string | null,
  bucket: string | null,
  prefix: string,
) {
  return queryOptions({
    queryKey: queryKeys.permissions(connectionId, bucket, prefix),
    queryFn: () => permissionsApi.get({ connectionId: connectionId ?? "", bucket, prefix }),
    enabled: Boolean(connectionId),
    staleTime: 60_000,
    retry: false,
  });
}

/** Lifetime requested for inline preview URLs. */
export const PREVIEW_URL_TTL_SECONDS = 900;

/**
 * Short-lived URL for inline previews. Never refetched on window focus (that would
 * restart videos); refreshed in the background two minutes before it expires.
 * Proxy URLs go through Kova and never expire.
 */
export function previewUrlQueryOptions(connection: ConnectionDto, bucket: string, key: string) {
  const refreshMs = (PREVIEW_URL_TTL_SECONDS - 120) * 1000;

  return queryOptions({
    queryKey: queryKeys.previewUrl(connection.id, bucket, key),
    queryFn: async () => {
      if (connection.proxyMode) {
        const qs = new URLSearchParams({ connectionId: connection.id, bucket, key });

        return { url: `/api/objects/proxy?${qs.toString()}` };
      }

      return objectsApi.presignGet({
        connectionId: connection.id,
        bucket,
        key,
        download: false,
        expiresIn: PREVIEW_URL_TTL_SECONDS,
      });
    },
    staleTime: connection.proxyMode ? Infinity : refreshMs,
    refetchInterval: connection.proxyMode ? false : refreshMs,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** Bucket versioning status; `key` only scopes the server's permission check. */
export function versioningStatusQueryOptions(connectionId: string, bucket: string, key: string) {
  return queryOptions({
    queryKey: queryKeys.versioningStatus(connectionId, bucket),
    queryFn: () => versionsApi.status({ connectionId, bucket, key }),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** Versions and delete markers of one key, newest first, one page at a time. */
export function objectVersionsInfiniteQueryOptions(
  connectionId: string,
  bucket: string,
  key: string,
) {
  return infiniteQueryOptions({
    queryKey: queryKeys.objectVersions(connectionId, bucket, key),
    queryFn: ({ pageParam }) =>
      versionsApi.list({ connectionId, bucket, key }, pageParam || undefined),
    initialPageParam: "",
    getNextPageParam: (lastPage: ObjectVersionPageDto) => lastPage.nextVersionIdMarker ?? undefined,
  });
}

/** Inline preview URL for one version, refreshed like `previewUrlQueryOptions`. */
export function versionUrlQueryOptions(
  connectionId: string,
  bucket: string,
  key: string,
  versionId: string,
) {
  const refreshMs = (PREVIEW_URL_TTL_SECONDS - 120) * 1000;

  return queryOptions({
    queryKey: queryKeys.versionUrl(connectionId, bucket, key, versionId),
    queryFn: () =>
      versionsApi.presign({
        connectionId,
        bucket,
        key,
        versionId,
        download: false,
        expiresIn: PREVIEW_URL_TTL_SECONDS,
      }),
    staleTime: refreshMs,
    refetchInterval: refreshMs,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
