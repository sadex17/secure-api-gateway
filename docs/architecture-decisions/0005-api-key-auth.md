# ADR 0005 — API-key authentication design (Phase 4)

- Status: accepted
- Date: 2026-11-27
- Deciders: maintainer (approved stack) + agent

## Context

Phase 4 needs scoped, revocable API keys alongside JWT, with per-route
scheme selection. No new runtime deps: `node:crypto` (`SHA-256`,
`timingSafeEqual`) covers storage and comparison.

## Decision

- **Hashed store from day one**: config holds `{id, hash, scopes,
  revoked}` with `hash` strictly `sha256:` + 64 lowercase hex. Raw keys are
  unrecoverable from config — a leaked config file or backup leaks no
  credentials. Plaintext or malformed hashes fail fast at load.
- **Timing-safe compare**: presented keys are hashed first (fixed-length
  digests, so `timingSafeEqual` can never throw on length mismatch), then
  compared hash-vs-hash across all records — no early-exit string compare,
  so timing reveals no key prefix. Timing-safety is a code-review property
  (the visible `timingSafeEqual` call), pinned by behavior tests, not timers.
- **Transport**: dedicated `X-Api-Key` header, never `Authorization` — a key
  can never be mistaken for (or logged as) a bearer token. Whitespace-only
  counts as missing.
- **Status semantics**: missing → 401 `MISSING_CREDENTIALS`; unknown →
  401 `INVALID_KEY`; revoked → 401 `KEY_REVOKED` (same client message
  `Unauthenticated` — no oracle — distinct code for operators); scope gaps →
  403 `FORBIDDEN`. Only key *ids* (non-secret labels) are logged, on
  revoked/unknown lookups; hashes and raw keys never appear in logs.
- **One scheme per route** (`none`/`jwt`/`apikey` + optional scopes):
  each route declares exactly how it is protected. Cross-scheme acceptance
  (JWT-or-key on one route) is explicitly deferred — ambiguity about which
  credential was accepted is worse than two routes.
- **Uniform principal**: verified keys attach
  `{sub:"apikey:<id>", scopes, issuer:"api-key"}` so downstream code treats
  both schemes identically. Auth runs before proxying (upstream hit-counter
  tests prove denied requests never reach backends); wiring throws without a
  store (no silent public fallback), mirroring the JWT guarantees.

## Consequences

- Zero new dependencies. Operators provision keys offline (`hashApiKey`
  documents the format; tests use it as the reference implementation).
- Follow-ups: key rotation/expiry metadata, per-key rate limits (Phase 5
  uses the principal), multi-scheme routes if a real use case demands it.
