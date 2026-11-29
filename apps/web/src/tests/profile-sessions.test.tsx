import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfilePanel } from "@/components/settings/profile-panel";
import { orderSessions } from "@/components/settings/sessions-table";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authApi, type AuthUserDto, type SessionDto } from "@/lib/api";

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
}

const user: AuthUserDto = {
  id: "user_1",
  name: "Ada",
  email: "ada@example.com",
  role: "admin",
  mustChangePassword: false,
};

const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

function makeSession(overrides: Partial<SessionDto>): SessionDto {
  return {
    id: "sess_1",
    createdAt: new Date(Date.UTC(2026, 10, 1)).toISOString(),
    updatedAt: new Date(Date.UTC(2026, 10, 20)).toISOString(),
    expiresAt: new Date(Date.UTC(2026, 11, 1)).toISOString(),
    ipAddress: "198.51.100.7",
    userAgent: CHROME_WINDOWS,
    isCurrent: false,
    ...overrides,
  };
}

const SESSIONS: SessionDto[] = [
  makeSession({ id: "sess_old", ipAddress: "", userAgent: "" }),
  makeSession({
    id: "sess_zero",
    ipAddress: "0000:0000:0000:0000:0000:0000:0000:0000",
    userAgent: SAFARI_IPHONE,
    updatedAt: new Date(Date.UTC(2026, 10, 25)).toISOString(),
  }),
  makeSession({
    id: "sess_me",
    ipAddress: "::1",
    isCurrent: true,
    updatedAt: new Date(Date.UTC(2026, 10, 10)).toISOString(),
  }),
];

function mockProfileApis(sessions: SessionDto[]) {
  vi.spyOn(authApi, "sessions").mockResolvedValue({ sessions });
  vi.spyOn(authApi, "passkeys").mockResolvedValue({ passkeys: [] });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Signed-in devices", () => {
  it("labels only the current session as this device", async () => {
    mockProfileApis(SESSIONS);

    renderWithClient(<ProfilePanel user={user} />);

    expect(await screen.findByText("Local (::1)")).toBeInTheDocument();
    expect(screen.getAllByText("This device")).toHaveLength(1);
  });

  it("shows empty and all-zero addresses as Unknown instead of raw values", async () => {
    mockProfileApis(SESSIONS);

    renderWithClient(<ProfilePanel user={user} />);

    expect(await screen.findAllByText("Unknown")).toHaveLength(2);
    expect(screen.queryByText(/0000:0000/)).not.toBeInTheDocument();
  });

  it("lists the current device first, then by last activity, with readable device names", async () => {
    mockProfileApis(SESSIONS);

    renderWithClient(<ProfilePanel user={user} />);

    await screen.findByText("Local (::1)");

    const rows = screen.getAllByRole("row").slice(1);

    expect(rows.map((row) => within(row).getAllByRole("cell")[0]!.textContent)).toEqual([
      "Chrome on Windows",
      "Safari on iPhone",
      "Unknown browser",
    ]);
    expect(within(rows[0]!).getByText("This device")).toBeInTheDocument();
    expect(within(rows[0]!).queryByRole("button", { name: /^Sign out/ })).not.toBeInTheDocument();
  });

  it("signs out another device after confirming", async () => {
    mockProfileApis(SESSIONS);

    const revokeSpy = vi.spyOn(authApi, "revokeSession").mockResolvedValue({ ok: true });

    renderWithClient(<ProfilePanel user={user} />);

    fireEvent.click(await screen.findByRole("button", { name: "Sign out Safari on iPhone" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign out device" }));

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith("sess_zero"));
  });

  it("signs out all other devices from the toolbar", async () => {
    mockProfileApis(SESSIONS);

    const revokeOthersSpy = vi
      .spyOn(authApi, "revokeOtherSessions")
      .mockResolvedValue({ ok: true, revoked: 2 });

    renderWithClient(<ProfilePanel user={user} />);

    await screen.findByText("Local (::1)");
    fireEvent.click(screen.getByRole("button", { name: "Sign out all other devices" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign out others" }));

    await waitFor(() => expect(revokeOthersSpy).toHaveBeenCalled());
  });
});

describe("orderSessions", () => {
  it("matches the search against the readable device and address", () => {
    expect(orderSessions(SESSIONS, "iphone", []).map((row) => row.id)).toEqual(["sess_zero"]);
    expect(orderSessions(SESSIONS, "local", []).map((row) => row.id)).toEqual(["sess_me"]);
  });

  it("keeps the current session first when sorting by sign-in time", () => {
    const sessions = [
      ...SESSIONS,
      makeSession({ id: "sess_new", createdAt: new Date(Date.UTC(2026, 10, 27)).toISOString() }),
    ];

    expect(
      orderSessions(sessions, "", [{ id: "createdAt", desc: true }]).map((row) => row.id),
    ).toEqual(["sess_me", "sess_new", "sess_old", "sess_zero"]);
  });
});
