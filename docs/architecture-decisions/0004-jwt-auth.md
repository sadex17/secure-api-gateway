# ADR 0004 — JWT authentication design (Phase 3)

- Status: accepted
- Date: 2026-11-27
- Deciders: maintainer (approved stack) + agent

## Context

Phase 3 needs per-route JWT enforcement. Verified `jsonwebtoken@9.0.3` +
`jwks-rsa@4.1.0` (latest 2026-11-27, no peer deps, `JwksClient` with
cache/rate-limit/timeout options, ESM/CJS compatible).

## Decision

- **Per-route opt-in**: `auth: "none"` (default, explicit) or `"jwt"` /
  `{scheme:"jwt", scopes:[...]}`. Unknown schemes fail closed — a typo must
  never silently mean "public". Documented limitation: no global
  default-deny yet; a future phase may add `AUTH_DEFAULT`.
- **Asymmetric-only**: allow-list `RS256/384/512`, `ES256/384/512`
  (configurable subset, default `RS256`). `HS*` rejected by design — a
  gateway holding a shared HMAC secret could mint tokens, not just verify
  them. `alg:none` rejected before any key lookup (algorithm-confusion
  immune).
- **Key precedence**: JWKS when configured (kid REQUIRED, missing/unknown
  kid → 401), else single static PEM (kid ignored, single-key semantics).
  At least one source required when any route needs JWT, validated at
  config load (fail fast); JWKS fetch failures fail closed per request.
- **JWKS hygiene**: client cache (10 min) + rate limit (10 req/min) ON —
  never fetch per request (latency + self-DoS). 5s fetch timeout. JWKS over
  https only (http allowed solely under `ALLOW_PRIVATE_UPSTREAMS`).
- **Claims**: `exp`/`nbf` with explicit small skew (default 5s), `iss`/`aud`
  always verified; `sub` required; `scope` string + `scp` array merged.
  Failures → 401 (`TOKEN_EXPIRED` vs `INVALID_TOKEN`), scope gaps → 403 —
  all with generic messages; details (kid, reason) logged server-side,
  tokens never logged.
- **Placement**: `requireAuth` runs per route BEFORE the proxy; denied
  requests never touch upstreams (pinned by hit-counter tests). Wiring
  throws when a jwt route has no verifier (no silent public fallback).

## Consequences

- New runtime deps: `jsonwebtoken@^9`, `jwks-rsa@^4` (justified above).
- Follow-ups: `AUTH_DEFAULT` policy, key-ID rotation tests against live
  JWKS rotation, upstream identity propagation (headers) — all later phases.
