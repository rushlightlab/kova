# syntax=docker/dockerfile:1

FROM oven/bun:1-alpine AS builder
WORKDIR /app

COPY package.json bun.lock turbo.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/

RUN bun install --frozen-lockfile

COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web

RUN bun run build

FROM oven/bun:1-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    KOVA_PORT=3000 \
    KOVA_DB_PATH=/data/kova.db

RUN addgroup -S kova && adduser -S kova -G kova && mkdir -p /data && chown -R kova:kova /data

COPY --from=builder --chown=kova:kova /app/apps/server/dist/index.js ./apps/server/dist/index.js
COPY --from=builder --chown=kova:kova /app/apps/web/dist ./apps/web/dist

USER kova
EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.KOVA_PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "apps/server/dist/index.js"]
