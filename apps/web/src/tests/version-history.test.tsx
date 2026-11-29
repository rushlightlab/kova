import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VersionHistory } from "@/components/browser/inspector/version-history";
import { formatActivityAction } from "@/components/settings/activity-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { permissionsFrom } from "@/hooks/use-browser-permissions";
import { ApiError } from "@/lib/api";
import {
  versionsApi,
  type ObjectVersionDto,
  type VersioningStatus,
  type VersioningUnavailableReason,
} from "@/lib/versions-api";

function version(overrides: Partial<ObjectVersionDto>): ObjectVersionDto {
  return {
    versionId: "v1",
    isLatest: false,
    isDeleteMarker: false,
    size: 2048,
    etag: '"e1"',
    lastModified: "2026-11-20T10:00:00.000Z",
    storageClass: "STANDARD",
    ...overrides,
  };
}

const history = [
  version({ versionId: "3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY", isLatest: true, size: 4096 }),
  version({ versionId: "dm-older", isDeleteMarker: true, size: 0 }),
  version({ versionId: "v1" }),
];

function mockVersions(
  status: VersioningStatus,
  versions: ObjectVersionDto[] = history,
  reason?: VersioningUnavailableReason,
) {
  vi.spyOn(versionsApi, "status").mockResolvedValue({ status, reason, mfaDelete: false });
  vi.spyOn(versionsApi, "list").mockResolvedValue({ versions, nextVersionIdMarker: null });
}

function renderHistory(options: { active?: boolean; readOnly?: boolean } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onChanged = vi.fn();

  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <VersionHistory
          connectionId="c1"
          bucket="assets"
          objectKey="docs/report.txt"
          head={undefined}
          permissions={permissionsFrom(options.readOnly ? new Set(["objects:read"]) : null)}
          active={options.active ?? true}
          onChanged={onChanged}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  return { onChanged };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("versions tab", () => {
  it("does not ask the server anything until the tab is opened", () => {
    mockVersions("enabled");
    renderHistory({ active: false });

    expect(versionsApi.status).not.toHaveBeenCalled();
  });

  it("explains when the provider has no versioning", async () => {
    mockVersions("unavailable", history, "unsupported");
    renderHistory();

    expect(
      await screen.findByText("Version history isn't available for this provider"),
    ).toBeInTheDocument();
    expect(versionsApi.list).not.toHaveBeenCalled();
  });

  it("explains calmly, without a retry, when the key can't read bucket settings", async () => {
    mockVersions("unavailable", history, "access_denied");
    renderHistory();

    expect(
      await screen.findByText("Version history isn't available with this key"),
    ).toBeInTheDocument();
    expect(screen.getByText(/can't read bucket settings/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    expect(versionsApi.list).not.toHaveBeenCalled();
  });

  it("explains when versioning is off for the bucket", async () => {
    mockVersions("disabled");
    renderHistory();

    expect(await screen.findByText("Versioning is off for this bucket")).toBeInTheDocument();
    expect(versionsApi.list).not.toHaveBeenCalled();
  });

  it("lists versions with short ids, sizes and latest / delete marker badges", async () => {
    mockVersions("enabled");
    renderHistory();

    expect(await screen.findByText("3HL4kqtJ…")).toHaveAttribute(
      "title",
      "3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY",
    );
    expect(screen.getByText("Latest")).toBeInTheDocument();
    expect(screen.getByText("Delete marker")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Restore version 3HL4kqtJ…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Restore version v1" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Preview version dm-older" })).toBeNull();
  });

  it("shows a suspended notice above the list", async () => {
    mockVersions("suspended");
    renderHistory();

    expect(await screen.findByText(/Versioning is suspended/)).toBeInTheDocument();
    expect(await screen.findByText("v1")).toBeInTheDocument();
  });

  it("restores a version only after confirming", async () => {
    mockVersions("enabled");

    const restore = vi
      .spyOn(versionsApi, "restore")
      .mockResolvedValue({ ok: true, versionId: "v9" });

    const { onChanged } = renderHistory();

    fireEvent.click(await screen.findByRole("button", { name: "Restore version v1" }));
    expect(restore).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole("button", { name: "Restore version" }));

    await waitFor(() => {
      expect(restore).toHaveBeenCalledWith({
        connectionId: "c1",
        bucket: "assets",
        key: "docs/report.txt",
        versionId: "v1",
      });
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("deletes a version permanently after a destructive confirmation", async () => {
    mockVersions("enabled");

    const remove = vi
      .spyOn(versionsApi, "remove")
      .mockResolvedValue({ ok: true, objectExists: true });

    renderHistory();

    fireEvent.click(await screen.findByRole("button", { name: "Delete version v1 permanently" }));
    expect(await screen.findByText("Delete version permanently?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));

    await waitFor(() => {
      expect(remove).toHaveBeenCalledWith(expect.objectContaining({ versionId: "v1" }));
    });
  });

  it("disables restore and delete for read-only members", async () => {
    mockVersions("enabled");
    renderHistory({ readOnly: true });

    expect(await screen.findByRole("button", { name: "Restore version v1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete version v1 permanently" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download version v1" })).toBeEnabled();
  });

  it("shows an error with retry when the history cannot be listed", async () => {
    vi.spyOn(versionsApi, "status").mockResolvedValue({ status: "enabled", mfaDelete: false });
    vi.spyOn(versionsApi, "list").mockRejectedValue(
      new ApiError(403, "FORBIDDEN", "Access denied"),
    );
    renderHistory();

    expect(await screen.findByRole("alert")).toHaveTextContent(/Access denied/);
  });

  it("labels version events in the activity log", () => {
    expect(formatActivityAction("object.version_restore")).toBe("Version restored");
    expect(formatActivityAction("object.version_delete")).toBe("Version deleted");
  });
});
