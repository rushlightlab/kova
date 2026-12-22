import type { IconColor, IconKind, ProviderKind } from "@kova/shared/providers";
import type { AccountRole } from "@kova/shared/rbac";
import type { BackupSettings, ConnectionCapabilities } from "@kova/shared/schemas";
import type { ScopePermission } from "@kova/shared/rbac";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface AuthUserDto {
  id: string;
  name: string;
  email: string;
  role: AccountRole;
  mustChangePassword: boolean;
}

export interface ConnectionDto {
  id: string;
  name: string;
  provider: ProviderKind;
  iconKind: IconKind;
  iconValue: string;
  iconColor: IconColor;
  endpoint: string | null;
  region: string;
  forcePathStyle: boolean;
  proxyMode: boolean;
  publicBaseUrl: string | null;
  allowedBuckets: string[] | null;
  capabilities: ConnectionCapabilities | null;
  lastTestedAt: number | null;
  health?: ConnectionHealthDto | null;
  accessKeyPreview: string;
  createdAt: number;
  updatedAt: number;
}

export interface BucketDto {
  name: string;
  creationDate?: string;
}

export interface ObjectItemDto {
  key: string;
  size: number;
  etag: string | null;
  lastModified: string | null;
  storageClass?: string;
}

export interface PrefixStatDto {
  size: number;
  count: number;
  lastModified: string | null;
}

export interface ObjectPageDto {
  prefixes: string[];
  prefixStats?: Record<string, PrefixStatDto>;
  objects: ObjectItemDto[];
  nextContinuationToken: string | null;
  isTruncated: boolean;
}

export interface BookmarkDto {
  id: string;
  userId: string;
  connectionId: string;
  bucket: string;
  prefix: string;
  label: string;
  /** Sidebar order (the list API already returns pins sorted). */
  position: number;
}

export interface ObjectHeadDto {
  key: string;
  size: number;
  contentType: string;
  etag: string | null;
  lastModified: string | null;
  cacheControl: string;
  contentDisposition: string;
  storageClass: string | null;
  metadata: Record<string, string>;
}

export interface BucketIndexStatusDto {
  indexedCount: number;
  lastIndexedAt: number | null;
}

export interface UserWithScopesDto {
  id: string;
  name: string;
  email: string;
  role: AccountRole;
  mustChangePassword: boolean;
  disabled?: boolean;
  createdAt: string;
  scopes: Array<{
    id: string;
    connectionId: string;
    bucket: string | null;
    prefix: string | null;
    permissions: string[];
    preset: string;
  }>;
}

export interface SessionDto {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  isCurrent: boolean;
}

export interface ShareLinkDto {
  id: string;
  token: string;
  url: string;
  connectionId: string;
  bucket: string;
  prefix: string;
  targetKind?: "object" | "folder";
  mode: "download" | "upload" | "both";
  passwordProtected: boolean;
  expiresAt: number | null;
  maxDownloads: number | null;
  downloadCount: number;
  /** Upload limits for upload/both links (bytes; extensions without dots). */
  maxFileSize?: number | null;
  allowedExtensions?: string[] | null;
  createdBy: string | null;
  createdAt: number;
}

export interface PasskeyDto {
  id: string;
  name: string | null;
  deviceType: string;
  createdAt: string | null;
}

export type ActivityMetadataValue = string | number | boolean | null | string[];

export type ActivityMetadataDto = Record<string, ActivityMetadataValue>;

export interface ActivityLogDto {
  id: string;
  createdAt: number;
  category: string;
  action: string;
  status: "ok" | "failed";
  actorType: string;
  actorName: string;
  actorEmail: string | null;
  connectionName: string | null;
  bucket: string | null;
  key: string | null;
  ipAddress: string | null;
  metadata: ActivityMetadataDto;
}

export interface AuditPolicyDto {
  retentionDays: number;
  trackDirectDownloads: boolean;
  webhookUrl: string | null;
  webhookConfigured?: boolean;
}

export interface SearchHitDto {
  connectionId: string;
  bucket: string;
  key: string;
  size: number;
  etag: string | null;
  lastModified: number;
}

export interface ConnectionHealthDto {
  ok: boolean;
  corsConfigured: boolean | null;
  errorCode: string | null;
  errorMessage: string | null;
  latencyMs: number;
}

export interface CorsRuleDto {
  AllowedHeaders?: string[];
  AllowedMethods?: string[];
  AllowedOrigins?: string[];
  ExposeHeaders?: string[];
  MaxAgeSeconds?: number;
}

export interface ProbeResultDto {
  ok: boolean;
  latencyMs: number;
  capabilities: ConnectionCapabilities;
  discoveredBuckets: string[];
  corsConfigured: boolean | null;
  error?: { code: string; message: string; hint?: string };
  /** Origin (KOVA_BASE_URL) the recommended CORS rule allows. */
  corsOrigin?: string;
  recommendedCors?: CorsRuleDto[];
}

interface ApiErrorPayload {
  code?: string;
  error?: string;
  message?: string;
  hint?: string;
  issues?: Array<{ message?: string }>;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;

  const headers = new Headers(init?.headers);

  if (init?.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  try {
    res = await fetch(path, {
      credentials: "include",
      ...init,
      headers,
    });
  } catch {
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "Cannot reach the Kova server.",
      "Check your connection or verify that the Kova server is running.",
    );
  }

  // Handle Vite proxy / reverse-proxy 502-504 (server restarting or unreachable)
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    throw new ApiError(
      res.status,
      "SERVICE_UNAVAILABLE",
      "Kova server is starting or temporarily unavailable.",
      "Wait a moment and try again.",
    );
  }

  const text = await res.text();
  let json: ApiErrorPayload | null = null;

  try {
    // SAFETY: Kova API responses are JSON objects; error fields are optional and guarded below.
    json = text ? (JSON.parse(text) as ApiErrorPayload) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const rawCode = json?.code ?? "";

    const code =
      rawCode ||
      (res.status === 401
        ? "UNAUTHORIZED"
        : res.status === 403
          ? "FORBIDDEN"
          : res.status === 429
            ? "RATE_LIMITED"
            : res.status >= 500
              ? "INTERNAL_ERROR"
              : "API_ERROR");

    // Extract first Zod field validation message if available
    const issues = Array.isArray(json?.issues) ? json.issues : [];
    const issueMessage = issues[0]?.message;

    let message =
      issueMessage ??
      json?.error ??
      json?.message ??
      (res.status >= 500
        ? "Something went wrong on the server. Please try again."
        : `Request failed (${res.status})`);

    let hint = json?.hint;

    if (/invalid origin/i.test(message)) {
      message = "Sign-in was blocked by origin security check.";
      hint = hint ?? "Verify that KOVA_BASE_URL matches the URL in your browser.";
    }

    throw new ApiError(res.status, code, message, hint);
  }

  // SAFETY: Callers specify the typed response contract for their Kova API endpoint.
  return (json ?? {}) as T;
}

export const authApi = {
  setupStatus: () => apiFetch<{ needsSetup: boolean }>("/api/auth/setup-status"),
  providers: () =>
    apiFetch<{
      oidc: { enabled: boolean; name: string; providerId: string };
      passkey: { enabled: boolean };
    }>("/api/auth/providers"),
  me: () =>
    apiFetch<{
      user: AuthUserDto;
      /** Server upload tuning: KOVA_MAX_UPLOAD_CONCURRENCY and the proxied multipart part cap */
      uploads?: { maxConcurrency: number; proxyPartMaxBytes: number };
    }>("/api/auth/me"),
  setup: (body: { name: string; email: string; password: string }) =>
    apiFetch<{ user: AuthUserDto }>("/api/auth/setup", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  signInEmail: (body: { email: string; password: string }) =>
    apiFetch<{ user: AuthUserDto }>("/api/auth/sign-in/email", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  signOut: () =>
    apiFetch<{ success: boolean }>("/api/auth/sign-out", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  changePassword: (body: {
    currentPassword: string;
    newPassword: string;
    revokeOtherSessions: boolean;
    revokePasskeys?: boolean;
  }) =>
    apiFetch<{ ok: boolean; mustChangePassword: boolean }>("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  sessions: () => apiFetch<{ sessions: SessionDto[] }>("/api/auth/sessions"),
  revokeSession: (sessionId: string) =>
    apiFetch<{ ok: boolean }>(`/api/auth/sessions/${sessionId}`, {
      method: "DELETE",
    }),
  /** Signs out every session of the current user except this one. */
  revokeOtherSessions: () =>
    apiFetch<{ ok: boolean; revoked: number }>("/api/auth/sessions/revoke-others", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  passkeys: () => apiFetch<{ passkeys: PasskeyDto[] }>("/api/auth/passkeys"),
  revokePasskey: (passkeyId: string) =>
    apiFetch<{ ok: boolean }>(`/api/auth/passkeys/${passkeyId}`, {
      method: "DELETE",
    }),
};

export interface TablePaginationDto {
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
}

export interface ConnectionListParams {
  page?: number;
  pageSize?: number;
  q?: string;
  sortBy?: string;
  sortDir?: "asc" | "desc";
  provider?: string;
  mode?: string;
}

export const connectionsApi = {
  list: (params?: ConnectionListParams) => {
    const qs = new URLSearchParams();

    if (params?.page) qs.set("page", String(params.page));

    if (params?.pageSize) qs.set("pageSize", String(params.pageSize));

    if (params?.q) qs.set("q", params.q);

    if (params?.sortBy) qs.set("sortBy", params.sortBy);

    if (params?.sortDir) qs.set("sortDir", params.sortDir);

    if (params?.provider) qs.set("provider", params.provider);

    if (params?.mode) qs.set("mode", params.mode);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";

    return apiFetch<{ connections: ConnectionDto[]; pagination?: TablePaginationDto }>(
      `/api/connections${suffix}`,
    );
  },
  create: (body: {
    name: string;
    provider: ProviderKind;
    iconKind?: IconKind;
    iconValue?: string;
    iconColor?: IconColor;
    endpoint?: string | null;
    region: string;
    forcePathStyle: boolean;
    proxyMode: boolean;
    publicBaseUrl?: string | null;
    allowedBuckets?: string[] | null;
    accessKeyId: string;
    secretAccessKey: string;
  }) =>
    apiFetch<{ connection: ConnectionDto }>("/api/connections", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  update: (
    id: string,
    body: {
      name?: string;
      provider?: ProviderKind;
      iconKind?: string;
      iconValue?: string | null;
      iconColor?: string | null;
      endpoint?: string | null;
      region?: string;
      forcePathStyle?: boolean;
      proxyMode?: boolean;
      publicBaseUrl?: string | null;
      allowedBuckets?: string[] | null;
      accessKeyId?: string;
      secretAccessKey?: string;
    },
  ) =>
    apiFetch<{ connection: ConnectionDto }>(`/api/connections/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  remove: (id: string) => apiFetch<{ ok: boolean }>(`/api/connections/${id}`, { method: "DELETE" }),
  test: (
    id: string,
    overrides?: {
      endpoint?: string | null;
      region?: string;
      forcePathStyle?: boolean;
      allowedBuckets?: string[] | null;
    },
  ) => {
    const reqInit: RequestInit = { method: "POST" };

    if (overrides) {
      reqInit.body = JSON.stringify(overrides);
    }

    return apiFetch<ProbeResultDto>(`/api/connections/${id}/test`, reqInit);
  },
  applyCors: (connectionId: string, bucket: string) =>
    apiFetch<{ ok: boolean; rules: CorsRuleDto[] }>(
      `/api/buckets/${encodeURIComponent(connectionId)}/${encodeURIComponent(bucket)}/cors`,
      { method: "PUT", body: JSON.stringify({}) },
    ),
  testDraft: (body: {
    name?: string;
    provider: ProviderKind;
    endpoint?: string | null;
    region?: string;
    forcePathStyle?: boolean;
    proxyMode?: boolean;
    allowedBuckets?: string[] | null;
    accessKeyId: string;
    secretAccessKey: string;
  }) =>
    apiFetch<ProbeResultDto>("/api/connections/test-draft", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  uploadIcon: (id: string, file: Blob) => {
    const form = new FormData();
    form.append("file", file, "icon.webp");

    return apiFetch<{ ok: boolean; hash: string; url: string }>(`/api/connections/${id}/icon`, {
      method: "PUT",
      body: form,
    });
  },
};

export const bucketsApi = {
  list: (connectionId: string, refresh = false) =>
    apiFetch<{ buckets: BucketDto[] }>(
      `/api/buckets?connectionId=${encodeURIComponent(connectionId)}${refresh ? "&refresh=1" : ""}`,
    ),
  create: (body: { connectionId: string; bucket: string; configureCors: boolean }) =>
    apiFetch<{ bucket: string; corsApplied: boolean; corsWarning?: string }>("/api/buckets", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  indexStatus: (connectionId: string, bucket: string) =>
    apiFetch<BucketIndexStatusDto>(
      `/api/buckets/${encodeURIComponent(connectionId)}/${encodeURIComponent(bucket)}/index-status`,
    ),
  startReindex: (connectionId: string, bucket: string) =>
    apiFetch<{ job: JobDto }>(
      `/api/buckets/${encodeURIComponent(connectionId)}/${encodeURIComponent(bucket)}/reindex`,
      { method: "POST" },
    ),
  /** Starts a background reindex job and resolves when it finishes. */
  reindex: async (connectionId: string, bucket: string) => {
    const { job } = await bucketsApi.startReindex(connectionId, bucket);
    const finished = await jobsApi.waitFor(job.id);

    if (finished.status !== "succeeded") {
      throw new ApiError(409, "JOB_FAILED", finished.error ?? `Reindex ${finished.status}`);
    }

    return {
      indexedCount: Number(finished.result?.["indexedCount"] ?? 0),
      durationMs: Number(finished.result?.["durationMs"] ?? 0),
      job: finished,
    };
  },
};

export const objectsApi = {
  list: (params: {
    connectionId: string;
    bucket: string;
    prefix?: string;
    continuationToken?: string;
    refresh?: boolean;
  }) => {
    const qs = new URLSearchParams({
      connectionId: params.connectionId,
      bucket: params.bucket,
    });

    if (params.prefix) qs.set("prefix", params.prefix);

    if (params.continuationToken) qs.set("continuationToken", params.continuationToken);

    if (params.refresh) qs.set("refresh", "1");

    return apiFetch<ObjectPageDto>(`/api/objects?${qs.toString()}`);
  },
  listRecursive: (params: {
    connectionId: string;
    bucket: string;
    prefix?: string;
    continuationToken?: string;
    signal?: AbortSignal;
  }) => {
    const qs = new URLSearchParams({
      connectionId: params.connectionId,
      bucket: params.bucket,
    });

    if (params.prefix) qs.set("prefix", params.prefix);

    if (params.continuationToken) qs.set("continuationToken", params.continuationToken);

    return apiFetch<{
      objects: ObjectItemDto[];
      nextContinuationToken: string | null;
      isTruncated: boolean;
    }>(`/api/objects/recursive?${qs.toString()}`, { signal: params.signal });
  },
  presignGetBatch: (
    body: {
      connectionId: string;
      bucket: string;
      keys: string[];
      expiresIn?: number;
    },
    signal?: AbortSignal,
  ) =>
    apiFetch<{ urls: Array<{ key: string; url: string }>; expiresIn: number }>(
      "/api/objects/presign-get-batch",
      {
        method: "POST",
        body: JSON.stringify(body),
        signal,
      },
    ),
  presignGet: (body: {
    connectionId: string;
    bucket: string;
    key: string;
    download?: boolean;
    expiresIn?: number;
  }) =>
    apiFetch<{ url: string; expiresIn: number }>("/api/objects/presign-get", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  presignPut: (body: { connectionId: string; bucket: string; key: string; contentType: string }) =>
    apiFetch<{ url: string; key: string; proxyMode: boolean }>("/api/objects/presign-put", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  confirm: (body: {
    connectionId: string;
    bucket: string;
    key: string;
    size: number;
    etag?: string | null;
  }) =>
    apiFetch<{ ok: boolean }>("/api/objects/confirm", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  createFolder: (body: { connectionId: string; bucket: string; prefix: string }) =>
    apiFetch<{ ok: boolean; key: string }>("/api/objects/folder", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  rename: (body: { connectionId: string; bucket: string; sourceKey: string; destKey: string }) =>
    apiFetch<{ ok: boolean; key: string }>("/api/objects/rename", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  remove: (body: { connectionId: string; bucket: string; keys?: string[]; prefixes?: string[] }) =>
    apiFetch<{
      deleted: number;
      failed: number;
      errors: Array<{ key: string; message: string }>;
      failedKeys?: string[];
    }>("/api/objects/delete", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  head: (connectionId: string, bucket: string, key: string) => {
    const qs = new URLSearchParams({ connectionId, bucket, key });

    return apiFetch<ObjectHeadDto>(`/api/objects/head?${qs.toString()}`);
  },
  saveContent: (body: {
    connectionId: string;
    bucket: string;
    key: string;
    content: string;
    contentType: string;
    ifMatch?: string | null;
  }) =>
    apiFetch<{ ok: boolean; etag: string | null; size: number }>("/api/objects/content", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  updateMetadata: (body: {
    connectionId: string;
    bucket: string;
    key: string;
    contentType: string;
    cacheControl?: string;
    contentDisposition?: string;
    metadata: Record<string, string>;
  }) =>
    apiFetch<{ ok: boolean }>("/api/objects/metadata", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
};

export const multipartApi = {
  create: (body: { connectionId: string; bucket: string; key: string; contentType: string }) =>
    apiFetch<{ uploadId: string; key: string }>("/api/multipart/create", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  presignPart: (body: {
    connectionId: string;
    bucket: string;
    key: string;
    uploadId: string;
    partNumber: number;
  }) =>
    apiFetch<{ url: string; partNumber: number }>("/api/multipart/presign-part", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  complete: (body: {
    connectionId: string;
    bucket: string;
    key: string;
    uploadId: string;
    size: number;
    parts: Array<{ partNumber: number; etag: string }>;
  }) =>
    apiFetch<{ ok: boolean; etag: string | null; key: string }>("/api/multipart/complete", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  abort: (body: { connectionId: string; bucket: string; key: string; uploadId: string }) =>
    apiFetch<{ ok: boolean }>("/api/multipart/abort", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** Proxy-mode connections: stream one part through Kova (max `uploads.proxyPartMaxBytes`). */
  proxyPart: (
    target: {
      connectionId: string;
      bucket: string;
      key: string;
      uploadId: string;
      partNumber: number;
    },
    part: Blob,
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams({
      connectionId: target.connectionId,
      bucket: target.bucket,
      key: target.key,
      uploadId: target.uploadId,
      partNumber: String(target.partNumber),
    });

    return apiFetch<{ partNumber: number; etag: string }>(`/api/multipart/proxy-part?${qs}`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: part,
      signal,
    });
  },
};

export const bookmarksApi = {
  list: () => apiFetch<{ bookmarks: BookmarkDto[] }>("/api/bookmarks"),
  create: (body: { connectionId: string; bucket: string; prefix: string; label: string }) =>
    apiFetch<{ bookmark: BookmarkDto }>("/api/bookmarks", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  update: (id: string, body: { label: string }) =>
    apiFetch<{ bookmark: BookmarkDto }>(`/api/bookmarks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  remove: (id: string) => apiFetch<{ ok: boolean }>(`/api/bookmarks/${id}`, { method: "DELETE" }),
  /** Saves the sidebar order; `ids` lists every pin top to bottom. */
  reorder: (ids: string[]) =>
    apiFetch<{ bookmarks: BookmarkDto[] }>("/api/bookmarks/order", {
      method: "PUT",
      body: JSON.stringify({ ids }),
    }),
};

export interface BucketIndexSummaryDto {
  connectionId: string;
  connectionName: string;
  provider: string;
  bucket: string;
  indexedCount: number;
  totalSize: number;
  lastIndexedAt: number | null;
  canManage?: boolean;
}

export interface SearchIndexListParams {
  page?: number;
  pageSize?: number;
  q?: string;
  sortBy?: string;
  sortDir?: "asc" | "desc";
  provider?: string;
}

export const searchApi = {
  query: (params: { q: string; connectionId?: string; bucket?: string; limit?: number }) => {
    const qs = new URLSearchParams({ q: params.q });

    if (params.connectionId) qs.set("connectionId", params.connectionId);

    if (params.bucket) qs.set("bucket", params.bucket);

    if (params.limit) qs.set("limit", String(params.limit));

    return apiFetch<{ hits: SearchHitDto[] }>(`/api/search?${qs.toString()}`);
  },
  listIndexes: (params?: SearchIndexListParams) => {
    const qs = new URLSearchParams();

    if (params?.page) qs.set("page", String(params.page));

    if (params?.pageSize) qs.set("pageSize", String(params.pageSize));

    if (params?.q) qs.set("q", params.q);

    if (params?.sortBy) qs.set("sortBy", params.sortBy);

    if (params?.sortDir) qs.set("sortDir", params.sortDir);

    if (params?.provider) qs.set("provider", params.provider);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";

    return apiFetch<{
      indexes: BucketIndexSummaryDto[];
      summary: { totalBuckets: number; totalObjects: number; totalSize: number };
      pagination: TablePaginationDto;
    }>(`/api/search/indexes${suffix}`);
  },
  clearIndex: (connectionId: string, bucket: string) =>
    apiFetch<{ ok: boolean; cleared: number }>(
      `/api/search/indexes/${encodeURIComponent(connectionId)}/${encodeURIComponent(bucket)}`,
      { method: "DELETE" },
    ),
};

export interface UserListParams {
  page?: number;
  pageSize?: number;
  q?: string;
  sortBy?: string;
  sortDir?: "asc" | "desc";
  role?: string;
  status?: string;
}

export const usersApi = {
  list: (params?: UserListParams) => {
    const qs = new URLSearchParams();

    if (params?.page) qs.set("page", String(params.page));

    if (params?.pageSize) qs.set("pageSize", String(params.pageSize));

    if (params?.q) qs.set("q", params.q);

    if (params?.sortBy) qs.set("sortBy", params.sortBy);

    if (params?.sortDir) qs.set("sortDir", params.sortDir);

    if (params?.role) qs.set("role", params.role);

    if (params?.status) qs.set("status", params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";

    return apiFetch<{
      adminCount: number;
      totalUsers?: number;
      users: UserWithScopesDto[];
      pagination?: TablePaginationDto;
    }>(`/api/users${suffix}`);
  },
  create: (body: {
    name: string;
    email: string;
    role: AccountRole;
    password: string;
    mustChangePassword: boolean;
    scopes: Array<{
      connectionId: string;
      bucket: string | null;
      prefix: string | null;
      permissions: string[];
    }>;
  }) =>
    apiFetch<{ user: AuthUserDto }>("/api/users", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  update: (
    id: string,
    body: {
      name?: string;
      role?: AccountRole;
      scopes?: Array<{
        connectionId: string;
        bucket: string | null;
        prefix: string | null;
        permissions: string[];
      }>;
    },
  ) =>
    apiFetch<{ ok: boolean }>(`/api/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  resetPassword: (
    id: string,
    body: { password: string; mustChangePassword: boolean; revokeSessions: boolean },
  ) =>
    apiFetch<{ ok: boolean }>(`/api/users/${id}/reset-password`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  remove: (id: string) => apiFetch<{ ok: boolean }>(`/api/users/${id}`, { method: "DELETE" }),
};

export interface ShareListParams {
  page?: number;
  pageSize?: number;
  q?: string;
  sortBy?: string;
  sortDir?: "asc" | "desc";
  mode?: string;
  protection?: string;
  status?: string;
}

export const sharesApi = {
  list: (params?: ShareListParams) => {
    const qs = new URLSearchParams();

    if (params?.page) qs.set("page", String(params.page));

    if (params?.pageSize) qs.set("pageSize", String(params.pageSize));

    if (params?.q) qs.set("q", params.q);

    if (params?.sortBy) qs.set("sortBy", params.sortBy);

    if (params?.sortDir) qs.set("sortDir", params.sortDir);

    if (params?.mode) qs.set("mode", params.mode);

    if (params?.protection) qs.set("protection", params.protection);

    if (params?.status) qs.set("status", params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";

    return apiFetch<{ shares: ShareLinkDto[]; pagination?: TablePaginationDto }>(
      `/api/shares${suffix}`,
    );
  },
  create: (body: {
    connectionId: string;
    bucket: string;
    prefix: string;
    targetKind?: "object" | "folder";
    mode: "download" | "upload" | "both";
    password?: string | null;
    expiresInHours?: number | null;
    maxDownloads?: number | null;
    maxFileSize?: number | null;
    allowedExtensions?: string[] | null;
  }) =>
    apiFetch<{
      share: {
        id: string;
        token: string;
        url: string;
        targetKind?: "object" | "folder";
        mode: "download" | "upload" | "both";
        passwordProtected: boolean;
        expiresAt: number | null;
        maxDownloads: number | null;
      };
    }>("/api/shares", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  update: (
    id: string,
    body: {
      mode?: "download" | "upload" | "both";
      password?: string | null;
      expiresInHours?: number | null;
      maxDownloads?: number | null;
      maxFileSize?: number | null;
      allowedExtensions?: string[] | null;
    },
  ) =>
    apiFetch<{
      share: ShareLinkDto;
    }>(`/api/shares/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  revoke: (id: string) => apiFetch<{ ok: boolean }>(`/api/shares/${id}`, { method: "DELETE" }),
};

export const activityApi = {
  list: (params: {
    page?: number;
    pageSize?: number;
    sortBy?: string;
    sortDir?: "asc" | "desc";
    cursor?: string;
    action?: string;
    category?: string;
    status?: string;
    window?: string;
    q?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();

    if (params.page) qs.set("page", String(params.page));

    if (params.pageSize) qs.set("pageSize", String(params.pageSize));

    if (params.sortBy) qs.set("sortBy", params.sortBy);

    if (params.sortDir) qs.set("sortDir", params.sortDir);

    if (params.cursor) qs.set("cursor", params.cursor);

    if (params.action) qs.set("action", params.action);

    if (params.category && params.category !== "all") qs.set("category", params.category);

    if (params.status) qs.set("status", params.status);

    if (params.window && params.window !== "all") qs.set("window", params.window);

    if (params.q) qs.set("q", params.q);

    if (params.limit) qs.set("limit", String(params.limit));

    return apiFetch<{
      items: ActivityLogDto[];
      nextCursor: string | null;
      pagination?: TablePaginationDto;
      availableActions?: string[];
    }>(`/api/activity?${qs.toString()}`);
  },
  getPolicy: () => apiFetch<{ policy: AuditPolicyDto }>("/api/settings/activity"),
  updatePolicy: (body: AuditPolicyDto) =>
    apiFetch<{ ok: boolean; policy: AuditPolicyDto }>("/api/settings/activity", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
};

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JobStatusDto = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface JobDto {
  id: string;
  type: string;
  status: JobStatusDto;
  lockKey: string | null;
  progressCurrent: number;
  progressTotal: number | null;
  params: Record<string, JsonValue>;
  result: Record<string, JsonValue> | null;
  error: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  updatedAt: number;
  cancelRequested: boolean;
}

export function isJobFinished(job: Pick<JobDto, "status">): boolean {
  return job.status === "succeeded" || job.status === "failed" || job.status === "cancelled";
}

export interface JobListParams {
  /** CSV of statuses, e.g. `queued,running`. */
  status?: string;
  /** CSV of job types, e.g. `prefix-delete,prefix-move`. */
  type?: string;
  /** Newest-N mode (no pagination); ignored when `page`/`pageSize` are set. */
  limit?: number;
  page?: number;
  pageSize?: number;
  q?: string;
  sortBy?: string;
  sortDir?: "asc" | "desc";
}

export const jobsApi = {
  list: (params?: JobListParams) => {
    const qs = new URLSearchParams();

    if (params?.status) qs.set("status", params.status);

    if (params?.type) qs.set("type", params.type);

    if (params?.limit) qs.set("limit", String(params.limit));

    if (params?.page) qs.set("page", String(params.page));

    if (params?.pageSize) qs.set("pageSize", String(params.pageSize));

    if (params?.q) qs.set("q", params.q);

    if (params?.sortBy) qs.set("sortBy", params.sortBy);

    if (params?.sortDir) qs.set("sortDir", params.sortDir);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";

    return apiFetch<{
      jobs: JobDto[];
      active: number;
      queued: number;
      /** Present when called with `page`/`pageSize`. */
      pagination?: TablePaginationDto;
    }>(`/api/jobs${suffix}`);
  },
  get: (id: string) => apiFetch<{ job: JobDto }>(`/api/jobs/${encodeURIComponent(id)}`),
  cancel: (id: string) =>
    apiFetch<{ job: JobDto }>(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  /** Polls a job until it succeeds, fails or is cancelled. */
  waitFor: async (id: string, intervalMs = 750): Promise<JobDto> => {
    for (;;) {
      const { job } = await jobsApi.get(id);

      if (isJobFinished(job)) return job;

      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  },
};

/** Object count/bytes under folders; `truncated` means "at least `objects`". */
export interface PrefixPreviewDto {
  objects: number;
  bytes: number;
  truncated: boolean;
  limit: number;
}

export type FolderMoveConflictDto = "skip" | "overwrite";

export type CopyModeDto = "skip-existing" | "overwrite" | "newer-or-different";

/** Copy files/folders (relative to `sourceBase`) to a bucket on any connection. */
export interface CopyRequestDto {
  sourceConnectionId: string;
  sourceBucket: string;
  sourceBase: string;
  keys: string[];
  prefixes: string[];
  destConnectionId: string;
  destBucket: string;
  destPrefix: string;
  mode: CopyModeDto;
  estimatedTotal?: number | null;
}

export interface CopyPlanTotalsDto {
  objects: number;
  bytes: number;
}

export interface CopyPlanDto {
  copy: CopyPlanTotalsDto;
  /** Part of `copy` that replaces existing objects. */
  overwrite: CopyPlanTotalsDto;
  skip: CopyPlanTotalsDto;
  scanned: number;
  truncated: boolean;
}

/** Existing target: skip that file, stop before renaming anything, or replace it. */
export type BulkRenameConflictDto = "skip" | "fail" | "overwrite";

/** Long-running object operations that run as background jobs. */
export const objectJobsApi = {
  preview: (body: { connectionId: string; bucket: string; prefixes: string[] }) =>
    apiFetch<PrefixPreviewDto>("/api/object-jobs/preview", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteFolders: (body: {
    connectionId: string;
    bucket: string;
    prefixes: string[];
    keys?: string[];
    estimatedTotal?: number | null;
  }) =>
    apiFetch<{ job: JobDto }>("/api/object-jobs/delete", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  moveFolders: (body: {
    connectionId: string;
    sourceBucket: string;
    destBucket: string;
    moves: Array<{ from: string; to: string }>;
    onConflict?: FolderMoveConflictDto;
    estimatedTotal?: number | null;
  }) =>
    apiFetch<{ job: JobDto }>("/api/object-jobs/move", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** Every file under folders (capped at `limit`), for bulk renaming folder contents. */
  listFiles: (body: { connectionId: string; bucket: string; prefixes: string[] }) =>
    apiFetch<{
      objects: Array<{ key: string; size: number; lastModified: string | null }>;
      truncated: boolean;
      limit: number;
    }>("/api/object-jobs/list", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  bulkRename: (body: {
    connectionId: string;
    bucket: string;
    items: Array<{ sourceKey: string; destKey: string }>;
    onConflict: BulkRenameConflictDto;
  }) =>
    apiFetch<{ job: JobDto }>("/api/object-jobs/rename", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** Dry run: what a copy would copy, overwrite and skip (scans a capped number of objects). */
  copyPlan: (body: CopyRequestDto) =>
    apiFetch<{ plan: CopyPlanDto; limit: number }>("/api/object-jobs/copy/plan", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  copy: (body: CopyRequestDto) =>
    apiFetch<{ job: JobDto }>("/api/object-jobs/copy", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};

export const userAccessApi = {
  disable: (id: string) =>
    apiFetch<{ ok: boolean; revokedSessions: number }>(
      `/api/users/${encodeURIComponent(id)}/disable`,
      { method: "POST" },
    ),
  enable: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/users/${encodeURIComponent(id)}/enable`, { method: "POST" }),
  sessions: (id: string) =>
    apiFetch<{ sessions: SessionDto[] }>(`/api/users/${encodeURIComponent(id)}/sessions`),
  /** Pass `"all"` as sessionId to sign the user out everywhere. */
  revokeSession: (id: string, sessionId: string) =>
    apiFetch<{ ok: boolean; revoked: number }>(
      `/api/users/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
    ),
};

export interface BackupFileDto {
  name: string;
  size: number;
  createdAt: number;
}

export interface BackupOverviewDto {
  supported: boolean;
  reason: string | null;
  directory: string | null;
  settings: BackupSettings;
  backups: BackupFileDto[];
  latest: BackupFileDto | null;
  lastJob: JobDto | null;
  nextScheduledAt: number | null;
}

export interface WebhookStatsDto {
  queueDepth: number;
  sent: number;
  retried: number;
  dropped: number;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastError: { message: string; status: number | null; at: number } | null;
  since: number;
}

export interface MultipartBucketSummaryDto {
  connectionId: string;
  connectionName: string;
  bucket: string;
  count: number;
  olderCount: number;
  totalSize: number;
  sizeComplete: boolean;
  error: string | null;
}

export const LATEST_BACKUP_DOWNLOAD_URL = "/api/system/backups/latest/download";

export const systemApi = {
  backups: () => apiFetch<BackupOverviewDto>("/api/system/backups"),
  saveBackupSettings: (body: BackupSettings) =>
    apiFetch<{ settings: BackupSettings }>("/api/system/backups/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  backupNow: () => apiFetch<{ job: JobDto }>("/api/system/backups", { method: "POST" }),
  storage: () =>
    apiFetch<{ expiredShares: number; multipartDefaultHours: number }>("/api/system/storage"),
  purgeExpiredShares: () =>
    apiFetch<{ purged: number }>("/api/system/storage/shares/purge", { method: "POST" }),
  scanMultipart: (olderThanHours: number) =>
    apiFetch<{ olderThanHours: number; buckets: MultipartBucketSummaryDto[]; truncated: boolean }>(
      `/api/system/storage/multipart?olderThanHours=${encodeURIComponent(String(olderThanHours))}`,
    ),
  cleanupMultipart: (connectionId: string, bucket: string, olderThanHours: number) =>
    apiFetch<{ aborted: number; failed: number }>(
      `/api/buckets/${encodeURIComponent(connectionId)}/${encodeURIComponent(bucket)}/cleanup-multipart`,
      { method: "POST", body: JSON.stringify({ olderThanHours }) },
    ),
  webhook: () =>
    apiFetch<{ configured: boolean; url: string | null; stats: WebhookStatsDto | null }>(
      "/api/settings/activity/webhook",
    ),
  testWebhook: (url?: string) =>
    apiFetch<{ ok: boolean; status: number | null; error: string | null; durationMs: number }>(
      "/api/settings/activity/webhook/test",
      { method: "POST", body: JSON.stringify(url ? { url } : {}) },
    ),
};

export interface EffectivePermissionsDto {
  role: AccountRole;
  permissions: ScopePermission[];
}

export const permissionsApi = {
  get: (params: { connectionId: string; bucket?: string | null; prefix?: string }) => {
    const qs = new URLSearchParams({ connectionId: params.connectionId });

    if (params.bucket) qs.set("bucket", params.bucket);

    if (params.prefix) qs.set("prefix", params.prefix);

    return apiFetch<EffectivePermissionsDto>(`/api/permissions?${qs.toString()}`);
  },
};
