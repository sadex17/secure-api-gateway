# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project will adhere to [Semantic Versioning](https://semver.org/)
once releases begin (Phase 11).

## [Unreleased]

### Added

- Phase 3 JWT authentication: per-route `auth` policies (`none`/`jwt` +
  required scopes), JWKS (cached, rate-limited) or static-PEM key sources,
  asymmetric-only algorithms, explicit clock skew, 401/403 mapping with
  generic messages, auth-before-proxy wiring, and JWKS integration tests.

- Phase 4 API-key authentication: hashed store (`sha256:` records, unique
  ids, revocation flag), timing-safe comparison, dedicated `X-Api-Key`
  header, per-route `apikey` policies with scopes, uniform principal
  shape, and coexistence tests proving JWT and API-key routes work side
  by side with no cross-acceptance.

- Phase 5 Redis-backed rate limiting: fixed-window Lua counter via ioredis,
  per-route `ratelimit` policies (`ip`/`principal`/`route` quota keys),
  `RateLimit-*` + `Retry-After` headers, 429/503 mapping, configurable
  fail-open/fail-closed Redis policy (default fail-open, loudly logged),
  and deterministic tests through a storage seam (live-Redis contract
  test gated on `REDIS_TEST_URL`).

- Phase 6 edge security: exact-origin CORS allow-list (empty by default,
  preflights short-circuit before auth), global IP allow/deny lists
  (deny wins, IPv4 CIDR, spoof-resistant by default), trust-proxy sanity
  checks, and order-pinning tests (204/413/403 precede auth where they
  must). Zero new dependencies.

- Phase 7 logging, health, and readiness: real `/ready` dependency checks
  (upstream TCP reachability, Redis `PING`, 2s bounds) with policy-aware
  readiness (fail-open stays in rotation degraded; fail-closed and
  upstream-down flip to 503), outcome-only response bodies, liveness kept
  check-free, and proven log redaction (secret shapes asserted redacted
  in tests). Zero new dependencies.

- Phase 8 automated testing: Vitest `unit`/`integration` projects,
  V8 coverage with enforced floors (97 lines / 94 functions / 95 branches
  / 96 statements, ratchet rule), `REDIS_TEST_URL`-gated live-Redis
  contract test, determinism rules and accepted-gap register in
  `docs/testing.md`. Closed coverage gaps in the Redis adapter, server
  boot, proxy error shaping, and rate-limit edge cases.

- Phase 9 Docker and Compose: multi-stage `node:22-bookworm-slim` image
  (non-root, exec entrypoint with owned SIGTERM handling, `/health`
  healthcheck, no secrets in layers), `.dockerignore`, and a
  gateway/redis/stub `compose.yml` with cache-only Redis and 15s drain
  budget. Validated without a daemon (YAML parse, stub-command run,
  permission audit); `docker build` becomes a Phase 10 CI gate.

- Phase 10 CI and DevSecOps: `ci.yml` (typecheck/lint/coverage-gated
  tests, `npm audit`, dependency review, gitleaks) and `docker.yml`
  (build → run → probe → non-root check → graceful-stop assertion)
  workflows with pinned actions and minimal permissions; fixed the one
  transitive critical (`cross-spawn` via `overrides` pin); verified the
  coverage gate bites and gitleaks reports no leaks.

- Phase 2 reverse proxy: config-driven `UPSTREAMS` route table with prefix
  routing, strip/preserve path rewrite, per-route timeouts, SSRF guard
  (literal-IP block + startup DNS check, `ALLOW_PRIVATE_UPSTREAMS` dev
  override), 502/504 error mapping, request-id propagation, hop-by-hop
  header stripping, and stub-upstream integration tests.

- Phase 1 minimal HTTP server: strict-TS Express 5 app with centralized
  config validation, `/`, `/health`, `/ready`, consistent 404/error
  responses, helmet secure headers, pino structured logging with secret
  redaction, SIGTERM/SIGINT graceful shutdown, Vitest unit + integration
  suites, and `dev`/`build`/`start`/`test`/`typecheck`/`lint` scripts.
