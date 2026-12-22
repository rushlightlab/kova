import { afterEach, describe, expect, it, vi } from "vitest";
import { isSignedOutError } from "@/components/session-error";
import { ApiError, apiFetch } from "@/lib/api";
import { downloadZip } from "@/lib/zip-download";

function respondWith(body: string | null, status: number, contentType = "application/json") {
  vi.stubGlobal(
    "fetch",
    async () => new Response(body, { status, headers: { "Content-Type": contentType } }),
  );
}

async function failure(path = "/api/test"): Promise<ApiError> {
  try {
    await apiFetch(path);
  } catch (err) {
    if (err instanceof ApiError) return err;

    throw err;
  }

  throw new Error("expected apiFetch to fail");
}

describe("apiFetch error mapping", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps an unreachable server to NETWORK_ERROR (status 0), not a sign-out", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });

    const err = await failure();

    expect(err).toMatchObject({ status: 0, code: "NETWORK_ERROR" });
    expect(isSignedOutError(err)).toBe(false);
  });

  it("maps proxy 502/503/504 to SERVICE_UNAVAILABLE", async () => {
    respondWith("<html>bad gateway</html>", 502, "text/html");

    expect(await failure()).toMatchObject({ status: 502, code: "SERVICE_UNAVAILABLE" });
  });

  it("keeps the server's error code, message and hint", async () => {
    respondWith(
      JSON.stringify({
        error: "Edit permission required",
        code: "FORBIDDEN",
        hint: "Ask an admin",
      }),
      403,
    );

    expect(await failure()).toMatchObject({
      status: 403,
      code: "FORBIDDEN",
      message: "Edit permission required",
      hint: "Ask an admin",
    });
  });

  it("prefers the first validation issue message", async () => {
    respondWith(
      JSON.stringify({ error: "Invalid", issues: [{ message: "Name is required" }] }),
      400,
    );

    expect((await failure()).message).toBe("Name is required");
  });

  it("derives codes from the status when the body has none", async () => {
    respondWith(null, 401);
    const unauthorized = await failure();

    expect(unauthorized.code).toBe("UNAUTHORIZED");
    expect(isSignedOutError(unauthorized)).toBe(true);

    respondWith("oops", 500, "text/plain");
    expect(await failure()).toMatchObject({ code: "INTERNAL_ERROR" });

    respondWith(null, 429);
    expect((await failure()).code).toBe("RATE_LIMITED");
  });

  it("explains origin check failures", async () => {
    respondWith(JSON.stringify({ error: "Invalid origin" }), 403);

    expect(await failure()).toMatchObject({
      message: "Sign-in was blocked by origin security check.",
      hint: "Verify that KOVA_BASE_URL matches the URL in your browser.",
    });
  });
});

describe("ZIP download", () => {
  afterEach(() => {
    vi.unstubAllGlobals();

    for (const frame of document.querySelectorAll("iframe")) frame.remove();
  });

  const request = { connectionId: "c1", bucket: "b1", keys: ["a.txt"], filename: "b1.zip" };

  it("asks for a one-time link and lets the browser download it natively", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];

    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url, init });

      return new Response(JSON.stringify({ url: "/api/objects/zip-link/tok_123", expiresIn: 60 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await downloadZip(request);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/api/objects/zip-link");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual(request);

    const frame = document.querySelector<HTMLIFrameElement>("iframe[data-kova-download]");

    expect(frame?.getAttribute("src")).toBe("/api/objects/zip-link/tok_123");
    expect(frame?.hidden).toBe(true);
  });

  it("surfaces the server error message and starts no download", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            error: "Selected files exceed the 512 MiB ZIP archive limit.",
            code: "PAYLOAD_TOO_LARGE",
          }),
          { status: 413, headers: { "Content-Type": "application/json" } },
        ),
    );

    await expect(downloadZip(request)).rejects.toThrow("512 MiB");
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("forwards AbortSignal and surfaces JSON errors returned inside the hidden iframe", async () => {
    let seenSignal: AbortSignal | undefined;

    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      seenSignal = init?.signal ?? undefined;

      return new Response(JSON.stringify({ url: "/api/objects/zip-link/tok_err", expiresIn: 60 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const controller = new AbortController();
    const errors: string[] = [];

    await downloadZip(request, window, {
      signal: controller.signal,
      onStreamError: (msg) => errors.push(msg),
    });

    expect(seenSignal).toBe(controller.signal);

    const frame = document.querySelector<HTMLIFrameElement>("iframe[data-kova-download]");

    expect(frame).not.toBeNull();

    // Simulate a same-origin JSON error response loaded into the hidden iframe.
    Object.defineProperty(frame!, "contentDocument", {
      configurable: true,
      value: {
        body: {
          textContent: JSON.stringify({
            error: "This download link has expired or was already used.",
            code: "ZIP_LINK_EXPIRED",
          }),
        },
      },
    });

    frame?.dispatchEvent(new Event("load"));

    expect(errors).toEqual(["This download link has expired or was already used."]);
    expect(document.querySelector("iframe[data-kova-download]")).toBeNull();
  });
});
