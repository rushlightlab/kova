import type {
  AccountRole,
  ConnectionCapabilities,
  IconColor,
  IconKind,
  ProviderKind,
} from "@kova/shared";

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
  mode: "download" | "upload" | "both";
  passwordProtected: boolean;
  expiresAt: number | null;
  maxDownloads: number | null;
  downloadCount: number;
  createdBy: string | null;
  createdAt: number;
}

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
  metadata: Record<string, unknown>;
}

export interface AuditPolicyDto {
  retentionDays: number;
  trackDirectDownloads: boolean;
  webhookUrl: string | null;
}

export interface SearchHitDto {
  connectionId: string;
  bucket: string;
  key: string;
  size: number;
  etag: string | null;
  lastModified: number;
}

export interface ProbeResultDto {
  ok: boolean;
  latencyMs: number;
  capabilities: ConnectionCapabilities;
  discoveredBuckets: string[];
  corsConfigured: boolean | null;
  error?: { code: string; message: string; hint?: string };
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: "include",
      ...init,
      headers: {
        ...(init?.body && !(init.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...init?.headers,
      },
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
  let json: Record<string, unknown> | null = null;
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const rawCode = (json?.code as string | undefined) ?? "";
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
    const issues = Array.isArray(json?.issues) ? (json.issues as Array<{ message?: string }>) : [];
    const issueMessage = issues[0]?.message;

    let message =
      issueMessage ??
      (json?.error as string | undefined) ??
      (json?.message as string | undefined) ??
      (res.status >= 500
        ? "Something went wrong on the server. Please try again."
        : `Request failed (${res.status})`);

    let hint = json?.hint as string | undefined;

    if (/invalid origin/i.test(message)) {
      message = "Sign-in was blocked by origin security check.";
      hint = hint ?? "Verify that KOVA_BASE_URL matches the URL in your browser.";
    }

    throw new ApiError(res.status, code, message, hint);
  }

  return (json ?? {}) as T;
}

export const authApi = {
  setupStatus: () => apiFetch<{ needsSetup: boolean }>("/api/auth/setup-status"),
  providers: () =>
    apiFetch<{
      oidc: { enabled: boolean; name: string; providerId: string };
      passkey: { enabled: boolean };
    }>("/api/auth/providers"),
  me: () => apiFetch<{ user: AuthUserDto }>("/api/auth/me"),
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
};

export const connectionsApi = {
  list: () => apiFetch<{ connections: ConnectionDto[] }>("/api/connections"),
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
  update: (id: string, body: Record<string, unknown>) =>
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
  ) =>
    apiFetch<ProbeResultDto>(`/api/connections/${id}/test`, {
      method: "POST",
      ...(overrides ? { body: JSON.stringify(overrides) } : {}),
    }),
  testDraft: (body: Record<string, unknown>) =>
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
  reindex: (connectionId: string, bucket: string) =>
    apiFetch<{ indexedCount: number; durationMs: number }>(
      `/api/buckets/${encodeURIComponent(connectionId)}/${encodeURIComponent(bucket)}/reindex`,
      { method: "POST" },
    ),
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
      ...(params.prefix ? { prefix: params.prefix } : {}),
      ...(params.continuationToken ? { continuationToken: params.continuationToken } : {}),
      ...(params.refresh ? { refresh: "1" } : {}),
    });
    return apiFetch<ObjectPageDto>(`/api/objects?${qs.toString()}`);
  },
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
};

export const bookmarksApi = {
  list: () => apiFetch<{ bookmarks: BookmarkDto[] }>("/api/bookmarks"),
  create: (body: { connectionId: string; bucket: string; prefix: string; label: string }) =>
    apiFetch<{ bookmark: BookmarkDto }>("/api/bookmarks", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  remove: (id: string) => apiFetch<{ ok: boolean }>(`/api/bookmarks/${id}`, { method: "DELETE" }),
};

export const searchApi = {
  query: (params: { q: string; connectionId?: string; bucket?: string; limit?: number }) => {
    const qs = new URLSearchParams({
      q: params.q,
      ...(params.connectionId ? { connectionId: params.connectionId } : {}),
      ...(params.bucket ? { bucket: params.bucket } : {}),
      ...(params.limit ? { limit: String(params.limit) } : {}),
    });
    return apiFetch<{ hits: SearchHitDto[] }>(`/api/search?${qs.toString()}`);
  },
};

export const usersApi = {
  list: () => apiFetch<{ adminCount: number; users: UserWithScopesDto[] }>("/api/users"),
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
  update: (id: string, body: Record<string, unknown>) =>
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

export const sharesApi = {
  list: () => apiFetch<{ shares: ShareLinkDto[] }>("/api/shares"),
  create: (body: {
    connectionId: string;
    bucket: string;
    prefix: string;
    mode: "download" | "upload" | "both";
    password?: string | null;
    expiresInHours?: number | null;
    maxDownloads?: number | null;
  }) =>
    apiFetch<{ share: { id: string; token: string; url: string } }>("/api/shares", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  revoke: (id: string) => apiFetch<{ ok: boolean }>(`/api/shares/${id}`, { method: "DELETE" }),
};

export const activityApi = {
  list: (params: {
    cursor?: string;
    category?: string;
    window?: string;
    q?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.cursor) qs.set("cursor", params.cursor);
    if (params.category && params.category !== "all") qs.set("category", params.category);
    if (params.window && params.window !== "all") qs.set("window", params.window);
    if (params.q) qs.set("q", params.q);
    if (params.limit) qs.set("limit", String(params.limit));
    return apiFetch<{ items: ActivityLogDto[]; nextCursor: string | null }>(
      `/api/activity?${qs.toString()}`,
    );
  },
  getPolicy: () => apiFetch<{ policy: AuditPolicyDto }>("/api/settings/activity"),
  updatePolicy: (body: AuditPolicyDto) =>
    apiFetch<{ ok: boolean; policy: AuditPolicyDto }>("/api/settings/activity", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
};
