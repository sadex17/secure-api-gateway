# Security Requirements — Secure API Gateway

Phase 0 baseline. Each requirement maps to roadmap phases and to tests that
must exist before the related feature ships.

## 1. Authentication & authorization

- [SEC-AUTH-1] Unauthenticated requests to protected routes → `401`, no
  upstream contact, no quota consumed ambiguously (Phases 3–4).
- [SEC-AUTH-2] JWT: verify signature, allow-listed `alg` (never `none`),
  `exp`/`nbf` enforced, `iss`/`aud` checked against config (Phase 3).
- [SEC-AUTH-3] JWT keys only from configured JWKS/static sources with cache
  bounds and fetch timeout (Phase 3).
- [SEC-AUTH-4] API keys: timing-safe compare, hashed storage, per-route
  scopes, revocation support (Phase 4).
- [SEC-AUTH-5] Authorization failures → `403` with generic message; details
  logged server-side (redacted).

## 2. Upstream & SSRF protection

- [SEC-NET-1] Upstream targets resolve exclusively from server-side config;
  no client input (header, path, query) influences destination (Phase 2).
- [SEC-NET-2] Private, loopback, link-local, and metadata addresses blocked
  by default; dev override requires explicit flag + startup warning (Phase 2/6).
- [SEC-NET-3] `trust proxy` / `X-Forwarded-*` configured explicitly for the
  deployment topology; defaults trust nothing (Phase 6).
- [SEC-NET-4] Connect + response + body timeouts on every proxy hop;
  upstream failure → `502`/`504` without leaking internals (Phase 2).

## 3. Abuse controls

- [SEC-RATE-1] Redis-backed per-key/per-IP/per-route limits; exceeding →
  `429` with `Retry-After` (Phase 5).
- [SEC-RATE-2] Redis failure mode defined per route class (fail open vs
  closed), documented and tested (Phase 5).
- [SEC-IP-1] IP allow/deny lists enforced before auth (Phase 6).
- [SEC-BODY-1] Global + per-route request size limits enforced before
  parsing/auth/proxy work (Phase 6).
- [SEC-CORS-1] Origin allow-list from config; never `*` with credentials
  (Phase 6).

## 4. Secret & log hygiene

- [SEC-SEC-1] No secrets in git, images, logs, or error responses. Verified
  by `git diff --cached` review + secret scan in CI (all phases).
- [SEC-SEC-2] `Authorization` headers, tokens, API keys redacted in all logs
  (Phase 7).
- [SEC-SEC-3] Error responses: 4xx generic-safe messages, 5xx fully generic;
  stack traces never leave the process (Phase 1).

## 5. Supply chain & runtime

- [SEC-SUP-1] Every dependency justified in an ADR; `npm audit` + pinned
  versions in CI (Phase 10).
- [SEC-RUN-1] Container runs as non-root, minimal base, no secrets in layers,
  `HEALTHCHECK` on `/health` (Phase 9).
- [SEC-RUN-2] Graceful shutdown on `SIGTERM`/`SIGINT` with drain timeout
  (Phases 1/9).

## 6. Health & observability (security-adjacent)

- [SEC-OBS-1] `GET /health` (liveness, no deps) and `GET /ready` (deps check)
  answered locally, never proxied, unauthenticated by design (Phase 7).
- [SEC-OBS-2] Structured logs include correlation id, route, status,
  latency; no PII beyond operational necessity (Phase 7).
