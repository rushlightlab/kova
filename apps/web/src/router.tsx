import { lazy, Suspense, type ComponentType } from "react";
import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";

const LazyBrowserPage = lazy(() =>
  import("@/routes/browser").then((m) => ({ default: m.BrowserPage })),
);

const LazySetupPage = lazy(() => import("@/routes/setup").then((m) => ({ default: m.SetupPage })));

const LazyLoginPage = lazy(() => import("@/routes/login").then((m) => ({ default: m.LoginPage })));

const LazyChangePasswordPage = lazy(() =>
  import("@/routes/change-password").then((m) => ({ default: m.ChangePasswordPage })),
);

const LazySettingsPage = lazy(() =>
  import("@/routes/settings").then((m) => ({ default: m.SettingsPage })),
);

const LazyPublicSharePage = lazy(() =>
  import("@/routes/share").then((m) => ({ default: m.PublicSharePage })),
);

function RouteLoadingFallback() {
  return (
    <div className="flex h-dvh items-center justify-center bg-sidebar font-mono text-xs text-muted-foreground">
      Loading Kova...
    </div>
  );
}

function withRouteSuspense(Component: ComponentType) {
  return function RouteWrapper() {
    return (
      <Suspense fallback={<RouteLoadingFallback />}>
        <Component />
      </Suspense>
    );
  };
}

const rootRoute = createRootRoute({
  component: () => <Outlet />,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: withRouteSuspense(LazyBrowserPage),
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: withRouteSuspense(LazySetupPage),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: withRouteSuspense(LazyLoginPage),
});

const changePasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/change-password",
  component: withRouteSuspense(LazyChangePasswordPage),
});

interface SettingsSearchParams {
  new?: string;
  provider?: string;
}

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/$tab",
  validateSearch: (search): SettingsSearchParams => {
    const out: SettingsSearchParams = {};

    if (search.new === "1" || search.new === 1 || search.new === true) {
      out.new = "1";
    }

    if (search.provider != null && String(search.provider).length > 0) {
      out.provider = String(search.provider);
    }

    return out;
  },
  component: withRouteSuspense(LazySettingsPage),
});

const shareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/s/$token",
  component: withRouteSuspense(LazyPublicSharePage),
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  setupRoute,
  loginRoute,
  changePasswordRoute,
  settingsRoute,
  shareRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
