import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserSessionsDialog } from "@/components/settings/users-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { userAccessApi, type UserWithScopesDto } from "@/lib/api";

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
}

const member: UserWithScopesDto = {
  id: "user_1",
  name: "Sam",
  email: "sam@example.com",
  role: "member",
  mustChangePassword: false,
  disabled: false,
  createdAt: new Date(0).toISOString(),
  scopes: [],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Users panel session management", () => {
  it("lists a user's sessions and signs them out everywhere", async () => {
    vi.spyOn(userAccessApi, "sessions").mockResolvedValue({
      sessions: [
        {
          id: "sess_1",
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
          expiresAt: new Date(0).toISOString(),
          ipAddress: "203.0.113.4",
          userAgent: "Firefox on Linux",
          isCurrent: false,
        },
      ],
    });

    const revokeSpy = vi
      .spyOn(userAccessApi, "revokeSession")
      .mockResolvedValue({ ok: true, revoked: 1 });

    renderWithClient(<UserSessionsDialog user={member} onClose={() => {}} />);

    expect(await screen.findByText("203.0.113.4")).toBeInTheDocument();
    expect(screen.getByText(/Firefox on Linux/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith("user_1", "all"));
  });

  it("revokes a single session", async () => {
    vi.spyOn(userAccessApi, "sessions").mockResolvedValue({
      sessions: [
        {
          id: "sess_9",
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
          expiresAt: new Date(0).toISOString(),
          ipAddress: null,
          userAgent: null,
          isCurrent: false,
        },
      ],
    });

    const revokeSpy = vi
      .spyOn(userAccessApi, "revokeSession")
      .mockResolvedValue({ ok: true, revoked: 1 });

    renderWithClient(<UserSessionsDialog user={member} onClose={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Sign out session" }));

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith("user_1", "sess_9"));
  });
});
