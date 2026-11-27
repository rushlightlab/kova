import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ChevronUp,
  ExternalLink,
  HardDrive,
  LogOut,
  Monitor,
  Moon,
  Settings,
  Shield,
  Sun,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { KovaMark } from "@/components/kova-mark";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { authApi, type AuthUserDto } from "@/lib/api";
import { useTheme, type ThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";

const SIDEBAR_STORAGE_KEY = "kova:sidebar-open";

export interface KovaShellProps {
  user: AuthUserDto;
  mode: "browser" | "settings";
  sidebarContent: ReactNode;
  headerContent: ReactNode;
  children: ReactNode;
}

export function KovaShell({ user, mode, sidebarContent, headerContent, children }: KovaShellProps) {
  const navigate = useNavigate();
  const { preference, setTheme } = useTheme();

  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY);

      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });

  const handleOpenChange = (open: boolean) => {
    setSidebarOpen(open);

    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(open));
    } catch {
      // Ignore storage errors
    }
  };

  const handleSignOut = async () => {
    try {
      await authApi.signOut();
      toast.success("Signed out");
      await navigate({ to: "/login" });
    } catch {
      toast.error("Failed to sign out");
    }
  };

  const handleThemePick = (next: ThemePreference, e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setTheme(next, {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });
  };

  // SAFETY: React.CSSProperties does not type CSS custom properties (--sidebar-width).
  const sidebarStyle = { "--sidebar-width": "15.5rem" } as React.CSSProperties;

  return (
    <SidebarProvider
      open={sidebarOpen}
      onOpenChange={handleOpenChange}
      style={sidebarStyle}
      className="h-dvh overflow-hidden bg-sidebar"
    >
      <Sidebar variant="inset" className="border-r-0 bg-sidebar text-sidebar-foreground">
        <SidebarHeader className="h-14 flex-row items-center justify-between px-4 py-0">
          <Link
            to="/"
            className="kova-mark-group flex items-center gap-2.5 text-foreground focus-visible:outline-none"
          >
            <KovaMark className="h-5 w-5 text-foreground" />
            <span className="font-display text-lg font-bold tracking-tight">kova</span>
          </Link>
          <span className="font-mono text-[10px] text-muted-foreground">v0.1</span>
        </SidebarHeader>

        <SidebarContent className="px-2.5 pb-2">{sidebarContent}</SidebarContent>

        <SidebarFooter className="gap-1.5 border-t border-sidebar-border px-2.5 py-2.5">
          <div className="flex items-center gap-1">
            {mode === "browser" ? (
              <Link
                to="/settings/$tab"
                params={{
                  tab: user.role === "admin" ? "connections" : "profile",
                }}
                className="flex flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
              >
                <Settings strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span>Settings</span>
              </Link>
            ) : (
              <Link
                to="/"
                className="flex flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
              >
                <ArrowLeft strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span>Browser</span>
              </Link>
            )}
            <a
              href="https://kova.rushlightlab.com/docs"
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 rounded-md px-2 py-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
            >
              <span>Docs</span>
              <ExternalLink strokeWidth={1.5} className="h-3 w-3" />
            </a>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 rounded-lg border border-sidebar-border bg-background/60 px-2.5 py-1.5 text-left transition-colors hover:bg-background focus-visible:outline-none focus-visible:border-ring"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-foreground font-mono text-[10px] font-medium text-background">
                    {user.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-foreground">{user.name}</div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge variant={user.role === "admin" ? "signal" : "concrete"}>{user.role}</Badge>
                  <ChevronUp strokeWidth={1.5} className="h-3.5 w-3.5 text-muted-foreground" />
                </div>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="top"
              align="start"
              className="w-56 rounded-xl border-input p-1.5 shadow-[0_18px_45px_-16px_rgba(26,29,27,0.35)]"
            >
              <DropdownMenuLabel className="px-2 py-1.5">
                <div className="truncate text-xs font-medium">{user.name}</div>
                <div className="truncate font-mono text-[10.5px] font-normal text-muted-foreground">
                  {user.email}
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <div className="px-2 py-1.5">
                <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                  Appearance
                </div>
                <div className="grid grid-cols-3 gap-1 rounded-md border border-input bg-muted/50 p-0.5">
                  {(
                    [
                      { id: "light", label: "Light", icon: Sun },
                      { id: "dark", label: "Dark", icon: Moon },
                      { id: "system", label: "Auto", icon: Monitor },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={(e) => handleThemePick(id, e)}
                      className={cn(
                        "flex items-center justify-center gap-1 rounded py-1 font-mono text-[10px] transition-colors",
                        preference === id
                          ? "bg-foreground text-background"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Icon strokeWidth={1.5} className="h-3 w-3" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="rounded-lg text-xs"
                onClick={() =>
                  void navigate({
                    to: "/settings/$tab",
                    params: { tab: "profile" },
                  })
                }
              >
                <Shield strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span>Profile &amp; security</span>
              </DropdownMenuItem>
              {user.role === "admin" && (
                <>
                  <DropdownMenuItem
                    className="rounded-lg text-xs"
                    onClick={() =>
                      void navigate({
                        to: "/settings/$tab",
                        params: { tab: "connections" },
                      })
                    }
                  >
                    <HardDrive strokeWidth={1.5} className="h-3.5 w-3.5" />
                    <span>Manage connections</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="rounded-lg text-xs"
                    onClick={() =>
                      void navigate({
                        to: "/settings/$tab",
                        params: { tab: "users" },
                      })
                    }
                  >
                    <Users strokeWidth={1.5} className="h-3.5 w-3.5" />
                    <span>Users &amp; access</span>
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="rounded-lg text-xs text-destructive focus:text-destructive"
                onClick={() => void handleSignOut()}
              >
                <LogOut strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span>Sign out</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarFooter>
      </Sidebar>

      <SidebarInset className="m-0 flex h-dvh flex-col overflow-hidden bg-background shadow-none md:peer-data-[variant=inset]:m-0 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-none md:peer-data-[variant=inset]:shadow-none md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-0 lg:peer-data-[variant=inset]:rounded-tl-xl lg:border-l lg:border-t lg:border-border">
        <header className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border px-2.5 sm:gap-2 sm:px-3.5">
          <SidebarTrigger className="h-8 w-8 rounded-md border border-input bg-background hover:bg-muted" />
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
            {headerContent}
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
