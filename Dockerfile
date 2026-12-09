# syntax=docker/dockerfile:1
# syncwatch: one Node process. Fastify + Socket.IO (apps/api) serves the Vite SPA (apps/web/dist) and the static
# landing. dbmate rides in the image, so schema and code are one commit. Plain public registry, no build secrets:
# `docker build .` works on a clean machine. Every image is pinned by its multi-arch digest; Dependabot moves the pins.

FROM amacneil/dbmate:2.38.2@sha256:fb4fe7cabfe98cf864d63ce083867f3c303a8c1a022fcd69081439425706e909 AS dbmate

# ── pnpm store from the lock ────────────────────────────────────────────────
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

# ── api: build and gates ────────────────────────────────────────────────────
FROM base AS build
COPY tsconfig.base.json .env.example ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/web/package.json ./apps/web/package.json
RUN pnpm install --offline --frozen-lockfile --filter "@syncwatch/api..." --filter "{.}"
# esbuild erases types, so typecheck is its own gate.
RUN pnpm --filter @syncwatch/api run typecheck \
 && pnpm --filter @syncwatch/api run test
RUN pnpm --filter @syncwatch/api run build

# ── web: the SPA and the landing (runs only because the runtime copies from it) ──
FROM base AS web
COPY packages ./packages
COPY .oxlintrc.json ./
COPY apps/web ./apps/web
COPY apps/api/package.json ./apps/api/package.json
COPY scripts ./scripts
RUN pnpm install --offline --frozen-lockfile --filter "@syncwatch/web..." --filter "{.}"
# Gates: types, the a11y lint, the token contrast test, then the build with its entry budget.
RUN pnpm --filter @syncwatch/web run typecheck \
 && pnpm --filter @syncwatch/web run lint \
 && pnpm --filter @syncwatch/web run test \
 && pnpm --filter @syncwatch/web run build
# Licence texts of every package the SPA ships.
RUN pnpm --filter @syncwatch/web licenses list --prod --json > /tmp/licenses.json \
 && node scripts/notices.mjs /tmp/licenses.json apps/web/dist/third-party-licenses.txt apps/web/public/fonts/OFL-geist.txt

# ── production dependencies of the api only ─────────────────────────────────
# `pnpm fetch` above fills node_modules/.pnpm with the WHOLE lock; without the rm the runtime would carry it.
FROM base AS prod-deps
COPY packages ./packages
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN rm -rf node_modules \
 && pnpm install --offline --frozen-lockfile --prod --filter @syncwatch/api

# ── runtime ─────────────────────────────────────────────────────────────────
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS runtime
# OS fixes published after the pinned digest; the next digest bump carries them anyway.
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /repo/apps/api
COPY --from=prod-deps /repo/node_modules /repo/node_modules
COPY --from=prod-deps /repo/apps/api/node_modules ./node_modules
COPY apps/api/package.json ./
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=web /repo/apps/web/dist /repo/apps/web/dist
COPY --from=dbmate /usr/local/bin/dbmate /usr/local/bin/dbmate
COPY apps/api/db/migrations ./db/migrations
COPY LICENSE NOTICE /repo/

# The process is `node` only; npm, npx, corepack and yarn would only add scanner findings.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg

# The uploads volume mounts here; the directory belongs to the process, the code stays root's and read-only.
RUN install -d -o node -g node /app/uploads

ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=2s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health/live').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/index.js"]
