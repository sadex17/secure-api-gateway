# Architecture — Secure API Gateway

Status: Phase 0 proposal. No implementation yet; decisions require maintainer
approval before Phase 1.

## 1. What the gateway is

A configurable HTTP reverse proxy sitting between clients and backend
services. It terminates client HTTP, enforces cross-cutting policies (auth,
rate limits, IP controls, body limits, CORS), then forwards to upstream
services and relays responses. It never implements business logic.

```mermaid
flowchart LR
    Client -->|HTTP| GW[Gateway<br/>Express 5 + middleware chain]
    GW --> AUTH[Auth layer<br/>JWT / API key]
    GW --> RL[Rate limiter<br/>Redis fixed/sliding window]
    GW --> PROXY[Reverse proxy<br/>http-proxy-middleware]
    AUTH --> PROXY
    RL --> PROXY
    PROXY --> U1[Upstream A]
    PROXY --> U2[Upstream B]
    GW -.-> REDIS[(Redis)]
    RL -.-> REDIS
    GW --> LOG[Structured logs<br/>pino + correlation id]
    subgraph Trusted config
        CFG[Validated config<br/>env → loadConfig]
    end
    CFG --> GW
```

Local-only endpoints (`GET /health`, `GET /ready`) are answered by the
gateway itself and never proxied.

## 2. Trust boundaries

| Boundary | Untrusted side | Trusted side | Enforcement |
|---|---|---|---|
| Client → Gateway | Internet / callers | Gateway process | TLS termination (platform), CORS, body limits, IP controls, auth, rate limit |
| Gateway → Upstream | — | Private upstreams | Egress allow-list from config, SSRF block on private ranges, timeouts, no client-controlled URLs |
| Gateway → Redis | — | Managed Redis | AUTH + TLS options from config, command timeouts, explicit fail-open/closed policy |
| Config → Process | Env / files | Validated in-memory config | Schema validation at startup, fail fast, no `process.env` outside config module |
| Logs → Operators | Log pipeline | — | Redaction of `Authorization`, API keys, PII |

## 3. Request lifecycle (middleware order is a security decision)

1. Request id + structured access log entry.
2. Security headers (helmet: HSTS, noSniff, same-origin policies).
3. IP allow/deny check (cheapest reject runs first; deny wins).
4. CORS (allow-listed origins only; preflights short-circuit here, before auth).
5. Body size limit + parsing.
6. Local routes (/ and health — never proxied).
7. Authentication (JWT / API key, per route) + authorization (scope check).
8. Rate limiting (Redis-backed; fail-open default, fail-closed optional).
9. Reverse proxy to configured upstream (timeouts, header hygiene).
10. 404 → central error mapper (safe JSON responses).

## 4. Technology evaluation (checked 27 Nov 2026, npm `latest`)

| Choice | Candidate | Version seen | Verdict |
|---|---|---|---|
| HTTP framework | **Express 5** | 5.3.0 | Recommended default. Largest middleware ecosystem, well understood, Express 5 is current major. Alternative: **Fastify 5** (5.12.8) — faster, schema-first; justify only if benchmarks demand it. |
| Reverse proxy | **http-proxy-middleware** | 4.2.2 | Recommended for Express integration. Actively maintained v4 line. Must wrap with our own timeout + SSRF validation. |
| Redis client | **ioredis** | 6.1.0 | Recommended: mature, Cluster/Sentinel + timeout support. Alternative `redis` (node-redis, 6.4.0) also healthy. Decide in Phase 1 ADR. |
| JWT | **jsonwebtoken + jwks-rsa** | 9.0.3 / 4.1.0 | Standard pair for HS/RS + JWKS. Allow-list algorithms, validate `exp/iss/aud`. |
| Config validation | **zod** | 4.6.7 | Schema-validate env at startup with clear errors. |
| Logging | **pino** | 10.4.0 | Fast JSON logs; child loggers per request. |
| Testing | **vitest** | 5.1.2 | Fast ESM-native runner; supertest-style HTTP tests. |
| Language/toolchain | **TypeScript strict + Node LTS** | TS 7.0.2 / Node v26 Lithium | Pin LTS in CI and Dockerfile. |

Full version pins and final picks belong in a Phase 1 ADR after `npm view`
/ repo-health re-check — versions above prove the lines are alive, not that
a specific pin is safe.

## 5. Configuration management

- Single `loadConfig()` → frozen typed object; all consumers import the type.
- Sources: environment variables only (12-factor); no config files with
  secrets. `.env` is local-dev convenience, never committed.
- Upstream table, route policies, Redis URL, auth material, `TRUST_PROXY`,
  timeouts, and limits all come from config. Invalid config aborts startup
  with the offending variable named.

## 6. Logging, errors, shutdown

- Logging: `pino`, JSON in production, correlation id (`X-Request-Id`
  inbound or generated) on every line. Redact auth material.
- Errors: discriminated `GatewayError { code, status, message, cause }`;
  one Express error middleware maps to responses. 5xx responses are generic.
- Shutdown: `SIGTERM`/`SIGINT` → stop accepting → drain (timeout) → close
  upstreams/Redis → exit. Health vs readiness split supports orchestrators.

## 7. Authentication architecture (Phase 3 implemented; API keys Phase 4)

- Per-route `auth` policy (`none` explicit default, `jwt` + optional scopes);
  `requireAuth` runs before proxying, failures become 401/403 via
  `GatewayError`, principal `{ sub, scopes, issuer }` on `req.principal`.
- JWT path (done, Phase 3) and API-key path (done, Phase 4): hashed key
  store, timing-safe compare, revocation, per-key scopes; both attach a
  uniform principal. See ADRs 0004/0005.
- API-key path: hashed store (config/secret backend in later phases),
  timing-safe compare, per-key route scopes, revocation list.
- Auth always runs before rate limiting and proxying so unauthenticated
  traffic never reaches upstreams or consumes quota ambiguously.

## 8. Key risks

1. **SSRF via upstream misconfiguration** — mitigate with config-only
   targets + private-range blocking + tests.
2. **Trust-proxy spoofing** — wrong `trust proxy` lets clients forge IPs /
   bypass IP controls. Pin to deployment topology, document, test.
3. **Redis as single point of failure** — define fail-open vs fail-closed
   per route class before Phase 5; document and test both.
4. **Dependency drift** — pin, audit (`npm audit`, dependency review), and
   record ADRs; see `devsecops` skill.
5. **Timeout cascades** — every hop needs a budget smaller than the client's;
   load-test in Phase 8.

## 9. Open decisions (need maintainer approval)

- Express 5 vs Fastify 5 (recommendation: Express 5).
- `ioredis` vs `redis` client.
- Rate-limit algorithm default (fixed window vs sliding window).
- Redis-failure policy (fail open vs closed).
- License choice (see Phase 0 report).
