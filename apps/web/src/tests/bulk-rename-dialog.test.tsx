import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BulkRenameDialog } from "@/components/browser/bulk-rename-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";

interface RecordedRequest {
  path: string;
  body: string | null;
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function json(body: { [key: string]: JsonValue }, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installFakeApi() {
  const requests: RecordedRequest[] = [];

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://kova.test");
    const body = init?.body ? String(init.body) : null;

    requests.push({ path: url.pathname, body });

    if (url.pathname === "/api/object-jobs/list") {
      return json({
        objects: [{ key: "shots/IMG_9.JPG", size: 1, lastModified: null }],
        truncated: false,
        limit: 5000,
      });
    }

    if (url.pathname === "/api/object-jobs/rename") {
      return json({ job: { id: "j1", type: "bulk-rename", status: "queued" } }, 202);
    }

    return json({ error: "Not found", code: "NOT_FOUND" }, 404);
  });

  return requests;
}

function renderDialog(props: { keys: string[]; folders?: string[]; existing?: string[] }) {
  const onStarted = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <BulkRenameDialog
          open
          onOpenChange={() => {}}
          connectionId="c1"
          bucket="media"
          keys={props.keys}
          folders={props.folders ?? []}
          existingKeys={new Set(props.existing ?? [])}
          canOverwrite={false}
          onStarted={onStarted}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  return { onStarted };
}

function previewRows() {
  const table = screen.getByRole("table", { name: "Rename preview" });

  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent);
}

describe("bulk rename dialog", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("previews find & replace with conflicts, duplicates and no-ops before applying", async () => {
    const requests = installFakeApi();

    const { onStarted } = renderDialog({
      keys: ["pics/IMG_1.jpg", "pics/IMG_2.jpg", "pics/IMG_1.png", "pics/notes.txt"],
      existing: ["pics/photo-2.jpg"],
    });

    fireEvent.change(screen.getByLabelText("Find"), { target: { value: "IMG_(\\d)\\.\\w+" } });
    fireEvent.click(screen.getByLabelText("Regular expression"));
    fireEvent.change(screen.getByLabelText("Replace with"), { target: { value: "photo-$1.jpg" } });

    expect(previewRows()).toEqual([
      "DuplicateIMG_1.jpgphoto-1.jpgAnother file gets the same new name",
      "DuplicateIMG_1.pngphoto-1.jpgAnother file gets the same new name",
      "ExistsIMG_2.jpgphoto-2.jpgA file with this name already exists",
      "No changenotes.txtnotes.txt",
    ]);

    expect(screen.getByText("1 already exist")).toBeInTheDocument();
    expect(screen.getByText("2 duplicate names")).toBeInTheDocument();
    expect(screen.getByText(/won't be renamed/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Rename 1 file" }));

    await waitFor(() => expect(onStarted).toHaveBeenCalled());

    const sent = requests.find((r) => r.path === "/api/object-jobs/rename");

    // SAFETY: the body is the JSON payload built by objectJobsApi.bulkRename.
    expect(JSON.parse(sent?.body ?? "{}") as { items: unknown }).toMatchObject({
      bucket: "media",
      onConflict: "skip",
      items: [{ sourceKey: "pics/IMG_2.jpg", destKey: "pics/photo-2.jpg" }],
    });
  });

  it("blocks applying an invalid pattern", () => {
    installFakeApi();
    renderDialog({ keys: ["a.txt"] });

    fireEvent.click(screen.getByLabelText("Regular expression"));
    fireEvent.change(screen.getByLabelText("Find"), { target: { value: "(" } });

    expect(screen.getByRole("alert")).toHaveTextContent("Invalid pattern");
    expect(screen.getByRole("button", { name: "Rename 0 files" })).toBeDisabled();
  });

  it("adds text before the extension and includes files inside selected folders", async () => {
    installFakeApi();
    renderDialog({ keys: ["top.JPG"], folders: ["shots/"] });

    fireEvent.click(screen.getByRole("radio", { name: "Add text" }));
    fireEvent.change(screen.getByLabelText("Add after"), { target: { value: "-edit" } });

    await waitFor(() => expect(previewRows()).toHaveLength(2));
    expect(previewRows()).toEqual(["RenameIMG_9.JPGIMG_9-edit.JPG", "Renametop.JPGtop-edit.JPG"]);
    expect(screen.getByRole("button", { name: "Rename 2 files" })).toBeEnabled();
  });
});
