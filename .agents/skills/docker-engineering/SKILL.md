---
name: docker-engineering
description: Build minimal, non-root, multi-stage Docker images with health checks and graceful shutdown. Use when writing Dockerfiles, compose files, or debugging images.
---

# Docker Engineering

## Purpose

Ship a small, secure, reproducible gateway image that starts fast, stops
cleanly, and never contains secrets.

## When to use it

- Writing or changing `Dockerfile`, `.dockerignore`, `compose*.yml`.
- Debugging image size, build failures, or health-check behaviour.
- Adding runtime config (ports, env vars, volumes).
- Reviewing an image for security (user, secrets, attack surface).

## Engineering principles

- Multi-stage: builder (deps + `tsc`) → runtime (compiled JS + prod deps).
- Non-root runtime user; minimal base (`node:<lts>-slim` with justification).
- No secrets in layers; no dev dependencies or build tools in final image.
- `HEALTHCHECK` on `/health`; graceful shutdown on `SIGTERM`/`SIGINT`.
- Pin base image digests/tags; document every exposed port and env var.

## Step-by-step workflow

1. Read `package.json` scripts and `.env.example` to know build/runtime needs.
2. Builder stage: install (ci), build, prune dev deps or reinstall prod-only.
3. Runtime stage: copy build output + `package.json`/lockfile, `npm ci
   --omit=dev`, add non-root user, set `WORKDIR`, `EXPOSE`, `HEALTHCHECK`.
4. Verify: `docker build -t gateway:local .`, `docker run --rm` with test env,
   curl `/health` and `/ready`, test `docker stop` drains cleanly.
5. Compose (later): gateway + redis + stub upstream on an isolated network;
   document required env in README.
6. Report image size and build output; never claim verification without logs.

## Project-specific guidance

- Do not create images in Phase 0 — this skill prepares Phase 9 work.
- Expected runtime env (finalize in Phase 1): `PORT`, `LOG_LEVEL`,
  `TRUST_PROXY`, upstream map, `REDIS_URL`, auth config. All in `.env.example`.
- Signal handling must close the HTTP server and Redis clients before exit.
- `.dockerignore` must exclude `node_modules`, `*.log`, `.env`, `.git`, tests.

## Common mistakes

- `COPY . .` without `.dockerignore` bloating the image.
- Running as root or with `--privileged`.
- Baking `.env` or keys into the image.
- Health check hitting a proxied route instead of local `/health`.

## Verification checklist

- [ ] `docker build` succeeds; final stage has no dev deps.
- [ ] Container runs as non-root (`whoami` / `USER` check).
- [ ] `/health` and `/ready` respond correctly.
- [ ] `docker stop` shuts down gracefully within timeout.
- [ ] No secrets in `docker history` / layers.

## Relevant documentation

- <https://docs.docker.com/build/building/multi-stage/>
- <https://docs.docker.com/reference/dockerfile/#healthcheck>
- <https://nodejs.org/en/docs/guides/nodejs-docker-webapp>
