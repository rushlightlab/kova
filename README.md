# Kova

[![CI](https://github.com/rushlightlab/kova/actions/workflows/ci.yml/badge.svg)](https://github.com/rushlightlab/kova/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/rushlightlab/kova?sort=semver)](https://github.com/rushlightlab/kova/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

> **Your buckets. One clean view.**
> A fast, lightweight, self-hosted S3 & R2 object storage client in one container. Open-source (MIT), zero telemetry, built by [Rushlight Lab](https://rushlightlab.com/).

Documentation: **[kova.rushlightlab.com](https://kova.rushlightlab.com)**

## Quick Start

Create `kova.env` once. It holds your encryption key, so the same key is used every time the container starts (without it, saved storage credentials can't be decrypted):

```bash
# Skips if kova.env already exists, so re-running never replaces your key
test -e kova.env || printf 'KOVA_BASE_URL=http://localhost:3000\nKOVA_ENCRYPTION_KEY=%s\n' \
  "$(openssl rand -hex 32)" > kova.env
chmod 600 kova.env
```

Then run Kova with that file:

```bash
docker run -d --name kova \
  --restart unless-stopped \
  --env-file kova.env \
  -p 127.0.0.1:3000:3000 \
  -v kova_data:/data \
  ghcr.io/rushlightlab/kova:0.3
```

Keep `kova.env` somewhere safe, such as a password manager. To upgrade, pull the new image and re-run the same command with the same `kova.env` and `kova_data` volume.

Open `http://localhost:3000/setup` from localhost to create your initial Admin account (or pass `KOVA_ADMIN_EMAIL` and `KOVA_ADMIN_PASSWORD` on public/headless deployments so `/setup` is skipped automatically).

For a hardened Docker Compose setup with read-only root filesystem, dropped capabilities, and reverse-proxy notes, see [`docker-compose.example.yml`](./docker-compose.example.yml) and [`SECURITY.md`](./SECURITY.md).

## Supported Storage Providers

10 built-in presets with non-destructive capability probing (`ListBuckets`, `ListObjectsV2`, `GetBucketCors`) and streaming Proxy Fallback when bucket CORS cannot be modified:

- **Cloudflare R2**
- **AWS S3**
- **Backblaze B2**
- **MinIO** (uses server-wide `MINIO_API_CORS_ALLOW_ORIGIN` or Proxy Fallback)
- **Garage**
- **RustFS**
- **DigitalOcean Spaces**
- **Wasabi**
- **Hetzner Object Storage**
- **Custom S3 Endpoint** (any S3-compatible service such as SeaweedFS, VersityGW, Ceph RGW)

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
- [`RELEASE.md`](./RELEASE.md) — Full release checklist (versioning, changelog, tagging, and publishing + docs site)
