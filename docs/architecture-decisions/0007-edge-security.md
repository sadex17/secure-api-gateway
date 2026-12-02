# ADR 0007 — Edge security middleware (Phase 6)

- Status: accepted
- Date: 2026-11-27
- Deciders: maintainer (approved stack) + agent

## Context

Phase 6 needs CORS, IP controls, hardened headers, and verifiable middleware
order. Helmet, JSON body limits, and `trust proxy` already exist (Phases 1–2);
no new runtime deps are required.

## Decision

- **CORS is an explicit allow-list, default empty** (no CORS headers at all
  unless configured — safest default for an API gateway). Exact-origin
  matching only; no reflection, no `*`, no credentials support in this
  phase. Preflights short-circuit with 204 and never reach auth (browsers
  omit credentials on preflights by design — falling through would 401
  every cross-origin call). Allow-Headers reflects the request (the real
  request still passes full auth/validation, so the preflight grants
  nothing by itself).
- **IP controls are global, deny-wins, opt-in**: empty allow-list allows
  all; any denylist hit refuses with 403 — including on `/health` (operators
  must include their probers; documented in code, config, and README).
  Matching covers literals + IPv4 CIDR with `::ffff:` normalization (what
  Express reports for IPv4 clients); IPv6 CIDR is rejected at boot with a
  message pointing at exact matches — unsupported must be loud, not silent.
- **Order is the feature**: IP → CORS → body → auth → rate limit → proxy,
  each transition pinned by a behavioral test (preflight-204-without-token,
  413-before-401, 403-before-401). The order is documented in `app.ts`,
  `docs/architecture.md`, and this ADR — three places that must agree.
- **`trust proxy` stays explicit + gains a sanity check**: quotes and
  semicolons are rejected at boot (they never appear in legitimate syntax).
  Default (trust nothing) is proven spoof-resistant by test: a forged
  `X-Forwarded-For` against a denylisted IP is ignored, while `TRUST_PROXY=1`
  honors it — the test names the exact threat model.
- **No per-route body limits, no `Permissions-Policy`, no IPv6 CIDR** in
  this phase: global `BODY_LIMIT` + 413-before-proxy is proven; the rest are
  recorded follow-ups, not silent gaps.

## Consequences

- Zero new dependencies. `helmet` + `express.json` behavior unchanged;
  pre-existing 413/400 paths now covered on proxied routes too.
- Follow-ups: per-route body limits, IPv6 CIDR, `AUTH_DEFAULT` global
  policy, credentials-mode CORS if a browser-first consumer appears.
