import { lazy, Suspense, type ComponentType } from "react";
import { createRootRoute, createRoute, createRouter, Link, Outlet } from "@tanstack/react-router";
import { KovaMark } from "@/components/kova-mark";
import { Button } from "@/components/ui/button";
import type { BrowserSearch } from "@/hooks/use-browser-location";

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

function NotFoundPage() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-sidebar p-6">
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-input bg-background shadow-2xl">
        <div className="border-b border-border px-6 py-4">
          <div className="flex items-center gap-2.5">
            <KovaMark className="h-5 w-5 text-foreground" />
            <span className="font-display text-base font-bold tracking-tight">kova</span>
          </div>
        </div>
        <div className="space-y-4 p-6">
          <div>
            <div className="font-mono text-xs text-muted-foreground">404</div>
            <h1 className="font-display text-base font-bold">Page not found</h1>
            <p className="mt-1 text-xs text-muted-foreground">
              The route you requested does not exist.
            </p>
          </div>
          <div className="flex justify-end">
            <Button asChild variant="signal" size="sm">
              <Link to="/">Go to browser</Link>
            </Button>
          </div>
        </div>
      </div>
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

/**
 * `?c=&b=&p=&f=` for the browser. Values are kept as strings: the default parser
 * turns "2024" or "true" into numbers/booleans, which are valid bucket names and keys.
 */
export const validateBrowserSearch = (
  search: Record<string, string | number | boolean | null | undefined>,
): BrowserSearch => {
  const out: BrowserSearch = {};

  if (search.c != null && search.c !== "") out.c = String(search.c);

  if (search.b != null && search.b !== "") out.b = String(search.b);

  if (search.p != null && search.p !== "") out.p = String(search.p);

  if (search.f != null && search.f !== "") out.f = String(search.f);

  return out;
};

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: validateBrowserSearch,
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
  defaultNotFoundComponent: NotFoundPage,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
