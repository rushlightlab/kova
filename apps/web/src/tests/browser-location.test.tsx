import { act, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { useBrowserLocation } from "@/hooks/use-browser-location";
import { validateBrowserSearch } from "@/router";

function LocationProbe() {
  const { location, go } = useBrowserLocation();

  return (
    <div>
      <output aria-label="location">{JSON.stringify(location)}</output>
      <button type="button" onClick={() => go({ file: "photos/a.png" }, { replace: true })}>
        open file
      </button>
      <button type="button" onClick={() => go({ prefix: "photos/2026/", file: null })}>
        open folder
      </button>
    </div>
  );
}

function renderAt(url: string) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });

  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    validateSearch: validateBrowserSearch,
    component: LocationProbe,
  });

  const history = createMemoryHistory({ initialEntries: [url] });

  const router = createRouter({ routeTree: rootRoute.addChildren([indexRoute]), history });

  render(<RouterProvider router={router} />);

  return { history };
}

async function readLocation() {
  // SAFETY: the probe renders JSON.stringify(BrowserLocation).
  return JSON.parse((await screen.findByLabelText("location")).textContent ?? "{}") as {
    connectionId: string | null;
    bucket: string | null;
    prefix: string;
    file: string | null;
  };
}

describe("URL-addressable browser state", () => {
  it("reads connection, bucket, folder and file from the address, keeping values as strings", async () => {
    renderAt("/?c=conn-1&b=2024&p=photos%2F&f=photos%2Fa.png");

    expect(await readLocation()).toEqual({
      connectionId: "conn-1",
      bucket: "2024",
      prefix: "photos/",
      file: "photos/a.png",
    });
  });

  it("opens files in place and lets back return to the previous folder", async () => {
    const { history } = renderAt("/?c=conn-1&b=media&p=photos%2F");

    await screen.findByLabelText("location");
    act(() => screen.getByRole("button", { name: "open file" }).click());
    expect((await readLocation()).file).toBe("photos/a.png");

    act(() => screen.getByRole("button", { name: "open folder" }).click());
    expect(await readLocation()).toMatchObject({ prefix: "photos/2026/", file: null });

    act(() => history.back());
    expect(await readLocation()).toMatchObject({ prefix: "photos/", file: "photos/a.png" });
  });
});
