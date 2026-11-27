import { LRUCache } from "lru-cache";

export interface CachedBucketInfo {
  name: string;
  creationDate?: string;
}

export interface PrefixStat {
  size: number;
  count: number;
  lastModified: string | null;
}

export interface CachedObjectPage {
  prefixes: string[];
  prefixStats?: Record<string, PrefixStat>;
  objects: Array<{
    key: string;
    size: number;
    etag: string | null;
    lastModified: string | null;
    storageClass?: string;
  }>;
  nextContinuationToken: string | null;
  isTruncated: boolean;
}

const BUCKETS_TTL_MS = 5 * 60 * 1000; // 5 minutes
const OBJECTS_TTL_MS = 45 * 1000; // 45 seconds

/**
 * In-process LRU cache for S3 control/list calls (no Redis required).
 * Supports instant invalidation on mutations.
 */
export class StorageCache {
  private readonly bucketsCache = new LRUCache<string, CachedBucketInfo[]>({
    max: 500,
    ttl: BUCKETS_TTL_MS,
  });

  private readonly objectsCache = new LRUCache<string, CachedObjectPage>({
    max: 2_000,
    ttl: OBJECTS_TTL_MS,
  });

  getBuckets(connectionId: string): CachedBucketInfo[] | undefined {
    return this.bucketsCache.get(connectionId);
  }

  setBuckets(connectionId: string, buckets: CachedBucketInfo[]): void {
    this.bucketsCache.set(connectionId, buckets);
  }

  private objectPageKey(
    connectionId: string,
    bucket: string,
    prefix: string,
    continuationToken?: string,
  ): string {
    return `${connectionId}::${bucket}::${prefix}::${continuationToken ?? ""}`;
  }

  getObjectPage(
    connectionId: string,
    bucket: string,
    prefix: string,
    continuationToken?: string,
  ): CachedObjectPage | undefined {
    return this.objectsCache.get(
      this.objectPageKey(connectionId, bucket, prefix, continuationToken),
    );
  }

  setObjectPage(
    connectionId: string,
    bucket: string,
    prefix: string,
    page: CachedObjectPage,
    continuationToken?: string,
  ): void {
    this.objectsCache.set(
      this.objectPageKey(connectionId, bucket, prefix, continuationToken),
      page,
    );
  }

  invalidateBuckets(connectionId: string): void {
    this.bucketsCache.delete(connectionId);
  }

  invalidateBucketObjects(connectionId: string, bucket: string, prefix?: string): void {
    if (prefix === undefined) {
      const matchAll = `${connectionId}::${bucket}::`;

      for (const key of this.objectsCache.keys()) {
        if (key.startsWith(matchAll)) {
          this.objectsCache.delete(key);
        }
      }

      return;
    }

    // Invalidate the target prefix AND every ancestor prefix (including root "")
    // so uploading nested folder keys immediately reveals new folders at parent levels.
    const prefixesToClear = new Set<string>([prefix, ""]);
    let cur = prefix.replace(/\/+$/, "");

    while (cur.includes("/")) {
      cur = cur.slice(0, cur.lastIndexOf("/"));
      prefixesToClear.add(`${cur}/`);
    }

    for (const p of prefixesToClear) {
      const matchPrefix = `${connectionId}::${bucket}::${p}::`;

      for (const key of this.objectsCache.keys()) {
        if (key.startsWith(matchPrefix)) {
          this.objectsCache.delete(key);
        }
      }
    }
  }

  invalidateConnection(connectionId: string): void {
    this.bucketsCache.delete(connectionId);
    const connPrefix = `${connectionId}::`;

    for (const key of this.objectsCache.keys()) {
      if (key.startsWith(connPrefix)) {
        this.objectsCache.delete(key);
      }
    }
  }

  clear(): void {
    this.bucketsCache.clear();
    this.objectsCache.clear();
  }
}
