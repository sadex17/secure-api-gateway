# Roadmap — Secure API Gateway

Phase 0 (this document set) establishes the foundation. Nothing is
implemented yet. Each later phase lists objectives, deliverables, files,
testing, acceptance criteria, risks, and dependencies.

## Phase 0: Engineering foundation ✅ (this phase)

- Objectives: audit repo, set agent contract, skills, docs, workflow.
- Deliverables: `AGENTS.md`, `.agents/skills/*/SKILL.md`, `docs/*`,
  `README/CONTRIBUTING/SECURITY/CHANGELOG`, `.gitignore`, `.env.example`.
- Testing: verify Pi skill discovery; no code tests yet.
- Acceptance: maintainer approves architecture direction + license choice.
- Risks: choosing poorly maintained deps → mitigated by registry check.
- Dependencies: none.

## Phase 1: HTTP server and configuration

- Objectives: minimal strict-TS Express (or approved alternative) server with
  validated config, health endpoints, error mapper, graceful shutdown.
- Deliverables: `package.json`, `tsconfig.json`, `src/config/*`,
  `src/server.ts`, `src/errors.ts`, `/health` + `/ready`, scripts
  (`typecheck`, `lint`, `test`).
- Files affected: `src/**`, `.env.example`, `README.md`.
- Testing: config validation unit tests; 404/500 mapping tests; shutdown test.
- Acceptance: `npm ci && npm test` green; bad env aborts with named variable;
  unknown route → 404 JSON.
- Risks: framework choice churn → locked by ADR in this phase.
- Dependencies: Phase 0 approval.

## Phase 2: Reverse proxy and upstream routing

- Objectives: config-driven route table proxying to stub upstreams.
- Deliverables: `src/routes/*`, `src/proxy/*`, SSRF guard, timeouts, 502/504
  mapping.
- Testing: stub-upstream tests (success, timeout→504, refused→502, rewrite
  correctness, private-range rejection).
- Acceptance: only configured targets reachable; `/health` never proxied.
- Risks: SSRF, header leaks, hangs → see `networking-proxy` skill.
- Dependencies: Phase 1.

## Phase 3: JWT authentication

- Objectives: per-route JWT enforcement with JWKS/static keys.
- Deliverables: `src/auth/jwt.ts`, route policy wiring, claim checks.
- Testing: valid/expired/wrong-aud/bad-sig/missing/alg-none cases.
- Acceptance: unauthenticated → 401 without upstream contact.
- Risks: key rotation, clock skew → explicit config + tests.
- Dependencies: Phases 1–2.

## Phase 4: API key authentication

- Objectives: scoped, revocable API keys alongside JWT.
- Deliverables: `src/auth/apikey.ts`, key store abstraction, scope checks.
- Testing: valid/wrong-scope/revoked/missing keys, timing-safety note.
- Acceptance: per-route scheme selection works; keys never logged.
- Risks: plaintext storage → hashed store from day one.
- Dependencies: Phases 1–3.

## Phase 5: Redis-backed rate limiting

- Objectives: distributed fixed/sliding-window limits + headers.
- Deliverables: `src/ratelimit/*`, Redis client, fail-open/closed policy.
- Testing: under/at/over limit, window rollover, Redis-down behaviour.
- Acceptance: 429 + `Retry-After`; policy documented and tested.
- Risks: Redis outage handling; key cardinality.
- Dependencies: Phases 1–2 (+ Redis service for integration tests).

## Phase 6: Security middleware and network protections

- Objectives: CORS, body limits, IP controls, trust-proxy, headers.
- Deliverables: `src/middleware/*` (cors, limits, ip, headers).
- Testing: oversized bodies, disallowed origins/IPs, spoofed forward headers.
- Acceptance: middleware order documented and enforced by tests.
- Risks: misordered middleware silently weakening auth.
- Dependencies: Phases 1–5.

## Phase 7: Logging, health and readiness

- Objectives: structured logs, correlation ids, `/health` vs `/ready` semantics.
- Deliverables: `src/logging.ts`, redaction rules, readiness checks.
- Testing: redaction tests, readiness pass/fail per dep state.
- Acceptance: no secrets in logs; orchestrator-ready probes.
- Risks: PII leakage, log volume.
- Dependencies: Phases 1–6.

## Phase 8: Automated testing

- Objectives: coverage thresholds, integration suite, flake elimination.
- Deliverables: `vitest` projects (unit/integration), coverage config, test docs.
- Testing: the suite itself; determinism audit (no real network).
- Acceptance: `npm test` green in CI; documented coverage floor.
- Risks: slow/flaky integration tests → stub discipline.
- Dependencies: Phases 1–7.

## Phase 9: Docker and Docker Compose

- Objectives: multi-stage non-root image + compose (gateway/redis/stub).
- Deliverables: `Dockerfile`, `.dockerignore`, `compose.yml`, run docs.
- Testing: build + run + probe + graceful-stop verification with logs.
- Acceptance: minimal size, non-root, no secrets in layers.
- Risks: layer bloat, signal handling.
- Dependencies: Phases 1–8.

## Phase 10: GitHub Actions and DevSecOps

- Objectives: CI gates (typecheck/lint/test/audit/scan/build).
- Deliverables: `.github/workflows/*.yml`, audit/scan config.
- Testing: workflow validation; failing-check demonstration.
- Acceptance: PRs gated; scans reported, waivers recorded.
- Risks: over-permissive workflows, secret leakage in logs.
- Dependencies: Phases 1–9.

## Phase 11: Versioned release and Docker Hub publication

- Objectives: `vX.Y.Z` tag, changelog, published image (maintainer executes).
- Deliverables: release notes, image tags, publish docs.
- Testing: pull-and-run verification of the published image.
- Acceptance: tag == changelog == image tag; runbook works for a stranger.
- Risks: `latest`-only tagging, credential handling.
- Dependencies: Phases 1–10 + maintainer approval + license filed.
