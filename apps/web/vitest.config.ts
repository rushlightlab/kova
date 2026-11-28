import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

function readAppVersion(): string {
  const raw = readFileSync(resolve(import.meta.dirname, "../../package.json"), "utf8");
  // SAFETY: root package.json is a JSON object with a top-level semver version string.
  const pkg = JSON.parse(raw) as { version?: string };

  return pkg.version ?? "0.0.0";
}

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion()),
  },
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/tests/setup.ts"],
    globals: true,
  },
});
