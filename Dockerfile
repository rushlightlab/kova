# syntax=docker/dockerfile:1.7

ARG BUN_VERSION=1.4.5

FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION}-alpine AS base
WORKDIR /app

FROM base AS deps
COPY package.json bun.lock ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=kova-bun-cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

FROM deps AS build-web
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web/tsconfig.json apps/web/vite.config.ts apps/web/index.html apps/web/
COPY apps/web/public apps/web/public
COPY apps/web/src apps/web/src
RUN cd /app/apps/web && bun run build && \
    find /app/apps/web/dist -type d -exec chmod 755 {} + && \
    find /app/apps/web/dist -type f -exec chmod 444 {} +

FROM deps AS build-server
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/server/tsconfig.json apps/server/
COPY apps/server/src apps/server/src
RUN cd /app/apps/server && bun run build && \
    mkdir -p /runtime/data && \
    chmod 750 /runtime/data && \
    find /app/apps/server/dist -type d -exec chmod 755 {} + && \
    find /app/apps/server/dist -type f -exec chmod 444 {} +

FROM deps AS test
COPY tsconfig.base.json turbo.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web
RUN bun run typecheck && bun run test

FROM oven/bun:${BUN_VERSION}-distroless AS runner
WORKDIR /app

ARG VERSION=dev
ARG REVISION=unknown

LABEL org.opencontainers.image.title="Kova" \
      org.opencontainers.image.description="Self-hosted S3 and R2 object storage client in one container" \
      org.opencontainers.image.url="https://kova.rushlightlab.com" \
      org.opencontainers.image.source="https://github.com/rushlightlab/kova" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"

ENV NODE_ENV=production \
    KOVA_PORT=3000 \
    KOVA_DB_PATH=/data/kova.db

COPY --from=build-server --chown=65532:65532 /runtime/data /data
COPY --from=build-server --chown=0:0 /app/apps/server/dist ./apps/server/dist
COPY --from=build-web --chown=0:0 /app/apps/web/dist ./apps/web/dist

USER 65532:65532
EXPOSE 3000
VOLUME ["/data"]
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/bun", "-e", "fetch('http://127.0.0.1:' + (process.env.KOVA_PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT []
CMD ["/usr/local/bin/bun", "apps/server/dist/index.js"]
