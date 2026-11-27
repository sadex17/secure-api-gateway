# ADR 0001 — Phase 0 default stack (proposed)

- Status: proposed
- Date: 2026-11-27
- Deciders: maintainer (pending approval)

## Context

Phase 0 must recommend a default stack so Phase 1 can start without
re-litigating every choice, while leaving room to pivot on evidence.

## Options considered

1. **Express 5 + http-proxy-middleware + ioredis + jsonwebtoken/jwks-rsa +
   zod + pino + Vitest.** Largest ecosystem, most examples, easiest hiring.
2. **Fastify 5 + @fastify/http-proxy + ioredis + jose + zod + pino +
   Vitest.** Faster baseline, schema-first validation; smaller proxy-plugin
   mindshare.

## Decision (proposed)

Option 1 as the default; Option 2 remains viable if Phase 1 benchmarks or
maintainer preference demand it. Registry check 2026-11-27 confirmed live
lines: `express@5.3.0`, `fastify@5.12.8`, `http-proxy-middleware@4.2.2`,
`ioredis@6.1.0`, `redis@6.4.0`, `jsonwebtoken@9.0.3`, `jwks-rsa@4.1.0`,
`zod@4.6.7`, `pino@10.4.0`, `vitest@5.1.2`, Node LTS v26 ("Lithium").

## Consequences

- Phase 1 scaffolds `package.json`/`tsconfig` around Express 5 + strict TS.
- Any switch to Fastify requires a superseding ADR before Phase 2.
- Final pins recorded at scaffold time, not from this proposal.
