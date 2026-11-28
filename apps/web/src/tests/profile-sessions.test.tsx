import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfilePanel } from "@/components/settings/profile-panel";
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
});
