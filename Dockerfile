# syntax=docker/dockerfile:1
#
# Secure API Gateway — multi-stage production image.
#
# Design (see docs/architecture-decisions/0009-docker.md):
# - builder: full toolchain (npm ci + tsc), pruned to prod deps at the end.
# - runtime: app code + prod node_modules only, non-root user, no build tools.
# - PID 1 is `node` directly (exec-form ENTRYPOINT, no shell wrapper), and the
#   app handles SIGTERM/SIGINT itself (see src/server.ts) — so `docker stop`
#   drains gracefully with no init system required.
# - No secrets are baked in: all runtime config arrives via environment.
#   Never COPY .env files or keys into this image.

ARG NODE_VERSION=22-bookworm-slim

FROM node:${NODE_VERSION} AS builder
WORKDIR /app
COPY package.json package-lock.json ./
# Reproducible install from the lockfile. No postinstall scripts in our tree,
# but --ignore-scripts keeps future dependency surprises out of the build.
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/
RUN npm run build \
  && npm prune --omit=dev

FROM node:${NODE_VERSION} AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup --system --gid 1001 gateway \
  && adduser --system --uid 1001 --ingroup gateway --home /app gateway
COPY --from=builder --chown=gateway:gateway /app/dist ./dist
COPY --from=builder --chown=gateway:gateway /app/node_modules ./node_modules
COPY --from=builder --chown=gateway:gateway /app/package.json ./package.json
USER gateway
EXPOSE 3000
# Liveness probe against the local /health endpoint (never proxied, no deps).
# Uses process.env.PORT so non-default ports keep working.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"
ENTRYPOINT ["node", "dist/index.js"]
