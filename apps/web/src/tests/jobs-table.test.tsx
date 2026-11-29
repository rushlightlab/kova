import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeJobOutcome, JobsCard } from "@/components/settings/jobs-table";
import { TooltipProvider } from "@/components/ui/tooltip";
import { jobsApi, type JobDto } from "@/lib/api";

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
}

const NOW = Date.UTC(2026, 10, 28, 12);

function makeJob(overrides: Partial<JobDto>): JobDto {
  return {
    id: "job_1",
    type: "bucket.reindex",
    status: "running",
    lockKey: null,
    progressCurrent: 50,
    progressTotal: 200,
    params: { connectionId: "c1", bucket: "media", connectionName: "prod-r2" },
    result: null,
    error: null,
    createdBy: "u1",
    createdByName: "Ada",
    createdAt: NOW - 120_000,
    startedAt: NOW - 120_000,
    finishedAt: null,
    updatedAt: NOW,
    cancelRequested: false,
    ...overrides,
  };
}

const failedDelete = makeJob({
  id: "job_2",
  type: "prefix-delete",
  status: "failed",
  params: { bucket: "media", prefixes: ["photos/"] },
  result: {
    deleted: 8,
    failed: 2,
    failures: [
      { key: "photos/a.jpg", message: "AccessDenied" },
      { key: "photos/b.jpg", message: "AccessDenied" },
    ],
  },
  error: "2 objects could not be deleted",
  finishedAt: NOW - 30_000,
});

function mockJobs(jobs: JobDto[]) {
  return vi.spyOn(jobsApi, "list").mockResolvedValue({
    jobs,
    active: 1,
    queued: 0,
    pagination: { page: 1, pageSize: 10, total: jobs.length, pageCount: 1 },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Background jobs table", () => {
  it("requests the first page sorted by creation time, newest first", async () => {
    const listSpy = mockJobs([makeJob({})]);

    renderWithClient(<JobsCard />);

    expect(await screen.findByText("prod-r2 / media")).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 10, sortBy: "createdAt", sortDir: "desc" }),
    );
    expect(screen.getByText("Showing 1–1 of 1 row")).toBeInTheDocument();
  });

  it("sends the chosen status as a filter", async () => {
    const listSpy = mockJobs([makeJob({}), failedDelete]);

    renderWithClient(<JobsCard />);
    await screen.findByText("prod-r2 / media");

    // The toolbar filter comes before the sortable "Status" column header
    fireEvent.click(screen.getAllByRole("button", { name: "Status" })[0]!);
    fireEvent.click(await screen.findByRole("option", { name: "Failed" }));

    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith(expect.objectContaining({ status: "failed" })),
    );
  });

  it("cancels a running job", async () => {
    mockJobs([makeJob({})]);

    const cancelSpy = vi
      .spyOn(jobsApi, "cancel")
      .mockResolvedValue({ job: makeJob({ cancelRequested: true }) });

    renderWithClient(<JobsCard />);

    fireEvent.click(await screen.findByRole("button", { name: "Cancel Reindex" }));

    await waitFor(() => expect(cancelSpy).toHaveBeenCalledWith("job_1"));
  });

  it("offers no cancel for finished jobs and shows failure details on request", async () => {
    mockJobs([failedDelete]);

    renderWithClient(<JobsCard />);

    const row = (await screen.findByText("Delete folder")).closest("tr")!;

    expect(within(row).queryByRole("button", { name: /^Cancel/ })).not.toBeInTheDocument();
    expect(within(row).getByText("8 deleted · 2 failed")).toBeInTheDocument();

    fireEvent.click(within(row).getByRole("button", { name: /Show details/ }));

    expect(await screen.findByText("photos/a.jpg")).toBeInTheDocument();
    expect(screen.getByText(/Failed keys \(2\)/)).toBeInTheDocument();
  });
});

describe("describeJobOutcome", () => {
  it("summarises a finished reindex from its result", () => {
    expect(
      describeJobOutcome(
        makeJob({
          status: "succeeded",
          result: { indexedCount: 1200, removedCount: 3 },
          finishedAt: NOW,
        }),
      ),
    ).toBe(`${(1200).toLocaleString()} keys indexed · 3 removed`);
  });

  it("reads queued jobs as waiting", () => {
    expect(describeJobOutcome(makeJob({ status: "queued", progressCurrent: 0 }))).toBe(
      "Waiting to start",
    );
  });
});
