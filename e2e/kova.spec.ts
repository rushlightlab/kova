import { expect, test } from "@playwright/test";

test.describe("Kova Full-Stack E2E", () => {
  test.describe.configure({ mode: "serial" });

  test("first-run /setup -> Admin bootstrap -> workspace & theme toggle", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const statusRes = await page.request.get("/api/auth/setup-status");
    const { needsSetup } = (await statusRes.json()) as { needsSetup: boolean };

    if (needsSetup) {
      await page.goto("/setup");
      await expect(page.getByText("Initialize your instance")).toBeVisible();
      await page.fill("#setup-name", "E2E Admin");
      await page.fill("#setup-email", "admin@e2e.local");
      await page.fill("#setup-password", "KovaE2EAdmin#2026!");
      await page.fill("#setup-confirm-password", "KovaE2EAdmin#2026!");
      await page.click('button[type="submit"]');
      await page.waitForURL("**/");
    } else {
      await page.goto("/login");
      await page.fill("#login-email", "admin@e2e.local");
      await page.fill("#login-password", "KovaE2EAdmin#2026!");
      await page.click('button[type="submit"]');
      await page.waitForURL("**/");
    }

    await expect(page.getByText("kova", { exact: true })).toBeVisible();

    // Open Command Palette via Ctrl+K
    await page.keyboard.press("Control+k");
    await expect(page.getByPlaceholder(/Search indexed files/i)).toBeVisible();
    await page.keyboard.press("Escape");

    expect(pageErrors).toEqual([]);
  });

  test("registers and signs in with a WebAuthn passkey", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
      },
    });

    await page.goto("/login");
    await page.fill("#login-email", "admin@e2e.local");
    await page.fill("#login-password", "KovaE2EAdmin#2026!");
    await page.click('button[type="submit"]');
    await page.waitForURL("**/");

    await page.goto("/settings/profile");
    await expect(page.getByText("Passkeys (0)")).toBeVisible();
    await page.getByRole("button", { name: "Register passkey" }).click();
    await expect(page.getByText("Passkeys (1)")).toBeVisible();

    await page.evaluate(async () => {
      await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    });

    await page.goto("/login");
    await page.getByRole("button", { name: "Sign in with Passkey" }).click();
    await page.waitForURL("**/");
    await expect(page.getByText("kova", { exact: true })).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test("/api/health returns ok", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.ok()).toBe(true);
    const json = (await res.json()) as { status: string; db: string };
    expect(json.status).toBe("ok");
    expect(json.db).toBe("ok");
  });
});
