# ADR 0009 — Docker image and Compose stack (Phase 9)

- Status: accepted
- Date: 2026-11-27
- Deciders: maintainer (approved stack) + agent

## Context

Phase 9 needs a minimal, non-root, reproducible image plus a local
gateway/redis/stub stack. No Docker daemon exists in this environment
(broken binary), so the artifacts are written daemon-correct and validated
every way possible short of `docker build` (YAML parse, stub-command run,
permission audit, script-equivalent build steps) — stated honestly, with
`docker build` as a Phase 10 CI gate.

## Decision

- **Base: `node:22-bookworm-slim`** (pinned major + distro, `ARG` for
  override). Considered `-alpine` (smaller, musl DNS quirks, slower native
  builds if ever needed) — rejected: glibc reliability is worth ~40MB for a
  gateway, and all current deps are pure JS anyway.
- **Multi-stage**: builder (`npm ci --ignore-scripts` + `tsc`, then
  `npm prune --omit=dev`) → runtime (dist + prod modules + package.json
  only). No dev toolchain, no tests, no docs in the final layer.
- **Non-root `gateway` (uid/gid 1001), exec-form ENTRYPOINT, no shell.**
  PID 1 is `node` directly; the app owns SIGTERM/SIGINT (proven in Phases
  1/5 live verifies), so `docker stop` drains with no init system.
  Audited: the app only reads its files, listens on an unprivileged port,
  and logs to stdout — nothing in the image requires root. (Operators must
  use ports > 1024; lower ports fail fast with EACCES, documented.)
- **`/health` HEALTHCHECK** (liveness, local, port-aware via
  `process.env.PORT`) + Compose-level healthcheck for ordering future
  dependents.
- **No secrets in layers**: `.dockerignore` excludes env/keys/logs/history;
  runtime config arrives only via environment. Compose values are
  LOCAL-DEV-ONLY (loopback stub + explicit SSRF override) and labeled so.
- **Redis is cache-only** (`--appendonly no --save ""`): rate-limit
  counters are ephemeral; a restarted Redis just resets windows.
- **`stop_grace_period: 15s`** exceeds the 10s drain budget, so Compose
  down drains instead of SIGKILLing mid-flight.
- **Deliberately NOT included** (unverifiable here, recorded as follow-ups):
  `read_only: true` + tmpfs (needs a runtime test that read-only doesn't
  break Node's temp usage), image scanning (Trivy — Phase 10), digest
  pinning + Dependabot (Phase 10/11), registry push (Phase 11).

## Consequences

- New files: `Dockerfile`, `.dockerignore`, `compose.yml` (+ this ADR).
  Zero new npm dependencies.
- `docker compose up --build` runs the full local path (gateway → stub,
  Redis-gated limiting) with zero local toolchain beyond Docker.
- Phase 10 must add: `docker build` gate, hadolint, Trivy scan.
