import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import { BrowserPage } from "@/routes/browser";
import { ChangePasswordPage } from "@/routes/change-password";
import { LoginPage } from "@/routes/login";
import { SettingsPage } from "@/routes/settings";
import { SetupPage } from "@/routes/setup";
import { PublicSharePage } from "@/routes/share";

const rootRoute = createRootRoute({
  component: () => <Outlet />,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: BrowserPage,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: SetupPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});

const changePasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/change-password",
  component: ChangePasswordPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/$tab",
  validateSearch: (search: Record<string, unknown>): { new?: string; provider?: string } => ({
    ...(search.new === "1" || search.new === 1 || search.new === true ? { new: "1" } : {}),
    ...(typeof search.provider === "string" ? { provider: search.provider } : {}),
  }),
  component: SettingsPage,
});

const shareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/s/$token",
  component: PublicSharePage,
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
