# Kova

> **Your buckets. One clean view.**
> A fast, lightweight, self-hosted S3 & R2 object storage client in one container. Open-source (MIT), zero telemetry, built by [Rushlight Lab](https://rushlightlab.com/).

## Quick Start

```bash
docker run -d \
  --name kova \
  -p 3000:3000 \
  -e KOVA_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  -e KOVA_BASE_URL="http://localhost:3000" \
  -v kova_data:/data \
  ghcr.io/rushlightlab/kova:latest
```

Open `http://localhost:3000/setup` to create your initial Admin account.

## Development

```bash
bun install
bun run dev
```

- `bun run typecheck` — Strict TypeScript check across all workspaces (Turborepo)
- `bun run build` — Production Vite SPA + Bun server bundle
- `bun run test` — Server API tests (`bun test`) + Web component tests (`Vitest`)
