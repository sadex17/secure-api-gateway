---
name: software-architecture
description: Design module boundaries, config flow, and request lifecycle for the Secure API Gateway. Use when adding services, choosing dependencies, or changing architecture.
---

# Software Architecture

## Purpose

Keep the gateway modular, testable, and explainable. Every request flows through
a small set of well-defined layers with explicit interfaces.

## When to use it

- Adding a new subsystem (auth, rate limiting, proxying, logging).
- Choosing or replacing a dependency (framework, proxy lib, Redis client).
- Changing config schema or request lifecycle order.
- Anything that affects more than one module.

## Engineering principles

- Separation of concerns; one responsibility per module.
- Explicit interfaces between layers; no cross-imports of internals.
- Centralized, validated configuration; fail fast on bad config.
- Secure defaults; deny unknown/unauthenticated traffic.
- Small functions; no premature abstraction.

## Step-by-step workflow

1. State the problem and constraints (throughput, security, operability).
2. Sketch the request lifecycle: `client → gateway → auth → rate limit →
   proxy → upstream`, plus cross-cutting config/logging/errors.
3. Define module boundaries and TypeScript interfaces first.
4. Check candidate dependencies for maintenance (recent release, issue health,
   Node LTS compatibility) and record the choice in an ADR.
5. Implement in small increments with tests at each boundary.
6. Update `docs/architecture.md` and add an ADR if the decision matters.

## Project-specific guidance

- Target layout (Phase 1+): `src/config/`, `src/server.ts`, `src/routes/`,
  `src/middleware/`, `src/proxy/`, `src/auth/`, `src/ratelimit/`,
  `src/logging.ts`, `src/errors.ts`.
- Middleware order is a security decision: request-id → logging → CORS →
  body limits → IP controls → auth → rate limit → proxy. Document deviations.
- Upstream destinations come only from server-side config, never client input.

## Common mistakes

- Business logic in the server bootstrap file.
- `process.env` reads scattered across modules.
- Adding a framework/ORM "just in case".
- Changing lifecycle order without updating docs and tests.

## Verification checklist

- [ ] Module responsibilities describable in one sentence each.
- [ ] Config flows from one validated module.
- [ ] New dependency has an ADR entry with maintenance check.
- [ ] `docs/architecture.md` still matches the code.
- [ ] Typecheck + lint pass.

## Relevant documentation

- <https://expressjs.com/en/guide/writing-middleware.html>
- <https://nodejs.org/en/docs/guides>
- <https://agentskills.io/specification>
