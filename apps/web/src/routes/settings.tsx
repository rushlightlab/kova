import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useParams, useSearch } from "@tanstack/react-router";
import { Activity, HardDrive, Link2, Search, Shield, Users } from "lucide-react";
import { KovaShell } from "@/components/kova-shell";
import { ActivityPanel } from "@/components/settings/activity-panel";
import { ConnectionsPanel } from "@/components/settings/connections-panel";
import { ProfilePanel } from "@/components/settings/profile-panel";
import { SharesPanel } from "@/components/settings/shares-panel";
import { UsersPanel } from "@/components/settings/users-panel";
import { authApi } from "@/lib/api";
import { cn } from "@/lib/utils";

const SETTINGS_TABS = [
  { id: "connections", label: "Connections", icon: HardDrive, adminOnly: true },
  { id: "users", label: "Users & access", icon: Users, adminOnly: true },
  { id: "shares", label: "Shared links", icon: Link2, adminOnly: false },
  { id: "profile", label: "Profile & security", icon: Shield, adminOnly: false },
  { id: "search", label: "Search & previews", icon: Search, adminOnly: false },
  { id: "activity", label: "Activity log", icon: Activity, adminOnly: false },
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
        <nav className="space-y-1 pt-2">
          <div className="px-2 pb-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Settings
          </div>
          {visibleTabs.map(({ id, label, icon: Icon }) => (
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
        </nav>
      }
      headerContent={
        <div className="font-display text-sm font-bold tracking-tight">{currentTab.label}</div>
      }
    >
      <div className="flex-1 overflow-auto p-4 sm:p-6">
        <div
          className={cn("min-w-0", tab === "profile" || tab === "search" ? "max-w-3xl" : "w-full")}
        >
          {tab === "connections" ? (
            <ConnectionsPanel autoOpenNew={search.new === "1"} initialProvider={search.provider} />
          ) : tab === "users" ? (
            <UsersPanel />
          ) : tab === "shares" ? (
            <SharesPanel />
          ) : tab === "profile" ? (
            <ProfilePanel user={user} />
          ) : tab === "activity" ? (
            <ActivityPanel user={user} />
          ) : (
            <div className="rounded-xl border border-border bg-card p-6">
              <h2 className="font-display text-base font-bold">Search &amp; previews</h2>
              <p className="mt-1 font-mono text-xs text-muted-foreground">
                Client-side inline previews auto-load text/code up to 2 MB (with 256 KB HTTP Range
                peeks for larger files) and SQLite FTS5 trigram search can be triggered per bucket
                from the browser toolbar.
              </p>
            </div>
          )}
        </div>
      </div>
    </KovaShell>
  );
}
