import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { JobsTray } from "@/components/browser/jobs-tray";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { JobDto } from "@/lib/api";
import { describeObjectJob, describePreviewCount, parseFolderPathInput } from "@/lib/object-jobs";

function makeJob(overrides: Partial<JobDto>): JobDto {
  return {
    id: "j1",
    type: "prefix-move",
    status: "running",
    lockKey: null,
    progressCurrent: 0,
    progressTotal: null,
    params: {
      connectionId: "c1",
      sourceBucket: "media",
      destBucket: "archive",
      moves: [{ from: "photos/", to: "2026/photos/" }],
    },
    result: null,
    error: null,
    createdBy: "u1",
    createdByName: "Ada",
    createdAt: 0,
    startedAt: 0,
    finishedAt: null,
    updatedAt: 0,
    cancelRequested: false,
    ...overrides,
  };
}

function renderTray(jobs: JobDto[], handlers = { onCancel: vi.fn(), onDismiss: vi.fn() }) {
  render(
    <TooltipProvider>
      <JobsTray
        jobs={jobs}
        onCancel={handlers.onCancel}
        onDismiss={handlers.onDismiss}
        onClearFinished={() => {}}
      />
    </TooltipProvider>,
  );

  return handlers;
}

describe("jobs tray", () => {
  it("shows live progress for a running job and cancels it", () => {
    const handlers = renderTray([
      makeJob({
        progressCurrent: 250,
        progressTotal: 1000,
        result: { moved: 240, skipped: 5, failed: 5 },
      }),
    ]);

    const tray = screen.getByRole("region", { name: "Background jobs" });

    expect(within(tray).getByText("Move folder in progress")).toBeInTheDocument();
    expect(within(tray).getByText("media/photos/ → archive/2026/photos/")).toBeInTheDocument();
    expect(within(tray).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
    expect(
      within(tray).getByText("250 of 1,000 · 240 moved · 5 skipped · 5 failed"),
    ).toBeInTheDocument();

    fireEvent.click(within(tray).getByRole("button", { name: "Cancel" }));
    expect(handlers.onCancel).toHaveBeenCalledWith("j1");
  });

  it("summarises a cancelled job and lists its failed keys", () => {
    const handlers = renderTray([
      makeJob({
        status: "cancelled",
        error: "Cancelled by user",
        result: {
          moved: 1000,
          failed: 101,
          failures: [{ key: "photos/a.jpg", message: "Permission denied" }],
          failuresTruncated: true,
        },
      }),
    ]);

    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByText("1,000 moved · 101 failed")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show failed items (101)" }));
    expect(screen.getByText("photos/a.jpg")).toBeInTheDocument();
    expect(screen.getByText("Showing the first 1 of 101.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss Move folder" }));
    expect(handlers.onDismiss).toHaveBeenCalledWith("j1");
  });

  it("renders nothing without jobs", () => {
    renderTray([]);

    expect(screen.queryByRole("region", { name: "Background jobs" })).toBeNull();
  });
});

describe("object job helpers", () => {
  it("describes each job type", () => {
    expect(
      describeObjectJob(
        makeJob({ type: "prefix-delete", params: { bucket: "media", prefixes: ["a/", "b/"] } }),
      ),
    ).toMatchObject({ title: "Delete 2 folders", target: "media", percent: null });

    expect(
      describeObjectJob(
        makeJob({
          type: "prefix-delete",
          status: "succeeded",
          params: { bucket: "media", prefixes: ["a/"] },
          result: { deleted: 3 },
        }),
      ),
    ).toMatchObject({
      title: "Delete folder",
      target: "media/a/",
      summary: "3 deleted · 0 failed",
    });
  });

  it("formats capped preview counts", () => {
    expect(describePreviewCount({ objects: 10_000, bytes: 5, truncated: true })).toEqual({
      count: "10,000+",
      detail: "at least 10,000 objects",
    });
    expect(describePreviewCount({ objects: 1, bytes: 2048, truncated: false }, 1).count).toBe("2");
  });

  it("validates typed folder paths", () => {
    expect(parseFolderPathInput(" docs/2026/ ")).toEqual({ prefix: "docs/2026/" });
    expect(parseFolderPathInput("a//b")).toHaveProperty("error");
    expect(parseFolderPathInput("../up")).toHaveProperty("error");
    expect(parseFolderPathInput("")).toHaveProperty("error");
  });
});
