import { queryOptions } from "@tanstack/react-query";
import {
  authApi,
  bookmarksApi,
  bucketsApi,
  connectionsApi,
  objectsApi,
  sharesApi,
} from "@/lib/api";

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
};

export function meQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.me,
    queryFn: authApi.me,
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

export function objectsQueryOptions(
  connectionId: string | null,
  bucket: string | null,
  prefix: string,
) {
  return queryOptions({
    queryKey: queryKeys.objects(connectionId, bucket, prefix),
    queryFn: () =>
      objectsApi.list({ connectionId: connectionId ?? "", bucket: bucket ?? "", prefix }),
    enabled: Boolean(connectionId && bucket),
  });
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
