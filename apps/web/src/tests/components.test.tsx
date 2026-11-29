import { useCallback, useState } from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  computeGridColumns,
  VirtualizedBrowserGrid,
  type BrowserItemRow,
} from "@/components/browser/browser-grid";
import { MarkdownPreview } from "@/components/browser/markdown-preview";
import { formatBookmarkContext, PinsManagerDialog } from "@/components/browser/pins-manager-dialog";
import { RenameObjectDialog } from "@/components/browser/rename-object-dialog";
import { JsonTreeViewer } from "@/components/browser/viewers/json-tree-viewer";
import { InlineError } from "@/components/inline-error";
import { KovaMark } from "@/components/kova-mark";
import { formatActivityAction } from "@/components/settings/activity-panel";
import { expandScopeRules } from "@/components/settings/users-panel";
import { ShareLinkDialog } from "@/components/share-link-dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import { Combobox, MultiCombobox } from "@/components/ui/combobox";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  ApiError,
  objectsApi,
  sharesApi,
  type BookmarkDto,
  type ConnectionDto,
  type ShareLinkDto,
} from "@/lib/api";
import { toFriendlyError } from "@/lib/errors";
import { resolveShareUrl } from "@/lib/share-url";
import { ThemeProvider } from "@/lib/theme";
import { formatBytes } from "@/lib/uploader";

describe("Kova Web Component Suite", () => {
  it("renders KovaMark Origami Core SVG with accessible label", () => {
    render(<KovaMark />);
    expect(screen.getByRole("img", { name: "Kova" })).toBeInTheDocument();
  });

  it("toggles Light <-> Dark theme and persists to localStorage('kova:theme')", () => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");

    render(
      <ThemeProvider>
        <TooltipProvider>
          <ThemeToggle />
        </TooltipProvider>
      </ThemeProvider>,
    );

    const btn = screen.getByRole("button", { name: /switch to dark mode/i });
    fireEvent.click(btn);

    expect(localStorage.getItem("kova:theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    const lightBtn = screen.getByRole("button", {
      name: /switch to light mode/i,
    });

    fireEvent.click(lightBtn);
    expect(localStorage.getItem("kova:theme")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("formats byte sizes cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(15 * 1024 * 1024)).toBe("15 MB");
  });

  it("maps technical errors to friendly messages with hints in InlineError", () => {
    const netErr = toFriendlyError(new TypeError("Failed to fetch"));
    expect(netErr.code).toBe("NETWORK_ERROR");
    expect(netErr.message).toContain("Cannot reach the Kova server");

    const originErr = new ApiError(
      403,
      "INVALID_ORIGIN",
      "Sign-in was blocked by origin security check.",
      "Verify that KOVA_BASE_URL matches the URL in your browser.",
    );

    render(<InlineError error={originErr} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Sign-in was blocked by origin security check.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("KOVA_BASE_URL");
  });

  it("renders MDX frontmatter, headings, lists, and JSX callout blocks cleanly", () => {
    const mdx = `---
title: Scoped Share Guide
tags: [shares, security]
---

import { Callout } from "@/components/callout";

# Scoped Share Links

Share a read-only or upload+read link without exposing S3 credentials.

<Callout type="tip">
- Optional Argon2id passcode
- Strict server-side prefix jail
</Callout>

<Badge variant="beta" />
`;

    const { container } = render(<MarkdownPreview content={mdx} isMdx />);

    expect(screen.getByText("Frontmatter")).toBeInTheDocument();
    expect(screen.getByText("MDX")).toBeInTheDocument();
    expect(screen.getByText("Scoped Share Guide")).toBeInTheDocument();
    expect(screen.getByText("shares, security")).toBeInTheDocument();
    expect(screen.getByText(/MDX imports & exports \(1\)/)).toBeInTheDocument();
    expect(container.querySelector(".kova-prose h1")?.textContent).toBe("Scoped Share Links");
    expect(container.querySelectorAll(".kova-prose li")).toHaveLength(2);
    expect(container.querySelector(".kova-mdx-callout")).not.toBeNull();
    expect(container.querySelector(".kova-mdx-chip")?.textContent).toContain("<Badge");
  });

  it("computes responsive grid column counts across widths", () => {
    expect(computeGridColumns(0)).toBe(4);
    expect(computeGridColumns(380)).toBe(1);
    expect(computeGridColumns(600)).toBe(2);
    expect(computeGridColumns(820)).toBe(3);
    expect(computeGridColumns(960)).toBe(4);
    expect(computeGridColumns(1300)).toBe(5);
    expect(computeGridColumns(1600)).toBe(6);
  });

  it("virtualizes grid items and matches list view data and actions", () => {
    const folderModified = "2026-11-27T12:00:00.000Z";
    const fileModified = "2026-11-26T12:00:00.000Z";

    const items: BrowserItemRow[] = [
      {
        kind: "folder",
        key: "examples/",
        name: "examples",
        size: 2048,
        itemCount: 90,
        lastModified: folderModified,
      },
      {
        kind: "file",
        key: "report.pdf",
        name: "report.pdf",
        size: 4096,
        itemCount: null,
        lastModified: fileModified,
      },
    ];

    for (let i = 0; i < 198; i++) {
      items.push({
        kind: "file",
        key: `file-${i}.txt`,
        name: `file-${i}.txt`,
        size: 1024,
        itemCount: null,
        lastModified: fileModified,
      });
    }

    const onToggleSelect = vi.fn();
    const onOpenItem = vi.fn();
    const onDownloadFile = vi.fn();

    function GridHarness() {
      const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);

      const refCallback = useCallback((el: HTMLDivElement | null) => {
        if (el) {
          Object.defineProperty(el, "clientWidth", { configurable: true, value: 960 });
          Object.defineProperty(el, "clientHeight", { configurable: true, value: 360 });
          el.getBoundingClientRect = () => ({
            width: 960,
            height: 360,
            top: 0,
            left: 0,
            right: 960,
            bottom: 360,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          });
        }

        setScrollEl(el);
      }, []);

      return (
        <TooltipProvider>
          <div ref={refCallback} style={{ width: 960, height: 360, overflow: "auto" }}>
            <VirtualizedBrowserGrid
              rows={items}
              scrollElement={scrollEl}
              selectedKeys={new Set(["report.pdf"])}
              sharedKeys={new Set(["examples/", "report.pdf"])}
              inspectedKey={null}
              onToggleSelect={onToggleSelect}
              onOpenItem={onOpenItem}
              onDownloadFile={onDownloadFile}
              initialRect={{ width: 960, height: 360 }}
            />
          </div>
        </TooltipProvider>
      );
    }

    render(<GridHarness />);

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes.length).toBeGreaterThan(0);
    expect(checkboxes.length).toBeLessThan(items.length);

    expect(screen.getByRole("button", { name: "examples/" })).toBeInTheDocument();
    expect(screen.getByText("90 items")).toBeInTheDocument();
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    expect(screen.getByText(new Date(folderModified).toLocaleDateString())).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "report.pdf" })).toBeInTheDocument();
    expect(screen.getByText("4.0 KB")).toBeInTheDocument();
    expect(screen.getAllByText("Shared")).toHaveLength(2);

    const downloadButtons = screen.getAllByRole("button", { name: "Download" });
    expect(downloadButtons.length).toBe(checkboxes.length - 1);

    fireEvent.click(downloadButtons[0]!);
    expect(onDownloadFile).toHaveBeenCalledWith("report.pdf");
    expect(onOpenItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select examples" }));
    expect(onToggleSelect).toHaveBeenCalledWith("examples/", true);
    expect(onOpenItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "examples/" }));
    expect(onOpenItem).toHaveBeenCalledWith(items[0]);
  });

  it("caps initial JsonTreeViewer children at 100 and reveals more on demand", () => {
    const items = Array.from({ length: 250 }, (_, idx) => `item-${idx}`);
    render(<JsonTreeViewer raw={JSON.stringify(items)} />);

    expect(screen.getByText('"item-0"')).toBeInTheDocument();
    expect(screen.getByText('"item-99"')).toBeInTheDocument();
    expect(screen.queryByText('"item-100"')).not.toBeInTheDocument();

    const showMoreBtn = screen.getByRole("button", { name: /show 150 more \(150 remaining\)/i });
    fireEvent.click(showMoreBtn);

    expect(screen.getByText('"item-249"')).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /show .* more/i })).not.toBeInTheDocument();
  });

  it("creates a passcode-protected share link with expiry and max downloads", async () => {
    const createSpy = vi.spyOn(sharesApi, "create").mockResolvedValue({
      share: {
        id: "sh_1",
        token: "tok123456",
        url: "https://kova.example/s/tok123456",
        targetKind: "folder",
        mode: "download",
        passwordProtected: true,
        expiresAt: Date.now() + 24 * 3600_000,
        maxDownloads: 5,
      },
    });

    const onChanged = vi.fn();

    try {
      render(
        <ShareLinkDialog
          open
          onOpenChange={() => {}}
          target={{
            connectionId: "conn_1",
            connectionName: "prod-r2",
            bucket: "assets",
            prefix: "releases/",
            targetKind: "folder",
          }}
          onChanged={onChanged}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Generate" }));
      const passcodeInput = screen.getByLabelText<HTMLInputElement>("Passcode (optional)");
      const generated = passcodeInput.value;
      expect(generated).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}$/);

      fireEvent.click(screen.getByRole("button", { name: "24h" }));
      fireEvent.change(screen.getByLabelText("Max downloads"), { target: { value: "5" } });
      fireEvent.click(screen.getByRole("button", { name: "Create share link" }));

      expect(await screen.findByText("Share link ready")).toBeInTheDocument();
      expect(screen.getByText("https://kova.example/s/tok123456")).toBeInTheDocument();
      expect(screen.getByText(generated)).toBeInTheDocument();

      expect(createSpy).toHaveBeenCalledWith({
        connectionId: "conn_1",
        bucket: "assets",
        prefix: "releases/",
        targetKind: "folder",
        mode: "download",
        password: generated,
        expiresInHours: 24,
        maxDownloads: 5,
      });
      expect(onChanged).toHaveBeenCalledTimes(1);
    } finally {
      createSpy.mockRestore();
    }
  });

  it("removes an active passcode when editing an existing share link", async () => {
    const existing: ShareLinkDto = {
      id: "sh_2",
      token: "tok999",
      url: "https://kova.example/s/tok999",
      connectionId: "conn_1",
      bucket: "assets",
      prefix: "report.pdf",
      targetKind: "object",
      mode: "download",
      passwordProtected: true,
      expiresAt: Date.now() + 72 * 3600_000,
      maxDownloads: null,
      downloadCount: 2,
      createdBy: "usr_1",
      createdAt: Date.now() - 3600_000,
    };

    const updateSpy = vi.spyOn(sharesApi, "update").mockResolvedValue({
      share: {
        ...existing,
        passwordProtected: false,
      },
    });

    const onOpenChange = vi.fn();
    const onChanged = vi.fn();

    try {
      render(
        <ShareLinkDialog
          open
          onOpenChange={onOpenChange}
          existingShare={existing}
          onChanged={onChanged}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: /Remove passcode/i }));
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

      await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));

      expect(updateSpy).toHaveBeenCalledWith("sh_2", {
        mode: "download",
        password: null,
        maxDownloads: null,
      });
      expect(onChanged).toHaveBeenCalledTimes(1);
    } finally {
      updateSpy.mockRestore();
    }
  });

  it("formats bookmark bucket and parent-path context accurately", () => {
    const baseBm: BookmarkDto = {
      id: "bm_1",
      userId: "u1",
      connectionId: "c1",
      bucket: "kova",
      prefix: "",
      label: "kova",
      position: 0,
    };

    expect(formatBookmarkContext(baseBm)).toEqual({
      subtitle: "bucket root",
      fullPath: "kova/",
    });

    expect(
      formatBookmarkContext({ ...baseBm, prefix: "elaboraciones/", label: "elaboraciones" }),
    ).toEqual({
      subtitle: "kova",
      fullPath: "kova/elaboraciones/",
    });

    expect(formatBookmarkContext({ ...baseBm, prefix: "examples/audio/", label: "audio" })).toEqual(
      {
        subtitle: "kova / examples",
        fullPath: "kova/examples/audio/",
      },
    );

    expect(
      formatBookmarkContext({ ...baseBm, prefix: "clients/347/", label: "Acme Client" }),
    ).toEqual({
      subtitle: "kova / clients/347",
      fullPath: "kova/clients/347/",
    });

    expect(
      formatBookmarkContext(
        {
          id: "bm_2",
          userId: "u1",
          connectionId: "c2",
          bucket: "db-snapshots",
          prefix: "2026/monthly/",
          label: "monthly",
          position: 1,
        },
        "backups-aws",
        true,
      ),
    ).toEqual({
      subtitle: "backups-aws · db-snapshots / 2026",
      fullPath: "backups-aws · db-snapshots/2026/monthly/",
    });
  });

  it("lists, filters, and renames pinned folders in PinsManagerDialog", async () => {
    const conns: ConnectionDto[] = [
      {
        id: "c1",
        name: "kova-r2",
        provider: "cloudflare-r2",
        iconKind: "monogram",
        iconValue: "KR",
        iconColor: "signal",
        endpoint: "https://r2.example.com",
        region: "auto",
        forcePathStyle: false,
        proxyMode: false,
        publicBaseUrl: null,
        allowedBuckets: null,
        capabilities: null,
        lastTestedAt: null,
        accessKeyPreview: "AKIA...0001",
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "c2",
        name: "backups-aws",
        provider: "aws-s3",
        iconKind: "monogram",
        iconValue: "BA",
        iconColor: "concrete",
        endpoint: "https://s3.us-east-1.amazonaws.com",
        region: "us-east-1",
        forcePathStyle: false,
        proxyMode: false,
        publicBaseUrl: null,
        allowedBuckets: null,
        capabilities: null,
        lastTestedAt: null,
        accessKeyPreview: "AKIA...0002",
        createdAt: 2,
        updatedAt: 2,
      },
    ];

    const pins: BookmarkDto[] = [
      {
        id: "b1",
        userId: "u1",
        connectionId: "c1",
        bucket: "media-bucket",
        prefix: "examples/audio/",
        label: "audio",
        position: 0,
      },
      {
        id: "b2",
        userId: "u1",
        connectionId: "c2",
        bucket: "cold-archive",
        prefix: "2026/",
        label: "2026",
        position: 1,
      },
    ];

    const onOpenChange = vi.fn();
    const onJumpBookmark = vi.fn();
    const onRenameBookmark = vi.fn().mockResolvedValue(undefined);
    const onDeleteBookmark = vi.fn();

    render(
      <TooltipProvider>
        <PinsManagerDialog
          open
          onOpenChange={onOpenChange}
          bookmarks={pins}
          connections={conns}
          activeConnectionId="c1"
          activeBucket="media-bucket"
          activePrefix="examples/audio/"
          onJumpBookmark={onJumpBookmark}
          onRenameBookmark={onRenameBookmark}
          onDeleteBookmark={onDeleteBookmark}
          onReorderBookmarks={vi.fn()}
        />
      </TooltipProvider>,
    );

    // One list in sidebar order, each pin showing its connection, bucket and path.
    const rows = within(screen.getByRole("list", { name: "Pinned folders" })).getAllByRole(
      "listitem",
    );

    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("kova-r2 · media-bucket/examples/audio/"),
      expect.stringContaining("backups-aws · cold-archive/2026/"),
    ]);
    expect(screen.getByRole("button", { name: "Reorder audio" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter pinned folders"), {
      target: { value: "cold-archive" },
    });

    expect(screen.queryByText(/media-bucket/)).not.toBeInTheDocument();
    expect(screen.getByText(/cold-archive/)).toBeInTheDocument();
    // Filtered lists can't be reordered.
    expect(screen.queryByRole("button", { name: "Reorder 2026" })).not.toBeInTheDocument();
    expect(screen.getByText("Clear the filter to reorder pins.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Rename 2026" }));
    fireEvent.change(screen.getByLabelText("Pin label"), {
      target: { value: "Archive 2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save pin name" }));

    await vi.waitFor(() => expect(onRenameBookmark).toHaveBeenCalledWith("b2", "Archive 2026"));
    await vi.waitFor(() => expect(screen.queryByLabelText("Pin label")).not.toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Filter pinned folders"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Open" })[0]!);
    expect(onJumpBookmark).toHaveBeenCalledWith(pins[0]);

    fireEvent.click(screen.getByRole("button", { name: "Unpin audio" }));
    expect(onDeleteBookmark).toHaveBeenCalledWith("b1");
  });

  it("resolves share URLs against browser origin only when server returned a loopback URL", () => {
    expect(
      resolveShareUrl(
        { token: "tok123", url: "http://localhost:3000/s/tok123" },
        "http://localhost:5173",
      ),
    ).toBe("http://localhost:5173/s/tok123");

    expect(
      resolveShareUrl(
        { token: "tok123", url: "http://localhost:3000/s/tok123" },
        "https://files.example.com",
      ),
    ).toBe("https://files.example.com/s/tok123");

    expect(
      resolveShareUrl(
        { token: "tok123", url: "https://files.example.com/s/tok123" },
        "http://localhost:5173",
      ),
    ).toBe("https://files.example.com/s/tok123");

    expect(
      resolveShareUrl(
        { token: "tok123", url: "http://localhost:3000/s/tok123" },
        "http://localhost:3000",
      ),
    ).toBe("http://localhost:3000/s/tok123");

    expect(
      resolveShareUrl({ token: "tok123", url: "not-a-valid-url" }, "https://files.example.com"),
    ).toBe("https://files.example.com/s/tok123");
  });

  it("keeps Share link ready view visible when parent populates existingShare after create", async () => {
    const createdShare: ShareLinkDto = {
      id: "sh_created",
      token: "Fg8uIpSNRDlKhJ8m",
      url: "https://kova.example/s/Fg8uIpSNRDlKhJ8m",
      connectionId: "conn_1",
      bucket: "kova",
      prefix: "examples/3d/sample.gltf",
      targetKind: "object",
      mode: "download",
      passwordProtected: true,
      expiresAt: Date.now() + 7 * 24 * 3600_000,
      maxDownloads: null,
      downloadCount: 0,
      createdBy: "usr_1",
      createdAt: Date.now(),
    };

    const createSpy = vi.spyOn(sharesApi, "create").mockResolvedValue({
      share: {
        id: createdShare.id,
        token: createdShare.token,
        url: createdShare.url,
        targetKind: createdShare.targetKind,
        mode: createdShare.mode,
        passwordProtected: createdShare.passwordProtected,
        expiresAt: createdShare.expiresAt,
        maxDownloads: createdShare.maxDownloads,
      },
    });

    function StatefulHost() {
      const [existing, setExisting] = useState<ShareLinkDto | null>(null);

      return (
        <ShareLinkDialog
          open
          onOpenChange={() => {}}
          target={{
            connectionId: "conn_1",
            connectionName: "kova",
            bucket: "kova",
            prefix: "examples/3d/sample.gltf",
            targetKind: "object",
          }}
          existingShare={existing}
          onChanged={() => {
            setExisting(createdShare);
          }}
        />
      );
    }

    try {
      render(<StatefulHost />);

      fireEvent.click(screen.getByRole("button", { name: "Generate" }));

      const passcodeInput = screen.getByLabelText<HTMLInputElement>("Passcode (optional)");
      const generated = passcodeInput.value;

      fireEvent.click(screen.getByRole("button", { name: "Create share link" }));

      expect(await screen.findByText("Share link ready")).toBeInTheDocument();
      expect(screen.queryByText("Manage share link")).not.toBeInTheDocument();
      expect(screen.getByText(createdShare.url)).toBeInTheDocument();
      expect(screen.getByText(generated)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy link & passcode" })).toBeInTheDocument();
    } finally {
      createSpy.mockRestore();
    }
  });

  it("renames and validates object keys in RenameObjectDialog", async () => {
    const renameSpy = vi.spyOn(objectsApi, "rename");
    const onOpenChange = vi.fn();
    const onRenamed = vi.fn();

    try {
      render(
        <RenameObjectDialog
          open
          onOpenChange={onOpenChange}
          connectionId="conn_1"
          bucket="kova"
          objectKey="examples/code/sample.zig"
          onRenamed={onRenamed}
        />,
      );

      const input = screen.getByLabelText<HTMLInputElement>("File path");

      expect(input.value).toBe("examples/code/sample.zig");
      expect(screen.getByRole("button", { name: "Rename" })).toBeDisabled();

      fireEvent.change(input, { target: { value: "examples/code/" } });
      fireEvent.click(screen.getByRole("button", { name: "Rename" }));

      expect(await screen.findByRole("alert")).toHaveTextContent('File path cannot end with "/".');
      expect(renameSpy).not.toHaveBeenCalled();

      fireEvent.change(input, { target: { value: "archive/sample.zig" } });

      const moveBtn = screen.getByRole("button", { name: "Move file" });

      expect(moveBtn).not.toBeDisabled();

      renameSpy.mockRejectedValueOnce(new ApiError(403, "FORBIDDEN", "Permission denied"));
      fireEvent.click(moveBtn);

      expect(await screen.findByRole("alert")).toHaveTextContent("Permission denied");
      expect(onOpenChange).not.toHaveBeenCalledWith(false);

      renameSpy.mockResolvedValueOnce({ ok: true, key: "examples/code/main.zig" });
      fireEvent.change(input, { target: { value: "examples/code/main.zig" } });
      fireEvent.click(screen.getByRole("button", { name: "Rename" }));

      await vi.waitFor(() => {
        expect(renameSpy).toHaveBeenCalledWith({
          connectionId: "conn_1",
          bucket: "kova",
          sourceKey: "examples/code/sample.zig",
          destKey: "examples/code/main.zig",
        });
      });

      expect(onRenamed).toHaveBeenCalledWith("examples/code/main.zig");
      expect(onOpenChange).toHaveBeenCalledWith(false);
    } finally {
      renameSpy.mockRestore();
    }
  });

  it("formats activity log action codes into readable labels", () => {
    expect(formatActivityAction("share.create")).toBe("Share created");
    expect(formatActivityAction("object.upload")).toBe("File uploaded");
    expect(formatActivityAction("share.unlock_failed")).toBe("Failed passcode");
    expect(formatActivityAction("custom.event_name")).toBe("Custom event name");
  });

  it("labels auth, connection and bucket audit events and shows the sign-in method", () => {
    expect(formatActivityAction("auth.sign_in", { method: "passkey" })).toBe("Signed in · passkey");
    expect(formatActivityAction("auth.sign_in_failed", { method: "oidc" })).toBe(
      "Sign-in failed · SSO",
    );
    expect(formatActivityAction("connection.update", { method: "passkey" })).toBe(
      "Connection updated",
    );
    expect(formatActivityAction("bucket.cors_update")).toBe("CORS applied");
    expect(formatActivityAction("multipart.cleanup")).toBe("Uploads cleaned up");
  });

  it("labels folder jobs and bulk renames by what they touched", () => {
    expect(formatActivityAction("object.move", { dest_key: "b/a.txt" })).toBe("File moved");
    expect(formatActivityAction("object.move", { mode: "folder-job" })).toBe("Folder moved");
    expect(formatActivityAction("object.delete", { mode: "folder-job" })).toBe("Folder deleted");
    expect(formatActivityAction("object.delete", { prefixes_count: 1 })).toBe("Folder deleted");
    expect(formatActivityAction("object.delete", { prefixes_count: 0 })).toBe("File deleted");
    expect(formatActivityAction("object.rename", { mode: "bulk-rename" })).toBe("Files renamed");
    expect(formatActivityAction("object.rename")).toBe("File renamed");
  });

  it("filters, selects, and accepts custom values in Combobox", async () => {
    const options = [
      { value: "c1", label: "Cloudflare R2" },
      { value: "c2", label: "Backblaze B2" },
    ];

    function ComboboxHarness() {
      const [val, setVal] = useState("c1");

      return (
        <Combobox
          aria-label="Storage connection"
          options={options}
          value={val}
          onValueChange={setVal}
          allowCustom
          searchPlaceholder="Search connections..."
        />
      );
    }

    render(<ComboboxHarness />);

    const trigger = screen.getByRole("combobox", { name: "Storage connection" });

    expect(trigger).toHaveTextContent("Cloudflare R2");

    fireEvent.click(trigger);

    const searchInput = await screen.findByPlaceholderText("Search connections...");
    fireEvent.change(searchInput, { target: { value: "Backblaze" } });

    fireEvent.click(await screen.findByText("Backblaze B2"));
    expect(trigger).toHaveTextContent("Backblaze B2");

    fireEvent.click(trigger);

    const customSearchInput = await screen.findByPlaceholderText("Search connections...");
    fireEvent.change(customSearchInput, { target: { value: "my-custom-bucket" } });

    fireEvent.click(await screen.findByText(/Use .my-custom-bucket./));
    expect(trigger).toHaveTextContent("my-custom-bucket");
  });

  it("multi-selects items, renders removable chips, and clears selection in MultiCombobox", async () => {
    const bucketOptions = [
      { value: "kova", label: "kova" },
      { value: "abraham", label: "abraham" },
      { value: "backups", label: "backups" },
    ];

    function MultiHarness() {
      const [vals, setVals] = useState<string[]>([]);

      return (
        <MultiCombobox
          aria-label="Select buckets"
          options={bucketOptions}
          values={vals}
          onValuesChange={setVals}
          placeholder="All buckets"
          searchPlaceholder="Search buckets..."
          clearLabel="All buckets"
        />
      );
    }

    render(<MultiHarness />);

    const trigger = screen.getByRole("combobox", { name: "Select buckets" });

    expect(trigger).toHaveTextContent("All buckets");

    fireEvent.click(trigger);

    fireEvent.click(await screen.findByRole("option", { name: "kova" }));
    fireEvent.click(await screen.findByRole("option", { name: "abraham" }));

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    expect(await screen.findByRole("button", { name: "Remove kova" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove abraham" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove kova" }));

    expect(screen.queryByRole("button", { name: "Remove kova" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove abraham" })).toBeInTheDocument();

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("option", { name: "All buckets" }));

    expect(screen.queryByRole("button", { name: "Remove abraham" })).not.toBeInTheDocument();
    expect(trigger).toHaveTextContent("All buckets");
  });

  it("expands DraftScopeRule buckets into per-bucket API scopes in expandScopeRules", () => {
    expect(
      expandScopeRules([
        {
          connectionId: "conn_1",
          buckets: [],
          prefix: "  reports/ ",
          permissions: ["objects:read"],
        },
        {
          connectionId: "conn_2",
          buckets: ["kova", "abraham"],
          prefix: "client-a/",
          permissions: ["objects:read", "objects:upload"],
        },
      ]),
    ).toEqual([
      {
        connectionId: "conn_1",
        bucket: null,
        prefix: "reports/",
        permissions: ["objects:read"],
      },
      {
        connectionId: "conn_2",
        bucket: "kova",
        prefix: "client-a/",
        permissions: ["objects:read", "objects:upload"],
      },
      {
        connectionId: "conn_2",
        bucket: "abraham",
        prefix: "client-a/",
        permissions: ["objects:read", "objects:upload"],
      },
    ]);
  });
});
