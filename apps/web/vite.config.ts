import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

function readAppVersion(): string {
  const raw = readFileSync(resolve(import.meta.dirname, "../../package.json"), "utf8");
  // SAFETY: root package.json is a JSON object with a top-level semver version string.
  const pkg = JSON.parse(raw) as { version?: string };

  return pkg.version ?? "0.0.0";
}

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion()),
  },
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  optimizeDeps: {
    include: [
      "fflate",
      "xlsx",
      "mammoth/mammoth.browser",
      "hyparquet",
      "hyparquet-compressors",
      "sql.js",
      "utif2",
      "heic2any",
      "three",
      "pdfjs-dist",
      // Lazy editor + QR deps: pre-bundle so first use doesn't trigger a dev full-page reload
      "codemirror",
      "@codemirror/commands",
      "@codemirror/language",
      "@codemirror/merge",
      "@codemirror/state",
      "@codemirror/view",
      "@codemirror/lang-css",
      "@codemirror/lang-html",
      "@codemirror/lang-javascript",
      "@codemirror/lang-json",
      "@codemirror/lang-markdown",
      "@codemirror/lang-python",
      "@codemirror/lang-sql",
      "@codemirror/lang-xml",
      "@codemirror/lang-yaml",
      "@codemirror/legacy-modes/mode/clike",
      "@codemirror/legacy-modes/mode/diff",
      "@codemirror/legacy-modes/mode/dockerfile",
      "@codemirror/legacy-modes/mode/go",
      "@codemirror/legacy-modes/mode/lua",
      "@codemirror/legacy-modes/mode/properties",
      "@codemirror/legacy-modes/mode/ruby",
      "@codemirror/legacy-modes/mode/rust",
      "@codemirror/legacy-modes/mode/shell",
      "@codemirror/legacy-modes/mode/swift",
      "@codemirror/legacy-modes/mode/toml",
      "@lezer/highlight",
      "uqr",
    ],
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "icons",
              test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
              priority: 20,
            },
            {
              name: "ui-shared",
              test: /[\\/]src[\\/]components[\\/]ui[\\/]/,
              minShareCount: 2,
              priority: 10,
            },
          ],
        },
      },
    },
  },
});
