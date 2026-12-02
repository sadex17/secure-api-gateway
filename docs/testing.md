# Testing Guide — Secure API Gateway

How the suite is organized, what the rules are, and where the bodies are buried.

## Layout

```text
tests/unit/**/*.test.ts          Pure logic: no sockets, no clocks, no env.
tests/integration/**/*.test.ts   HTTP behavior via supertest + loopback stubs.
tests/integration/redis-live.test.ts  Skipped unless REDIS_TEST_URL is set.
```

Vitest projects (`unit`, `integration`) split the same suite two ways:

| Command | What runs |
|---|---|
| `npm test` | Everything (CI gate). |
| `npm run test:unit` | `--project unit` — fast, deterministic, no I/O. |
| `npm run test:integration` | `--project integration` — loopback TCP + real timers (20s per-test timeout for throttled environments). |
| `npm run test:coverage` | Full suite with V8 coverage + threshold gate. |
| `npm run test:watch` | Watch mode. |
| `REDIS_TEST_URL=redis://host:6379 npm test -- tests/integration/redis-live.test.ts` | Live-Redis contract test (real Lua script + adapter). Skipped otherwise. |

## Coverage floor (ratchet)

Provider: `@vitest/coverage-v8`. Current: ~97% lines / ~95% functions.
`src/index.ts` is excluded — a 3-line entry shim (`start`/`catch`/`exit`)
that cannot be tested without killing the worker.

| Metric | Floor |
|---|---|
| lines | 97 |
| functions | 94 |
| branches | 95 |
| statements | 96 |

**Ratchet rule:** a PR that drops any metric below the floor fails
(`npm run test:coverage` enforces it). When a floor stays green across
several phases, raise it — never lower it without an ADR explaining why.

## Determinism rules (all agents must follow)

1. **No external network, ever.** Upstreams, JWKS, Redis, and DNS targets
   are loopback stubs, `localhost` (hosts file), `.invalid` names (RFC 2606,
   never resolve), or documentation IPs (`203.0.113.x`, never contacted —
   used for parsing/validation only).
2. **No real waiting for logic.** Window rollover, timeouts, and backoff use
   injected clocks/fakes (`now: () => n`, throwing backends). The single
   exception is one 2.6s reset test in `ratelimit.test.ts` (proves an HTTP
   window actually rolls; generous margin for throttled runners — unit tests
   pin the same logic deterministically with fake time).
3. **Ephemeral ports only** (`listen(0)`), never hardcoded — parallel files
   must not collide. Tests never call `app.listen`.
4. **`process.env` is read-only** everywhere except
   `tests/unit/server-boot.test.ts`, which saves/restores every key it
   touches. Config is injected as explicit objects everywhere else.
5. **No live Redis in unit/integration.** The `CounterBackend` seam +
   in-memory fake prove limiter behavior; the gated `redis-live` test proves
   the Lua script where a Redis exists (CI provides it in Phase 10).
6. **Stub discipline:** stubs echo/verify — they never implement gateway
   logic. A stub that re-implements the feature proves nothing.

## Accepted coverage gaps (not tech debt)

Each is a deliberate tradeoff, listed so future agents don't "fix" them
into worse code:

- `server.ts` signal handlers (`handleSignal`): call `process.exit` —
  untestable without killing the worker. Covered up to the handler.
- `src/index.ts`: entry shim, excluded by policy.
- `apikey.ts` length-mismatch guard: both sides are always 64-char hex in
  practice; the guard exists so `timingSafeEqual` can never throw.
- `proxy.middleware.ts` library-logger `info` adapter: the interface
  requires it; the library never calls it in our flows.
- `ssrf-guard.ts` DNS-private-hit branch: needs controlled DNS; the
  literal-IP layer (same file) is fully tested and runs first.
- `limiter.ts` / `ip-controls.ts` / `jwt.ts` / `config/index.ts` branch
  partials: defensive comparisons (`Math.max` clamps, `??` fallbacks).
  Hitting them would require corrupting invariants the code itself
  maintains — tests pin the behavior, not the guard.

If you add a secret-bearing field anywhere, add its key to
`REDACT_PATHS` in `src/utils/logger.ts` AND a line to
`tests/unit/logging.test.ts` — coverage of the list is proven, not assumed.
