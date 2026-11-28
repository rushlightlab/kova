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
  afterEach(() => vi.unstubAllGlobals());

  const request = { connectionId: "c1", bucket: "b1", keys: ["a.txt"], filename: "b1.zip" };

  it("streams the archive to the chosen file when the browser can save directly", async () => {
    const chunks: Uint8Array[] = [];
    vi.stubGlobal(
      "fetch",
      async () => new Response(new Uint8Array([80, 75, 3, 4]), { status: 200 }),
    );

    // SAFETY: a window stand-in that inherits jsdom's window and adds the save picker.
    const win = Object.assign(Object.create(window) as Window, {
      showSaveFilePicker: async () => ({
        createWritable: async () =>
          new WritableStream<Uint8Array>({
            write: (chunk) => {
              chunks.push(chunk);
            },
          }),
      }),
    });

    expect(await downloadZip(request, win)).toBe(true);
    expect(chunks.flatMap((c) => Array.from(c))).toEqual([80, 75, 3, 4]);
  });

  it("does nothing when the save dialog is cancelled", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    // SAFETY: a window stand-in that inherits jsdom's window and adds the save picker.
    const win = Object.assign(Object.create(window) as Window, {
      showSaveFilePicker: async () => {
        throw new DOMException("cancelled", "AbortError");
      },
    });

    expect(await downloadZip(request, win)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("surfaces the server error message", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({ error: "Selected files exceed the 512 MiB ZIP archive limit." }),
          {
            status: 413,
          },
        ),
    );

    // SAFETY: a window stand-in that inherits jsdom's window and adds the save picker.
    const win = Object.assign(Object.create(window) as Window, {
      showSaveFilePicker: async () => ({ createWritable: async () => new WritableStream() }),
    });

    await expect(downloadZip(request, win)).rejects.toThrow("512 MiB");
  });
});
