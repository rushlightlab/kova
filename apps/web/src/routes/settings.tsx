import { lazy, Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useParams, useSearch } from "@tanstack/react-router";
import {
  Activity,
  ChevronRight,
  HardDrive,
  Link2,
  Search,
  Server,
  Shield,
  Users,
} from "lucide-react";
import { KovaShell } from "@/components/kova-shell";
import { isSignedOutError, SessionErrorScreen } from "@/components/session-error";
import { Skeleton } from "@/components/ui/skeleton";
import { authApi } from "@/lib/api";
import { cn } from "@/lib/utils";

const LazyActivityPanel = lazy(() =>
  import("@/components/settings/activity-panel").then((m) => ({ default: m.ActivityPanel })),
);

const LazyConnectionsPanel = lazy(() =>
  import("@/components/settings/connections-panel").then((m) => ({ default: m.ConnectionsPanel })),
);

const LazyProfilePanel = lazy(() =>
  import("@/components/settings/profile-panel").then((m) => ({ default: m.ProfilePanel })),
);

const LazySearchPanel = lazy(() =>
  import("@/components/settings/search-panel").then((m) => ({ default: m.SearchPanel })),
);

const LazySharesPanel = lazy(() =>
  import("@/components/settings/shares-panel").then((m) => ({ default: m.SharesPanel })),
);

const LazySystemPanel = lazy(() =>
  import("@/components/settings/system-panel").then((m) => ({ default: m.SystemPanel })),
);

const LazyUsersPanel = lazy(() =>
  import("@/components/settings/users-panel").then((m) => ({ default: m.UsersPanel })),
);

function SettingsPanelSkeleton() {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-3.5 w-80" />
      </div>
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

const SETTINGS_SECTIONS = [
  { id: "account", label: "Account" },
  { id: "workspace", label: "Workspace" },
  { id: "admin", label: "Administration" },
] as const;

const SETTINGS_TABS = [
  {
    id: "profile",
    label: "Profile & security",
    icon: Shield,
    section: "account",
    adminOnly: false,
  },
  { id: "shares", label: "Shared links", icon: Link2, section: "workspace", adminOnly: false },
  {
    id: "search",
    label: "Search & previews",
    icon: Search,
    section: "workspace",
    adminOnly: false,
  },
  { id: "activity", label: "Activity log", icon: Activity, section: "workspace", adminOnly: false },
  { id: "connections", label: "Connections", icon: HardDrive, section: "admin", adminOnly: true },
  { id: "users", label: "Users & access", icon: Users, section: "admin", adminOnly: true },
  { id: "system", label: "System", icon: Server, section: "admin", adminOnly: true },
] as const;

export function SettingsPage() {
  const { tab } = useParams({ from: "/settings/$tab" });
  const search = useSearch({ from: "/settings/$tab" });

  const meQuery = useQuery({
    queryKey: ["auth", "me"],
    queryFn: authApi.me,
    retry: false,
  });

  if (meQuery.isLoading) {
    return (
      <div className="flex h-dvh items-center justify-center bg-sidebar font-mono text-xs text-muted-foreground">
        Loading settings...
      </div>
    );
  }

  if (meQuery.isError && !isSignedOutError(meQuery.error)) {
    return <SessionErrorScreen error={meQuery.error} onRetry={() => void meQuery.refetch()} />;
  }

  if (meQuery.isError || !meQuery.data?.user) {
    return <Navigate to="/login" replace />;
  }

  const user = meQuery.data.user;

  if (user.mustChangePassword) {
    return <Navigate to="/change-password" replace />;
  }

  const visibleTabs = SETTINGS_TABS.filter((t) => !t.adminOnly || user.role === "admin");
  const currentTab = visibleTabs.find((t) => t.id === tab);

  if (!currentTab) {
    return <Navigate to="/settings/$tab" params={{ tab: "profile" }} replace />;
  }

  return (
    <KovaShell
      user={user}
      mode="settings"
      sidebarContent={
        <nav aria-label="Settings" className="space-y-4 pt-2">
          {SETTINGS_SECTIONS.map((section) => {
            const sectionTabs = visibleTabs.filter((t) => t.section === section.id);

            if (sectionTabs.length === 0) return null;

            return (
              <div key={section.id} className="space-y-1">
                <div className="px-2 pb-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                  {section.label}
                </div>
                {sectionTabs.map(({ id, label, icon: Icon }) => (
                  <Link
                    key={id}
                    to="/settings/$tab"
                    params={{ tab: id }}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                      tab === id
                        ? "bg-foreground text-background"
                        : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                    )}
                  >
                    <Icon strokeWidth={1.5} className="h-3.5 w-3.5" />
                    <span>{label}</span>
                  </Link>
                ))}
              </div>
            );
          })}
        </nav>
      }
      headerContent={
        <div className="flex items-center gap-1.5 text-sm">
          <span className="text-muted-foreground">Settings</span>
          <ChevronRight strokeWidth={1.5} className="h-3.5 w-3.5 text-muted-foreground/70" />
          <span className="font-display font-bold tracking-tight text-foreground">
            {currentTab.label}
          </span>
        </div>
      }
    >
      <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8">
        <div className="mx-auto w-full max-w-6xl min-w-0">
          <Suspense fallback={<SettingsPanelSkeleton />}>
            {tab === "connections" ? (
              <LazyConnectionsPanel
                autoOpenNew={search.new === "1"}
                initialProvider={search.provider}
              />
            ) : tab === "users" ? (
              <LazyUsersPanel currentUserId={user.id} />
            ) : tab === "shares" ? (
              <LazySharesPanel />
            ) : tab === "profile" ? (
              <LazyProfilePanel user={user} />
            ) : tab === "activity" ? (
              <LazyActivityPanel user={user} />
            ) : tab === "system" ? (
              <LazySystemPanel />
            ) : (
              <LazySearchPanel />
            )}
          </Suspense>
        </div>
      </div>
    </KovaShell>
  );
}
