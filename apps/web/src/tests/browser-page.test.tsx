import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatActivityAction } from "@/components/settings/activity-panel";
import { ThemeProvider } from "@/lib/theme";
import { validateBrowserSearch } from "@/router";
import { BrowserPage } from "@/routes/browser";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

interface RecordedRequest {
  method: string;
  path: string;
  search: string;
  body: string | null;
}

const objectPage = {
  prefixes: ["docs/"],
  prefixStats: {},
  objects: [
    { key: "a.png", size: 100, etag: '"a"', lastModified: "2026-11-27T12:00:00.000Z" },
    { key: "b.txt", size: 200, etag: '"b"', lastModified: "2026-11-27T12:00:00.000Z" },
    { key: "c.png", size: 300, etag: '"c"', lastModified: "2026-11-27T12:00:00.000Z" },
  ],
  nextContinuationToken: null,
  isTruncated: false,
} satisfies Record<string, JsonValue>;

function json(body: Record<string, JsonValue>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type RouteHandler = (url: URL, body: string | null) => Response;

/** Extra fake endpoints by path, checked before the built-in ones. */
type FakeRoutes = Record<string, RouteHandler>;

/** A job row as `/api/jobs` returns it. */
type FakeJob = Record<string, JsonValue>;

/** Fake Kova API: answers the browser's reads and records every request. */
function installFakeApi(
  listObjects: (url: URL) => Response = () => json(objectPage),
  routes: FakeRoutes = {},
) {
  const requests: RecordedRequest[] = [];

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://kova.test");
    const method = init?.method ?? "GET";
    const body = init?.body ? String(init.body) : null;

    requests.push({ method, path: url.pathname, body, search: url.search });

    const route = routes[url.pathname];

    if (route) return route(url, body);

    switch (url.pathname) {
      case "/api/auth/me":
        return json({
          user: {
            id: "u1",
            name: "Admin",
            email: "admin@example.com",
            role: "admin",
            mustChangePassword: false,
          },
        });
      case "/api/connections":
        return json({
          connections: [
            {
              id: "c1",
              name: "Local",
              provider: "minio",
              iconKind: "provider",
              iconValue: "",
              iconColor: "neutral",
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
            },
          ],
        });
      case "/api/buckets":
        return json({ buckets: [{ name: "media" }] });
      case "/api/objects":
        return listObjects(url);
      case "/api/objects/delete":
        return json({ deleted: 2, failed: 0, errors: [] });
      case "/api/bookmarks":
        return json({ bookmarks: [] });
      case "/api/shares":
        return json({ shares: [] });
      case "/api/jobs":
        return json({ jobs: [], active: 0, queued: 0 });
      default:
        if (url.pathname.endsWith("/index-status")) {
          return json({ indexedCount: 0, lastIndexedAt: null });
        }

        return json({ error: "Not found", code: "NOT_FOUND" }, 404);
    }
  });

  return requests;
}

function jobJson(overrides: FakeJob) {
  return {
    id: "job-1",
    type: "prefix-delete",
    status: "queued",
    lockKey: null,
    progressCurrent: 0,
    progressTotal: null,
    params: { connectionId: "c1", bucket: "media", prefixes: ["docs/"] },
    result: null,
    error: null,
    createdBy: "u1",
    createdByName: "Admin",
    createdAt: 0,
    startedAt: null,
    finishedAt: null,
    updatedAt: 0,
    cancelRequested: false,
    ...overrides,
  };
}

/** ZIP link endpoint used by download flows. */
function zipRoutes() {
  return {
    "/api/objects/zip-link": () => json({ url: "/api/objects/zip-link/tok_123", expiresIn: 60 }),
  } satisfies FakeRoutes;
}

function zipPayload(requests: RecordedRequest[], index = 0) {
  const zipRequests = requests.filter((r) => r.path === "/api/objects/zip-link");

  // SAFETY: test inspects the JSON payload the browser page sends to /api/objects/zip-link.
  return JSON.parse(zipRequests[index]?.body ?? "{}") as {
    connectionId?: string;
    bucket?: string;
    keys?: string[];
    prefixes?: string[];
    basePrefix?: string;
    filename?: string;
  };
}

/** Preview, folder delete/move and job polling endpoints for the folder job flows. */
function folderJobRoutes() {
  return {
    "/api/object-jobs/preview": () =>
      json({ objects: 1284, bytes: 3_200_000, truncated: false, limit: 10_000 }),
    "/api/object-jobs/delete": () => json({ job: jobJson({}) }, 202),
    "/api/object-jobs/move": () =>
      json({ job: jobJson({ id: "job-2", type: "prefix-move", params: {} }) }, 202),
    "/api/jobs/job-1": () =>
      json({
        job: jobJson({
          status: "succeeded",
          progressCurrent: 1284,
          progressTotal: 1284,
          result: {
            deleted: 1283,
            failed: 1,
            failures: [{ key: "docs/locked.txt", message: "Access Denied" }],
            failuresTruncated: false,
          },
        }),
      }),
    "/api/jobs/job-2": () =>
      json({ job: jobJson({ id: "job-2", type: "prefix-move", status: "running" }) }),
  } satisfies FakeRoutes;
}

function renderBrowser(initialEntry = "/") {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });

  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    validateSearch: validateBrowserSearch,
    component: BrowserPage,
  });

  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/login",
    component: () => <div>login page</div>,
  });

  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, loginRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );

  return { router };
}

function pressKey(key: string, options: { ctrlKey?: boolean } = {}) {
  act(() => {
    fireEvent.keyDown(document.body, { key, ...options });
  });
}

const clientSize = {
  height: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
  width: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth"),
};

/** jsdom has no layout; give the list's scroll container a size so rows virtualize in. */
function giveListASize() {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-browser-list") ? 600 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-browser-list") ? 900 : 0;
    },
  });
}

describe("browser page", () => {
  beforeEach(() => {
    localStorage.clear();
    giveListASize();
  });

  afterEach(() => {
    vi.unstubAllGlobals();

    for (const frame of document.querySelectorAll("iframe[data-kova-download]")) frame.remove();

    if (clientSize.height)
      Object.defineProperty(HTMLElement.prototype, "clientHeight", clientSize.height);

    if (clientSize.width)
      Object.defineProperty(HTMLElement.prototype, "clientWidth", clientSize.width);
  });

  it("selects all with Ctrl+A and deletes only the rows the filter shows", async () => {
    const requests = installFakeApi(undefined, folderJobRoutes());
    renderBrowser();

    expect(await screen.findByRole("button", { name: "a.png" })).toBeInTheDocument();

    pressKey("a", { ctrlKey: true });
    expect(await screen.findByText("4 selected")).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("radio", { name: /^images/i })[0]!);

    await waitFor(() => expect(screen.queryByRole("button", { name: "b.txt" })).toBeNull());
    expect(screen.getByText("3 selected")).toBeInTheDocument();
    expect(screen.getByText("1 hidden by filter")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(await within(dialog).findByRole("button", { name: /delete 1,286 objects/i }));

    await waitFor(() =>
      expect(requests.some((r) => r.path === "/api/object-jobs/delete")).toBe(true),
    );

    const deleteRequest = requests.find((r) => r.path === "/api/object-jobs/delete")!;

    // SAFETY: the delete request body is the JSON payload built by objectJobsApi.deleteFolders.
    const payload = JSON.parse(deleteRequest.body ?? "{}") as {
      keys: string[];
      prefixes: string[];
    };

    expect(payload.keys.sort()).toEqual(["a.png", "c.png"]);
    expect(payload.prefixes).toEqual(["docs/"]);
    expect(requests.some((r) => r.path === "/api/objects/delete")).toBe(false);
  });

  it("shows the total object count before deleting a folder and follows the job in the tray", async () => {
    const requests = installFakeApi(undefined, folderJobRoutes());
    renderBrowser();

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select docs" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    const dialog = await screen.findByRole("alertdialog");

    expect(await within(dialog).findByText(/1,284 objects \(/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: /delete 1,284 objects/i }));

    const tray = await screen.findByRole("region", { name: "Background jobs" });

    expect(await within(tray).findByText("Delete folder")).toBeInTheDocument();
    expect(await within(tray).findByText(/1,283 deleted · 1 failed/)).toBeInTheDocument();

    fireEvent.click(within(tray).getByRole("button", { name: /show failed items \(1\)/i }));
    expect(within(tray).getByText("docs/locked.txt")).toBeInTheDocument();

    const deleteRequest = requests.find((r) => r.path === "/api/object-jobs/delete")!;

    // SAFETY: the delete request body is the JSON payload built by objectJobsApi.deleteFolders.
    expect(JSON.parse(deleteRequest.body ?? "{}") as { estimatedTotal: number }).toMatchObject({
      prefixes: ["docs/"],
      estimatedTotal: 1284,
    });
  });

  it("renames a folder through a background move job", async () => {
    const requests = installFakeApi(undefined, folderJobRoutes());
    renderBrowser();

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select docs" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));

    const dialog = await screen.findByRole("dialog");
    const path = within(dialog).getByLabelText("Folder path");

    expect(path).toHaveValue("docs");
    fireEvent.change(path, { target: { value: "manuals" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename folder" }));

    await waitFor(() =>
      expect(requests.some((r) => r.path === "/api/object-jobs/move")).toBe(true),
    );

    const moveRequest = requests.find((r) => r.path === "/api/object-jobs/move")!;

    // SAFETY: the move request body is the JSON payload built by objectJobsApi.moveFolders.
    expect(JSON.parse(moveRequest.body ?? "{}") as { moves: unknown }).toMatchObject({
      sourceBucket: "media",
      destBucket: "media",
      moves: [{ from: "docs/", to: "manuals/" }],
      onConflict: "skip",
    });
  });

  it("opens bulk rename for a multi-selection and flags names that already exist", async () => {
    installFakeApi(undefined, folderJobRoutes());
    renderBrowser();

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select a.png" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select c.png" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));

    const dialog = await screen.findByRole("dialog", { name: "Bulk rename" });

    fireEvent.change(within(dialog).getByLabelText("Find"), { target: { value: "a" } });
    fireEvent.change(within(dialog).getByLabelText("Replace with"), { target: { value: "b" } });

    // b.png doesn't exist, but renaming c.png -> c.png is a no-op
    expect(within(dialog).getByText("1 to rename")).toBeInTheDocument();
    expect(within(dialog).getByText("1 unchanged")).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText("Find"), { target: { value: "a.png" } });
    fireEvent.change(within(dialog).getByLabelText("Replace with"), { target: { value: "b.txt" } });

    expect(within(dialog).getByText("1 already exist")).toBeInTheDocument();
  });

  it("focuses the filter with / and ignores page shortcuts while a dialog is open", async () => {
    installFakeApi();
    renderBrowser();

    await screen.findByRole("button", { name: "a.png" });

    pressKey("/");
    expect(screen.getByLabelText("Filter files and folders")).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    await screen.findByRole("dialog");

    pressKey("a", { ctrlKey: true });
    expect(screen.queryByText(/selected/)).toBeNull();
  });

  it("moves the focused row with the arrow keys and opens folders with Enter", async () => {
    installFakeApi();
    const { router } = renderBrowser();

    await screen.findByRole("button", { name: "a.png" });

    pressKey("ArrowDown");
    pressKey("Enter");

    await waitFor(() => expect(router.state.location.search).toMatchObject({ p: "docs/" }));
  });

  it("highlights the row of a file opened from a link like a clicked row", async () => {
    installFakeApi();
    renderBrowser("/?c=c1&b=media&f=b.txt");

    // Below the desktop breakpoint the inspector opens as a drawer over the list
    const rowOf = async (name: string) =>
      (await screen.findByRole("button", { name, hidden: true })).closest("[data-focused]");

    expect(await rowOf("b.txt")).not.toBeNull();
    expect(await rowOf("a.png")).toBeNull();
  });

  it("shows a retry screen instead of signing out when the server can't be reached", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    renderBrowser();

    expect(await screen.findByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByText("login page")).toBeNull();
  });

  it("sends signed-out users (401) to the login page", async () => {
    vi.stubGlobal("fetch", async () => json({ error: "Unauthorized", code: "UNAUTHORIZED" }, 401));
    renderBrowser();

    expect(await screen.findByText("login page")).toBeInTheDocument();
  });

  it("includes selected folders in the selection ZIP download", async () => {
    const requests = installFakeApi(undefined, zipRoutes());
    renderBrowser();

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select docs" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select a.png" }));

    expect(screen.queryByRole("button", { name: "Download selection as ZIP" })).toBeNull();

    const trigger = screen.getByRole("button", { name: "Download" });

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Download selected as ZIP" }));

    await waitFor(() =>
      expect(requests.some((r) => r.path === "/api/objects/zip-link")).toBe(true),
    );

    expect(zipPayload(requests)).toEqual({
      connectionId: "c1",
      bucket: "media",
      keys: ["a.png"],
      prefixes: ["docs/"],
      basePrefix: "",
      filename: "media-selection.zip",
    });
    expect(document.querySelector("iframe[data-kova-download]")?.getAttribute("src")).toBe(
      "/api/objects/zip-link/tok_123",
    );
  });

  it("uses the folder scope when all rows are selected even if more pages remain unloaded", async () => {
    const manyObjects = Array.from({ length: 100 }, (_, index) => ({
      key: `file-${String(index).padStart(3, "0")}.txt`,
      size: 10,
      etag: null,
      lastModified: "2026-11-27T12:00:00.000Z",
    }));

    const requests = installFakeApi(
      () =>
        json({
          prefixes: [],
          prefixStats: {},
          objects: manyObjects,
          nextContinuationToken: "next-page",
          isTruncated: true,
        }),
      zipRoutes(),
    );

    renderBrowser();

    await screen.findByRole("checkbox", { name: "Select file-000.txt" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all items" }));

    const trigger = screen.getByRole("button", { name: "Download" });

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Download selected as ZIP" }));

    await waitFor(() =>
      expect(requests.some((r) => r.path === "/api/objects/zip-link")).toBe(true),
    );

    expect(zipPayload(requests)).toMatchObject({
      keys: [],
      prefixes: [""],
      basePrefix: "",
      filename: "media-selection.zip",
    });
  });

  it("downloads the whole bucket from the Download menu when nothing is selected at the root", async () => {
    const requests = installFakeApi(undefined, zipRoutes());
    renderBrowser();

    await screen.findByRole("button", { name: "a.png" });

    const trigger = screen.getByRole("button", { name: "Download" });

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Download bucket as ZIP" }));

    await waitFor(() =>
      expect(requests.some((r) => r.path === "/api/objects/zip-link")).toBe(true),
    );

    expect(zipPayload(requests)).toEqual({
      connectionId: "c1",
      bucket: "media",
      keys: [],
      prefixes: [""],
      basePrefix: "",
      filename: "media.zip",
    });
  });

  it("downloads the current folder or the whole bucket from inside a folder", async () => {
    const requests = installFakeApi(
      (url) =>
        url.searchParams.get("prefix") === "docs/"
          ? json({
              ...objectPage,
              prefixes: [],
              objects: [
                { key: "docs/a.png", size: 100, etag: '"a"', lastModified: null },
                { key: "docs/b.txt", size: 200, etag: '"b"', lastModified: null },
              ],
            })
          : json(objectPage),
      zipRoutes(),
    );

    renderBrowser("/?c=c1&b=media&p=docs%2F");

    await screen.findByRole("button", { name: "a.png" });

    const openMenu = async (itemName: string) => {
      const trigger = screen.getByRole("button", { name: "Download" });

      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: itemName }));
    };

    await openMenu("Download this folder as ZIP");
    await waitFor(() =>
      expect(requests.filter((r) => r.path === "/api/objects/zip-link")).toHaveLength(1),
    );
    expect(zipPayload(requests, 0)).toMatchObject({
      keys: [],
      prefixes: ["docs/"],
      basePrefix: "",
      filename: "docs.zip",
    });

    await openMenu("Download whole bucket as ZIP");
    await waitFor(() =>
      expect(requests.filter((r) => r.path === "/api/objects/zip-link")).toHaveLength(2),
    );
    expect(zipPayload(requests, 1)).toMatchObject({
      keys: [],
      prefixes: [""],
      basePrefix: "",
      filename: "media.zip",
    });
  });

  it("downloads a folder directly from its row icon and shows selection count on Download", async () => {
    const requests = installFakeApi(undefined, zipRoutes());
    renderBrowser();

    fireEvent.click(await screen.findByRole("button", { name: "Download docs as ZIP" }));

    await waitFor(() =>
      expect(requests.filter((r) => r.path === "/api/objects/zip-link")).toHaveLength(1),
    );
    expect(zipPayload(requests, 0)).toMatchObject({
      keys: [],
      prefixes: ["docs/"],
      basePrefix: "",
      filename: "docs.zip",
    });

    fireEvent.click(screen.getByRole("checkbox", { name: "Select a.png" }));
    expect(screen.getByText("Download (1)")).toBeInTheDocument();
  });

  it("copies CLI commands and formats ZIP/sync activity labels", async () => {
    const copied: string[] = [];

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });

    installFakeApi(undefined, zipRoutes());
    renderBrowser();

    await screen.findByRole("button", { name: "a.png" });

    const trigger = screen.getByRole("button", { name: "Download" });

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy rclone command" }));

    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toContain("rclone copy");
    expect(copied[0]).toContain("media/");

    expect(formatActivityAction("object.download", { mode: "zip", selection: "bucket" })).toBe(
      "Bucket downloaded (ZIP)",
    );
    expect(formatActivityAction("object.download", { mode: "zip", selection: "folders" })).toBe(
      "Folder downloaded (ZIP)",
    );
    expect(formatActivityAction("object.download", { mode: "zip", selection: "files" })).toBe(
      "Files downloaded (ZIP)",
    );
    expect(formatActivityAction("object.download", { mode: "folder-sync" })).toBe("Folder synced");
  });

  it("disables whole-bucket download for a prefix-scoped member inside a folder", async () => {
    installFakeApi(
      () =>
        json({
          prefixes: [],
          objects: [{ key: "docs/a.png", size: 100, etag: '"a"', lastModified: null }],
          nextContinuationToken: null,
          isTruncated: false,
        }),
      {
        "/api/auth/me": () =>
          json({
            user: {
              id: "m1",
              name: "Member",
              email: "member@example.com",
              role: "member",
              mustChangePassword: false,
            },
          }),
        "/api/permissions": (url) =>
          json({
            role: "member",
            permissions: url.searchParams.get("prefix") === "docs/" ? ["objects:read"] : [],
          }),
      },
    );

    renderBrowser("/?c=c1&b=media&p=docs%2F");
    await screen.findByRole("button", { name: "a.png" });

    const trigger = screen.getByRole("button", { name: "Download" });

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

    const bucketItem = await screen.findByRole("menuitem", {
      name: "Download whole bucket as ZIP",
    });

    const folderItem = screen.getByRole("menuitem", { name: "Download this folder as ZIP" });

    expect(bucketItem).toHaveAttribute("data-disabled");
    expect(folderItem).not.toHaveAttribute("data-disabled");
  });

  it("syncs a bucket directly to a local folder when showDirectoryPicker is available", async () => {
    const written = new Map<string, string>();
    const decoder = new TextDecoder();

    const makeDir = () => ({
      name: "local-media",
      getDirectoryHandle: async () => makeDir(),
      getFileHandle: async (fileName: string) => ({
        getFile: async () => ({ size: 0 }),
        createWritable: async () => {
          const chunks: Uint8Array[] = [];

          return {
            write: async (chunk: Uint8Array) => void chunks.push(chunk),
            close: async () => {
              written.set(fileName, decoder.decode(chunks[0] ?? new Uint8Array(0)));
            },
            abort: async () => {},
          };
        },
      }),
    });

    Object.defineProperty(window, "showDirectoryPicker", {
      configurable: true,
      value: async () => makeDir(),
    });

    const requests = installFakeApi(undefined, {
      "/api/objects/recursive": () =>
        json({
          objects: [{ key: "hello.txt", size: 5, etag: null, lastModified: null }],
          nextContinuationToken: null,
          isTruncated: false,
        }),
      "/api/objects/presign-get-batch": () =>
        json({
          urls: [{ key: "hello.txt", url: "https://storage.test/hello.txt" }],
          expiresIn: 900,
        }),
    });

    const baseFetch = globalThis.fetch;

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "https://storage.test/hello.txt") {
        return new Response("world", { status: 200 });
      }

      return baseFetch(input, init);
    });

    try {
      renderBrowser();
      await screen.findByRole("button", { name: "a.png" });

      const trigger = screen.getByRole("button", { name: "Download" });

      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Sync bucket to folder…" }));

      await waitFor(() => expect(written.get("hello.txt")).toBe("world"));
      expect(requests.some((r) => r.path === "/api/objects/recursive")).toBe(true);
      expect(requests.some((r) => r.path === "/api/objects/presign-get-batch")).toBe(true);
      expect(await screen.findByRole("region", { name: "Folder downloads" })).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(window, "showDirectoryPicker");
    }
  });

  it("loads the next page with the continuation token near the end of the list", async () => {
    const requests = installFakeApi((url) =>
      url.searchParams.get("continuationToken") === "page-2"
        ? json({
            prefixes: [],
            objects: [{ key: "z-last.txt", size: 5, etag: null, lastModified: null }],
            nextContinuationToken: null,
            isTruncated: false,
          })
        : json({ ...objectPage, nextContinuationToken: "page-2", isTruncated: true }),
    );

    renderBrowser();

    expect(await screen.findByRole("button", { name: "z-last.txt" })).toBeInTheDocument();
    expect(requests.some((r) => r.search.includes("continuationToken=page-2"))).toBe(true);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });
});
