# Kova

> **Your buckets. One clean view.**
> A fast, lightweight, self-hosted S3 & R2 object storage client in one container. Open-source (MIT), zero telemetry, built by [Rushlight Lab](https://rushlightlab.com/).

## Quick Start

```bash
docker run -d \
  --name kova \
  -p 127.0.0.1:3000:3000 \
  -e KOVA_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  -e KOVA_BASE_URL="http://localhost:3000" \
  -v kova_data:/data \
  ghcr.io/rushlightlab/kova:latest
```

Open `http://localhost:3000/setup` from localhost to create your initial Admin account (or pass `KOVA_ADMIN_EMAIL` and `KOVA_ADMIN_PASSWORD` on public/headless deployments so `/setup` is skipped automatically).

## Supported File Previews

Kova previews **100+ formats** inline in the Inspector and in a Fullscreen Lightbox (with heavy viewers lazy-loaded on demand):

- **Images**: `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif`, `.gif`, `.ico`, `.bmp`, `.svg` + client-decoded `.heic`, `.heif`, `.tif`, `.tiff`
- **Documents**: `.pdf` (PDF.js with pagination, zoom, rotate, Fit-to-panel), `.docx` (Mammoth)
- **Spreadsheets & Data**: `.xlsx`, `.xls`, `.ods` (multi-sheet SheetJS), `.csv`, `.tsv`, `.parquet` (HTTP Range Data + Schema tabs), `.sqlite`, `.sqlite3`, `.db` (sql.js WASM)
- **3D Models**: `.glb`, `.gltf`, `.stl`, `.obj` (Three.js orbit viewer + wireframe)
- **Archives**: `.zip` (Archive Inspector with inline text entry preview)
- **Media & Fonts**: `.mp4`, `.webm`, `.mov`, `.mkv`, `.m4v`, `.ogv`, `.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.opus`, `.weba`, `.wma`, `.woff2`, `.woff`, `.ttf`, `.otf`
- **Web, JSON & Code**: `.md`/`.mdx`, `.html`/`.htm` (sandboxed render / source / edit), `.json` (interactive tree / raw / edit), 75+ code/config/subtitle formats with inline edit (`⌘S`) & ETag conflict protection, plus a 1 KB Hex + ASCII peek for any binary file

## Development

```bash
bun install
bun run dev
```

- `bun run typecheck` — Strict TypeScript check across all workspaces (Turborepo)
- `bun run lint` / `bun run lint:fix` — Fast linting with `oxlint`
- `bun run format` / `bun run format:check` — Fast formatting with `oxfmt`
- `bun run build` — Production Vite SPA (with React Compiler) + Bun server bundle
- `bun run test` — Server API tests (`bun test`) + Web component tests (`Vitest`)
