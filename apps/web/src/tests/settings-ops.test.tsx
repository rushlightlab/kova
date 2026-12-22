import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectionHealthState,
  ConnectionTestChecks,
  formatConnectionLocation,
} from "@/components/settings/connection-checks";
import { describeJob } from "@/components/settings/jobs-table";
import { SystemPanel } from "@/components/settings/system-panel";
import { UserSessionsDialog } from "@/components/settings/users-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  activityApi,
  connectionsApi,
  type ProbeResultDto,
  jobsApi,
  systemApi,
  userAccessApi,
  type JobDto,
  type UserWithScopesDto,
} from "@/lib/api";

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
}

const member: UserWithScopesDto = {
  id: "user_1",
  name: "Sam",
  email: "sam@example.com",
  role: "member",
  mustChangePassword: false,
  disabled: false,
  createdAt: new Date(0).toISOString(),
  scopes: [],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Users panel session management", () => {
  it("lists a user's sessions and signs them out everywhere", async () => {
    vi.spyOn(userAccessApi, "sessions").mockResolvedValue({
      sessions: [
        {
          id: "sess_1",
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
          expiresAt: new Date(0).toISOString(),
          ipAddress: "203.0.113.4",
          userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
          isCurrent: false,
        },
      ],
    });

    const revokeSpy = vi
      .spyOn(userAccessApi, "revokeSession")
      .mockResolvedValue({ ok: true, revoked: 1 });

    renderWithClient(<UserSessionsDialog user={member} onClose={() => {}} />);

    expect(await screen.findByText("203.0.113.4")).toBeInTheDocument();
    expect(screen.getByText(/Firefox on Linux/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith("user_1", "all"));
  });

  it("revokes a single session", async () => {
    vi.spyOn(userAccessApi, "sessions").mockResolvedValue({
      sessions: [
        {
          id: "sess_9",
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
          expiresAt: new Date(0).toISOString(),
          ipAddress: null,
          userAgent: null,
          isCurrent: false,
        },
      ],
    });

    const revokeSpy = vi
      .spyOn(userAccessApi, "revokeSession")
      .mockResolvedValue({ ok: true, revoked: 1 });

    renderWithClient(<UserSessionsDialog user={member} onClose={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Sign out session" }));

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith("user_1", "sess_9"));
  });
});

function makeJob(overrides: Partial<JobDto>): JobDto {
  return {
    id: "job_1",
    type: "bucket.reindex",
    status: "running",
    lockKey: null,
    progressCurrent: 48210,
    progressTotal: 120000,
    params: { connectionId: "c1", bucket: "kova", connectionName: "prod-r2" },
    result: null,
    error: null,
    createdBy: "u1",
    createdByName: "Abraham",
    createdAt: Date.now() - 60_000,
    startedAt: Date.now() - 60_000,
    finishedAt: null,
    updatedAt: Date.now(),
    cancelRequested: false,
    ...overrides,
  };
}

function mockSystemApis(jobs: JobDto[]) {
  vi.spyOn(jobsApi, "list").mockResolvedValue({ jobs, active: 1, queued: 0 });
  vi.spyOn(connectionsApi, "list").mockResolvedValue({ connections: [] });
  vi.spyOn(activityApi, "getPolicy").mockResolvedValue({
    policy: {
      retentionDays: 90,
      trackDirectDownloads: false,
      webhookUrl: "https://siem.example.com/kova",
    },
  });
  vi.spyOn(systemApi, "webhook").mockResolvedValue({
    configured: true,
    url: "https://siem.example.com/kova",
    stats: {
      queueDepth: 0,
      sent: 1204,
      retried: 2,
      dropped: 0,
      lastAttemptAt: Date.now(),
      lastSuccessAt: Date.now(),
      lastError: null,
      since: Date.now() - 3600_000,
    },
  });
  vi.spyOn(systemApi, "storage").mockResolvedValue({
    expiredShares: 38,
    multipartDefaultHours: 24,
  });
  vi.spyOn(systemApi, "backups").mockResolvedValue({
    supported: true,
    reason: null,
    directory: "/data/backups",
    settings: { schedule: "daily", hourUtc: 3, retentionCount: 7, copyTarget: null },
    backups: [{ name: "kova-2026-11-28.db", size: 4_300_000, createdAt: Date.now() - 3600_000 }],
    latest: { name: "kova-2026-11-28.db", size: 4_300_000, createdAt: Date.now() - 3600_000 },
    lastJob: null,
    nextScheduledAt: Date.now() + 3600_000,
  });
}

describe("System settings panel", () => {
  it("describes reindex and backup jobs with readable targets and progress", () => {
    expect(describeJob(makeJob({}))).toEqual({
      title: "Reindex",
      target: "prod-r2 / kova",
      progress: `${(48210).toLocaleString()} / ${(120000).toLocaleString()} keys`,
    });

    expect(
      describeJob(
        makeJob({
          type: "system.backup",
          params: { trigger: "scheduled" },
          result: { name: "kova-2026-11-28.db" },
          progressCurrent: 2,
          progressTotal: 2,
        }),
      ),
    ).toMatchObject({ title: "Database backup", target: "kova-2026-11-28.db" });
  });

  it("shows live jobs, backups, webhook stats and cleanup, and wires the actions", async () => {
    mockSystemApis([makeJob({})]);

    const cancelSpy = vi
      .spyOn(jobsApi, "cancel")
      .mockResolvedValue({ job: makeJob({ cancelRequested: true }) });

    const backupSpy = vi
      .spyOn(systemApi, "backupNow")
      .mockResolvedValue({ job: makeJob({ type: "system.backup" }) });

    const testSpy = vi
      .spyOn(systemApi, "testWebhook")
      .mockResolvedValue({ ok: true, status: 200, error: null, durationMs: 12 });

    renderWithClient(<SystemPanel />);

    expect(await screen.findByText("prod-r2 / kova")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Reindex progress" })).toHaveAttribute(
      "aria-valuenow",
      "40",
    );
    expect(await screen.findByText("kova-2026-11-28.db")).toBeInTheDocument();
    expect(await screen.findByText(/1,204 sent · 2 retried · 0 dropped/)).toBeInTheDocument();
    expect(await screen.findByText(/· 38/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /download/i })).toHaveAttribute(
      "href",
      "/api/system/backups/latest/download",
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel Reindex" }));
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledWith("job_1"));

    fireEvent.click(screen.getByRole("button", { name: /back up now/i }));
    await waitFor(() => expect(backupSpy).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: /send test event/i }));
    await waitFor(() => expect(testSpy).toHaveBeenCalledWith(undefined));
  });
});

const corsMissingProbe: ProbeResultDto = {
  ok: true,
  latencyMs: 42,
  capabilities: {
    listBuckets: false,
    readObjects: true,
    manageCors: true,
    createBuckets: "no",
    scopedKey: true,
  },
  discoveredBuckets: ["kova", "abraham", "archive"],
  corsConfigured: false,
  corsOrigin: "https://kova.example.com",
  recommendedCors: [
    {
      AllowedHeaders: ["*"],
      AllowedMethods: ["GET", "PUT", "POST", "DELETE", "HEAD"],
      AllowedOrigins: ["https://kova.example.com"],
      ExposeHeaders: ["ETag"],
      MaxAgeSeconds: 3600,
    },
  ],
};

describe("Connections health and CORS checker", () => {
  it("formats readable locations instead of raw account hostnames", () => {
    expect(
      formatConnectionLocation({
        provider: "cloudflare-r2",
        endpoint: "https://0123456789abcdef0123456789abead1.r2.cloudflarestorage.com",
        region: "auto",
      }).label,
    ).toBe("R2 · account …ead1 · auto");

    expect(
      formatConnectionLocation({
        provider: "backblaze-b2",
        endpoint: "https://s3.us-west-004.backblazeb2.com",
        region: "us-west-004",
      }).label,
    ).toBe("B2 · us-west-004");

    expect(
      formatConnectionLocation({ provider: "aws-s3", endpoint: null, region: "eu-west-1" }),
    ).toEqual({
      label: "AWS · eu-west-1",
      title: null,
    });

    expect(
      formatConnectionLocation({
        provider: "minio",
        endpoint: "http://minio.lan:9000/",
        region: "us-east-1",
      }).label,
    ).toBe("minio.lan:9000 · us-east-1");
  });

  it("derives the health state from the last test and transfer mode", () => {
    const health = {
      ok: true,
      corsConfigured: false,
      errorCode: null,
      errorMessage: null,
      latencyMs: 10,
    };

    expect(connectionHealthState({ health: null, lastTestedAt: null, proxyMode: false })).toBe(
      "untested",
    );
    expect(connectionHealthState({ health: null, lastTestedAt: 1, proxyMode: false })).toBe(
      "stale",
    );
    expect(connectionHealthState({ health, lastTestedAt: 1, proxyMode: false })).toBe(
      "cors-missing",
    );
    expect(connectionHealthState({ health, lastTestedAt: 1, proxyMode: true })).toBe("ok");
    expect(
      connectionHealthState({
        health: { ...health, ok: false },
        lastTestedAt: 1,
        proxyMode: false,
      }),
    ).toBe("failed");
  });

  it("shows capability results, the CORS rule for KOVA_BASE_URL and applies it to the chosen buckets", async () => {
    const applySpy = vi
      .spyOn(connectionsApi, "applyCors")
      .mockResolvedValue({ ok: true, rules: [] });

    const onUseProxy = vi.fn();

    renderWithClient(
      <ConnectionTestChecks
        probe={corsMissingProbe}
        connectionId="conn_1"
        proxyMode={false}
        defaultBuckets={["kova", "abraham"]}
        onUseProxy={onUseProxy}
      />,
    );

    expect(screen.getByText("not configured on kova")).toBeInTheDocument();
    expect(screen.getByText("denied (key is limited to buckets)")).toBeInTheDocument();
    expect(screen.getByText(/"https:\/\/kova\.example\.com"/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Use server proxy instead" }));
    expect(onUseProxy).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Apply to 2 buckets" }));

    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(2));
    expect(applySpy).toHaveBeenNthCalledWith(1, "conn_1", "kova");
    expect(applySpy).toHaveBeenNthCalledWith(2, "conn_1", "abraham");
  });

  it("treats browser CORS as not needed when transfers use the server proxy", () => {
    const onUseProxy = vi.fn();

    renderWithClient(
      <ConnectionTestChecks
        probe={corsMissingProbe}
        connectionId="conn_1"
        proxyMode
        defaultBuckets={["kova", "abraham"]}
        onUseProxy={onUseProxy}
      />,
    );

    expect(screen.getByText("not needed (server proxy)")).toBeInTheDocument();
    expect(screen.queryByText(/Without CORS/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Apply to/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Use server proxy instead" })).toBeNull();
  });

  it("asks to save a draft connection before applying CORS", () => {
    renderWithClient(
      <ConnectionTestChecks
        probe={corsMissingProbe}
        connectionId={null}
        proxyMode={false}
        defaultBuckets={[]}
        onUseProxy={() => {}}
      />,
    );

    expect(screen.getByRole("button", { name: "Apply to kova" })).toBeDisabled();
  });
});
