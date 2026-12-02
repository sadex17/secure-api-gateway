# ADR 0006 — Redis-backed rate limiting design (Phase 5)

- Status: accepted
- Date: 2026-11-27
- Deciders: maintainer (approved stack) + agent

## Context

Phase 5 needs distributed quotas with honest behavior when Redis is gone.
Verified `ioredis@6.1.0` (latest 2026-11-27). No live Redis exists in this
environment (no server binary, broken docker shim) — automated tests run
against an in-memory `CounterBackend` fake plus a stubbed adapter; a
`REDIS_TEST_URL`-gated contract test exercises the real Lua script where a
Redis exists (CI). This constraint is stated, not hidden.

## Decision

- **Fixed-window counter, one Lua script** (`INCR` + `PTTL` + conditional
  `PEXPIRE`, atomic): exact counts across replicas, one round trip, window
  anchored at first request. Accepted tradeoff: 2×max burst across a
  boundary — documented in code; sliding window is follow-up work if abuse
  patterns demand it.
- **Fail-fast client**: `lazyConnect`, `enableOfflineQueue: false` (reject
  immediately when disconnected — no unbounded buffering),
  `commandTimeout: 1000`, `maxRetriesPerRequest: 1` (no retry storms).
  Background reconnects continue; commands never wait for them.
- **Failure policy defaults to `fail-open`** (configurable to
  `fail-closed`): a limiter outage must not become a full outage by default
  — industry standard for non-auth abuse controls, and the startup probe
  warns loudly so degradation is never silent. `fail-closed` refuses with
  **503 `LIMITER_UNAVAILABLE`**, never 429, so dashboards blame the
  platform, not the client. (Resolves the Phase 0 open item; one env var
  flips it.)
- **Policy placement mirrors auth**: per-route `ratelimit` (explicit
  opt-in; unknown shapes fail closed), `REDIS_URL` required only when used,
  middleware runs auth → rate limit → proxy so rejected callers consume no
  quota. `principal` keys use the verified caller id with IP fallback.
- **Key hygiene**: `rl:v1:<prefix>:<dim>:<window>` with sanitized
  dimensions — bounded cardinality (one key per window per key), no PII
  beyond IP/sub already used for the decision.
- **Client-visible contract**: `RateLimit-Limit/Remaining/Reset` on
  allowed responses; 429 carries `Retry-After` and generic
  `RATE_LIMITED`. Degraded fail-open serves with NO quota headers (no
  dishonest values).

## Consequences

- New runtime dep: `ioredis@^6` (justified above).
- Follow-ups: sliding-window option, per-key overrides, Redis Sentinel/
  Cluster topology docs, live-Redis gate in CI (Phase 10).
