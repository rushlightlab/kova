import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyToDialog } from "@/components/browser/copy-to-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ConnectionDto } from "@/lib/api";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function json(body: { [key: string]: JsonValue }, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function connection(id: string, name: string): ConnectionDto {
  return {
    id,
    name,
    provider: "minio",
    iconKind: "lucide",
    iconValue: "",
    iconColor: "concrete",
    endpoint: null,
    region: "auto",
    forcePathStyle: true,
    proxyMode: false,
    publicBaseUrl: null,
    allowedBuckets: null,
    capabilities: null,
    lastTestedAt: null,
    accessKeyPreview: "AK…",
    createdAt: 0,
    updatedAt: 0,
  };
}

const plan = {
  copy: { objects: 40, bytes: 4096 },
  overwrite: { objects: 3, bytes: 300 },
  skip: { objects: 2, bytes: 200 },
  scanned: 42,
  truncated: false,
};

function installFakeApi() {
  const requests: Array<{ path: string; body: string | null }> = [];

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://kova.test");
    const body = init?.body ? String(init.body) : null;

    requests.push({ path: url.pathname, body });

    switch (url.pathname) {
      case "/api/buckets":
        return json({
          buckets: url.searchParams.get("connectionId") === "c2" ? [{ name: "mirror" }] : [],
        });
      case "/api/object-jobs/copy/plan":
        return json({ plan, limit: 10_000 });
      case "/api/object-jobs/copy":
        return json({ job: { id: "j9", type: "cross-copy", status: "queued" } }, 202);
      default:
        return json({ error: "Not found", code: "NOT_FOUND" }, 404);
    }
  });

  return requests;
}

async function pick(label: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  fireEvent.click(await screen.findByText(option));
}

describe("copy to dialog", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("needs a dry run, shows its summary and starts the copy job", async () => {
    const requests = installFakeApi();
    const onStarted = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <CopyToDialog
            open
            onOpenChange={() => {}}
            connections={[connection("c1", "Local MinIO"), connection("c2", "Backup B2")]}
            source={{
              connectionId: "c1",
              bucket: "media",
              base: "site/",
              keys: ["site/index.html"],
              prefixes: ["site/assets/"],
            }}
            onStarted={onStarted}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText(/1 file and 1 folder/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start copy" })).toBeDisabled();

    await pick("Destination connection", "Backup B2");
    await pick("Destination bucket", "mirror");
    fireEvent.change(screen.getByLabelText("Destination folder"), {
      target: { value: "backup/site" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Dry run" }));

    const summary = await screen.findByRole("status", { name: "Dry run summary" });

    expect(within(summary).getByText("40 objects · 4.0 KB")).toBeInTheDocument();
    expect(within(summary).getByText("3 objects · 300 B")).toBeInTheDocument();
    expect(within(summary).getByText("2 objects · 200 B")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start copy" }));

    await waitFor(() => expect(onStarted).toHaveBeenCalled());

    const sent = requests.find((r) => r.path === "/api/object-jobs/copy");

    // SAFETY: the body is the JSON payload built by objectJobsApi.copy.
    expect(JSON.parse(sent?.body ?? "{}") as { mode: string }).toEqual({
      sourceConnectionId: "c1",
      sourceBucket: "media",
      sourceBase: "site/",
      keys: ["site/index.html"],
      prefixes: ["site/assets/"],
      destConnectionId: "c2",
      destBucket: "mirror",
      destPrefix: "backup/site/",
      mode: "skip-existing",
      estimatedTotal: 42,
    });
  });

  it("starts on the current bucket and clears it when another connection is chosen", async () => {
    installFakeApi();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <CopyToDialog
            open
            onOpenChange={() => {}}
            connections={[connection("c1", "Local MinIO"), connection("c2", "Backup B2")]}
            source={{
              connectionId: "c1",
              bucket: "media",
              base: "site/",
              keys: ["site/index.html"],
              prefixes: [],
            }}
            onStarted={() => {}}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const bucket = () => screen.getByRole("combobox", { name: "Destination bucket" });

    expect(bucket()).toHaveTextContent("media");
    expect(screen.getByLabelText("Destination folder")).toHaveValue("site");

    await pick("Destination connection", "Backup B2");
    expect(bucket()).toHaveTextContent("Choose a bucket");

    await pick("Destination connection", "Local MinIO");
    expect(bucket()).toHaveTextContent("media");
  });

  it("asks for a new dry run after the options change", async () => {
    installFakeApi();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <CopyToDialog
            open
            onOpenChange={() => {}}
            connections={[connection("c2", "Backup B2")]}
            source={{
              connectionId: "c2",
              bucket: "media",
              base: "",
              keys: ["a.txt"],
              prefixes: [],
            }}
            onStarted={() => {}}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await pick("Destination bucket", "mirror");
    fireEvent.click(screen.getByRole("button", { name: "Dry run" }));
    await screen.findByRole("status", { name: "Dry run summary" });

    fireEvent.change(screen.getByLabelText("Destination folder"), { target: { value: "other" } });

    expect(screen.queryByRole("status", { name: "Dry run summary" })).toBeNull();
    expect(screen.getByRole("button", { name: "Start copy" })).toBeDisabled();
  });
});
