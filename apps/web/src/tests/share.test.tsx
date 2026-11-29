import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShareLinkDialog } from "@/components/share-link-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiError, sharesApi } from "@/lib/api";
import {
  checkFileAgainstLimits,
  describeUploadLimits,
  parseAllowedTypes,
} from "@/lib/share-limits";
import { ThemeProvider } from "@/lib/theme";
import { describeShareError, formatShareExpiry, PublicShareView } from "@/routes/share";

interface MockRoute {
  status: number;
  json: string;
}

function mockFetch(routes: Record<string, MockRoute>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    const path = url.split("?")[0]!;
    const route = routes[path] ?? { status: 404, json: '{"error":"Not found","code":"NOT_FOUND"}' };

    return new Response(route.json, {
      status: route.status,
      headers: { "content-type": "application/json" },
    });
  });
}

function renderShare(token: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <PublicShareView token={token} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Public share page", () => {
  it("maps each share error code to its own message", () => {
    const title = (code: string, status: number) =>
      describeShareError(new ApiError(status, code, "x")).title;

    expect(title("SHARE_EXPIRED", 410)).toBe("This link has expired");
    expect(title("DOWNLOAD_LIMIT_REACHED", 410)).toBe("Download limit reached");
    expect(title("NOT_FOUND", 404)).toBe("Link not found or revoked");
    expect(title("NETWORK_ERROR", 0)).toBe("Can't reach Kova");
    expect(describeShareError(new ApiError(0, "NETWORK_ERROR", "x")).retryable).toBe(true);
  });

  it("shows the expired state instead of a generic error", async () => {
    mockFetch({
      "/api/public/shares/tok-exp": {
        status: 410,
        json: JSON.stringify({ error: "This share link has expired.", code: "SHARE_EXPIRED" }),
      },
    });

    renderShare("tok-exp");

    expect(await screen.findByText("This link has expired")).toBeInTheDocument();
  });

  it("labels the passcode field and reports a wrong passcode", async () => {
    mockFetch({
      "/api/public/shares/tok-lock": {
        status: 200,
        json: JSON.stringify({ locked: true, mode: "download" }),
      },
      "/api/public/shares/tok-lock/unlock": {
        status: 401,
        json: JSON.stringify({ error: "Incorrect passcode", code: "INVALID_PASSCODE" }),
      },
    });

    renderShare("tok-lock");

    const input = await screen.findByLabelText("Passcode");
    fireEvent.change(input, { target: { value: "nope-nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock share" }));

    expect(await screen.findByText("That passcode is incorrect.")).toBeInTheDocument();
  });

  it("shows limits and expiry on the drop zone and rejects disallowed files before uploading", async () => {
    const fetchSpy = mockFetch({
      "/api/public/shares/tok-up": {
        status: 200,
        json: JSON.stringify({
          locked: false,
          mode: "upload",
          targetKind: "folder",
          expiresAt: Date.now() + 6 * 24 * 3600_000,
          upload: { maxFileSize: 1024, allowedExtensions: ["pdf"] },
          subPath: "",
          prefixes: [],
          objects: [],
        }),
      },
    });

    renderShare("tok-up");

    expect(await screen.findByText(/Up to 1.0 KB each · PDF/)).toBeInTheDocument();
    expect(screen.getByText(/Expires in 6 days/)).toBeInTheDocument();

    fireEvent.drop(screen.getByTestId("share-drop-zone"), {
      dataTransfer: { files: [new File(["<h1>x</h1>"], "page.html", { type: "text/html" })] },
    });

    expect(await screen.findByText(/Not an allowed type \(\.pdf\)/)).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("upload-url"))).toBe(false);
  });

  it("formats expiry and upload limit helpers", () => {
    const now = Date.UTC(2026, 10, 28);

    expect(formatShareExpiry(null, now)).toBe("No expiry");
    expect(formatShareExpiry(now + 5 * 3600_000, now)).toBe("Expires in 5 hours");
    expect(parseAllowedTypes(".PDF, png  jpg,png")).toEqual(["pdf", "png", "jpg"]);
    expect(parseAllowedTypes("")).toBeNull();
    expect(parseAllowedTypes("p d f!")).toBe("INVALID");
    expect(describeUploadLimits({ maxFileSize: null, allowedExtensions: null })).toBe("");
    expect(
      checkFileAgainstLimits(
        { name: "a.PDF", size: 10 },
        { maxFileSize: 100, allowedExtensions: ["pdf"] },
      ),
    ).toBeNull();
    expect(
      checkFileAgainstLimits(
        { name: "a.pdf", size: 200 },
        { maxFileSize: 100, allowedExtensions: null },
      ),
    ).toMatch(/limit/);
  });
});

describe("Share link dialog upload limits and QR code", () => {
  it("sends max size and allowed types for upload links and shows a QR code", async () => {
    const createSpy = vi.spyOn(sharesApi, "create").mockResolvedValue({
      share: {
        id: "sh_up",
        token: "tokUpload",
        url: "https://kova.example/s/tokUpload",
        targetKind: "folder",
        mode: "upload",
        passwordProtected: false,
        expiresAt: Date.now() + 7 * 24 * 3600_000,
        maxDownloads: null,
      },
    });

    render(
      <ShareLinkDialog
        open
        onOpenChange={() => {}}
        target={{
          connectionId: "conn_1",
          bucket: "assets",
          prefix: "inbox/",
          targetKind: "folder",
        }}
        onChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Access mode" }));
    fireEvent.click(await screen.findByRole("option", { name: "Upload only" }));

    fireEvent.change(screen.getByLabelText("Max file size (MB)"), { target: { value: "250" } });
    fireEvent.change(screen.getByLabelText("Allowed types"), { target: { value: ".pdf, JPG" } });
    fireEvent.click(screen.getByRole("button", { name: "Create share link" }));

    expect(
      await screen.findByRole("img", { name: "QR code for the share link" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Up to 250 MB each · PDF, JPG/)).toBeInTheDocument();
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "upload",
        maxFileSize: 250 * 1024 * 1024,
        allowedExtensions: ["pdf", "jpg"],
      }),
    );
  });

  it("rejects malformed allowed types without calling the API", async () => {
    const createSpy = vi.spyOn(sharesApi, "create");

    render(
      <ShareLinkDialog
        open
        onOpenChange={() => {}}
        target={{ connectionId: "c", bucket: "b", prefix: "in/", targetKind: "folder" }}
        onChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Access mode" }));
    fireEvent.click(await screen.findByRole("option", { name: "Download & upload" }));
    fireEvent.change(screen.getByLabelText("Allowed types"), { target: { value: "p*f" } });
    fireEvent.click(screen.getByRole("button", { name: "Create share link" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/file extensions/);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("associates its field labels and exposes the expiry presets as a pressed-state group", () => {
    render(
      <ShareLinkDialog
        open
        onOpenChange={() => {}}
        target={{ connectionId: "c", bucket: "b", prefix: "in/", targetKind: "folder" }}
        onChanged={() => {}}
      />,
    );

    expect(screen.getByLabelText("Access mode")).toHaveAttribute("role", "combobox");

    const expires = screen.getByRole("group", { name: "Expires" });
    const pressed = expires.querySelectorAll('button[aria-pressed="true"]');

    expect(pressed).toHaveLength(1);
  });
});
