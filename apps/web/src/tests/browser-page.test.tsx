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

/** Fake Kova API: answers the browser's reads and records every request. */
function installFakeApi(listObjects: (url: URL) => Response = () => json(objectPage)) {
  const requests: RecordedRequest[] = [];

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://kova.test");
    const method = init?.method ?? "GET";
    const body = init?.body ? String(init.body) : null;

    requests.push({ method, path: url.pathname, body, search: url.search });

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
      default:
        if (url.pathname.endsWith("/index-status")) {
          return json({ indexedCount: 0, lastIndexedAt: null });
        }

        return json({ error: "Not found", code: "NOT_FOUND" }, 404);
    }
  });

  return requests;
}

function renderBrowser() {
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
    history: createMemoryHistory({ initialEntries: ["/"] }),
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

    if (clientSize.height)
      Object.defineProperty(HTMLElement.prototype, "clientHeight", clientSize.height);

    if (clientSize.width)
      Object.defineProperty(HTMLElement.prototype, "clientWidth", clientSize.width);
  });

  it("selects all with Ctrl+A and deletes only the rows the filter shows", async () => {
    const requests = installFakeApi();
    renderBrowser();

    expect(await screen.findByRole("button", { name: "a.png" })).toBeInTheDocument();

    pressKey("a", { ctrlKey: true });
    expect(await screen.findByText("4 selected")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: /^images/i }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "b.txt" })).toBeNull());
    expect(screen.getByText("3 selected")).toBeInTheDocument();
    expect(screen.getByText("1 hidden by filter")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(within(dialog).getByRole("button", { name: /delete 3 items/i }));

    await waitFor(() => expect(requests.some((r) => r.path === "/api/objects/delete")).toBe(true));

    const deleteRequest = requests.find((r) => r.path === "/api/objects/delete")!;

    // SAFETY: the delete request body is the JSON payload built by objectsApi.remove.
    const payload = JSON.parse(deleteRequest.body ?? "{}") as {
      keys: string[];
      prefixes: string[];
    };

    expect(payload.keys.sort()).toEqual(["a.png", "c.png"]);
    expect(payload.prefixes).toEqual(["docs/"]);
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
