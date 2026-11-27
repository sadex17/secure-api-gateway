# ADR 0002 — Phase 1 dependency pins

- Status: accepted
- Date: 2026-11-27
- Deciders: maintainer (approved stack) + agent

## Context

Phase 1 needs HTTP, headers, logging, and test tooling with mutually
compatible versions (checked against the npm registry on 2026-11-27).

## Decision

| Dependency | Pinned | Why |
|---|---|---|
| `express@5.3.0` | `^5` | Approved framework; 5.x is the current major. |
| `helmet@8.3.0` | `^8` | Secure HTTP defaults (Phase 1 acceptance criterion). |
| `pino@10.4.0` | `^10` | Structured JSON logs + redaction (no secrets in logs). |
| `typescript@5.9.3` | `^5.9` | Strict-mode toolchain. TS **7.0.2 exists but is rejected**: `typescript-eslint@8.74` peers require TS `<6.1`. Revisit when the ecosystem catches up. |
| `vitest@5.1.2` + `supertest@7.3.2` | pinned majors | Unit + HTTP integration tests without live ports. |
| `tsx@4.23.15` | dev only | Zero-config TS dev runner (`npm run dev`). |
| `eslint@10.15.0` + `@eslint/js@10.0.1` + `typescript-eslint@8.74.0` | dev only | Lint gate; v10 line supports the TS-ESLint 8.x peer range. |

Runtime deps are exactly three (`express`, `helmet`, `pino`) — no
unnecessary abstractions. Native `node:http`/`node:net` cover the rest.
