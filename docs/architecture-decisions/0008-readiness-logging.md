# ADR 0008 — Policy-aware readiness and log redaction (Phase 7)

- Status: accepted
- Date: 2026-11-27
- Deciders: maintainer (approved stack) + agent

## Context

Phase 7 wires real readiness checks and proves log hygiene. Two questions
needed answers: (1) what does `/ready` say when Redis is down but the
failure policy is fail-open? (2) how do we *prove* secrets never reach logs?

## Decision

- **Policy-aware readiness**: `/ready` runs upstream TCP checks + Redis
  `PING` (2s bound each, concurrent). Upstream-down is ALWAYS not-ready
  (503) — without upstreams the gateway cannot serve. Redis-down flips to
  not-ready ONLY under `fail-closed`; under `fail-open` the pod stays ready
  with `checks: {redis: "fail"}` visible. Rationale: readiness means "will
  this pod serve successfully" — a fail-open pod serves (degraded), a
  fail-closed pod 503s. Tying readiness to raw dependency state would make
  fail-open pointless under orchestrators that drain unready pods.
- **Responses name outcomes only**: `{redis: "pass", upstreams: "fail"}` —
  never addresses, latencies, or error text. `/ready` is unauthenticated by
  design (probers can't authenticate); topology details must not leak
  through it. Failure detail goes to server logs.
- **Liveness stays pure**: `/health` answers from memory, no checks, ever.
  A dependency must never be able to fail liveness (that would restart
  healthy processes during downstream blips).
- **Redaction is tested, not trusted**: `tests/unit/logging.test.ts` logs
  secret-bearing shapes (`Authorization`, `X-Api-Key`, tokens, passwords,
  cookies, nested `req.headers`) through the real pino logger and asserts
  values absent + `[Redacted]` present. New secret-bearing fields require a
  list entry AND a test line (stated in code). Access logs carry only
  method/path/status/latency/requestId — query strings excluded via
  `req.path`, headers/bodies never captured.
- **Log volume posture**: structured JSON in production, levels via
  `LOG_LEVEL` (default `info`), per-request single access line. No sampling
  in this phase (follow-up if volume demands it).

## Consequences

- Zero new dependencies. `createLogger` gained an optional destination
  (test seam); `createApp` accepts the Redis client for the probe.
- Follow-ups: log sampling, readiness auth if prober topology changes,
  upstream HTTP-level (vs TCP) checks if reachability proves insufficient.
