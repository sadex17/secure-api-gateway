# Secure API Gateway (SDX17)

A configurable API gateway that sits between clients and backend services:
reverse-proxy routing with JWT / API-key auth, Redis-backed rate limiting,
and secure defaults — built on Node.js LTS + TypeScript.

> **Status: Released `v1.0.0`.** The gateway is implemented, tested, and
> published as `sdx17/secure-api-gateway:1.0.0` (plus `latest`, same digest).
> Reverse-proxy routing with SSRF guards, JWT and API-key auth, Redis-backed
> rate limiting, IP controls, CORS, structured logging, `/health` + `/ready`,
> Vitest suites, Docker + Compose, and GitHub Actions CI. See
> `docs/release.md` for the pull-and-run guide and `docs/roadmap.md` for the
> phased history (Phases 0–11).

## What it does

- Reverse-proxy routing with SSRF guards and timeouts (Phase 2).
- JWT authentication (Phase 3) and API-key authentication (Phase 4).
- Redis-backed rate limiting (Phase 5).
- IP controls, CORS, body limits, hardened headers (Phase 6).
- Structured logging, `/health` + `/ready` (Phase 7).
- Vitest suites, Docker + Compose, GitHub Actions CI, versioned release
  (Phases 8–11).

## Repository layout

```text
AGENTS.md                  Engineering contract (read first)
.agents/skills/*/SKILL.md  12 project skills (progressive disclosure)
docs/architecture.md       Architecture + Mermaid diagram + stack evaluation
docs/security-requirements.md  Numbered security requirements
docs/development-workflow.md   Daily loop, branches, definition of done
docs/roadmap.md            Phases 0–11 with acceptance criteria
docs/architecture-decisions/  ADRs (0001 proposes the default stack)
CONTRIBUTING.md / SECURITY.md / CHANGELOG.md  Contributor and release docs
.env.example               All runtime config placeholders (no secrets)
```

## Quickstart

```bash
cp .env.example .env   # never commit .env
npm ci
npm run typecheck && npm run lint && npm test
npm run test:coverage   # enforce coverage floors (see docs/testing.md)
npm run dev
curl localhost:3000/health
```

See `docs/testing.md` for the test layout (unit/integration projects),
coverage floors, and determinism rules.

## Run with Docker

```bash
docker compose up --build   # gateway (3000) + redis + stub upstream
curl localhost:3000/health
curl localhost:3000/ready
curl localhost:3000/api/hello   # proxied to the stub
docker compose down             # SIGTERM → graceful drain, then stop
```

Or run the published image (no build needed — see `docs/release.md`):

```bash
docker pull sdx17/secure-api-gateway:1.0.0
cp .env.example .env   # never commit .env; fill in real values
docker run -d --name gateway -p 3000:3000 --env-file .env sdx17/secure-api-gateway:1.0.0
curl localhost:3000/health
curl localhost:3000/ready
docker stop gateway   # graceful drain, exit code 0
```

Tags: `1.0.0` is canonical (matches git tag `v1.0.0`, `CHANGELOG.md`, and
`package.json`); `latest` is the same digest, convenience only.

Image notes: multi-stage `node:22-bookworm-slim`, non-root user, no
secrets in layers, `/health` healthcheck — see
`docs/architecture-decisions/0009-docker.md`. Compose values are local-dev
only; production needs real origins, https JWKS, and no dev overrides
(see `.env.example`).
## Runtime configuration

| Variable | Purpose | Default (proposal) |
|---|---|---|
| `PORT` | Gateway listen port | `3000` |
| `LOG_LEVEL` | `debug/info/warn/error` | `info` |
| `TRUST_PROXY` | Trusted hops (`"1"`), IPs, CIDRs, or names. Empty = trust nothing (X-Forwarded-* ignored — spoof-proof). Must match topology. | `` (trust none) |
| `UPSTREAMS` | Route table JSON: `{"routes":[{"prefix":"/api","target":"http://…"}]}`. Prefix match, optional `stripPrefix` (default `true`), optional per-route `timeoutMs`. Targets: http(s), no credentials, no private IPs unless override. | `` (no proxying) |
| `ALLOW_PRIVATE_UPSTREAMS` | Dev-only SSRF-guard override (`true` = allow loopback/private targets, logs warning). Never in production. | `false` |
| `REDIS_URL` | `redis://`/`rediss://` for rate limiting. Required when a route sets `ratelimit`; ignored otherwise. | — |
| `RATELIMIT_ON_ERROR` | `fail-open` (serve degraded, logged) or `fail-closed` (refuse 503) when Redis fails. | `fail-open` |
| `JWT_ISSUER` / `JWT_AUDIENCE` | Required when a route uses `auth: "jwt"`; verified on every token. Ignored otherwise. | — |
| `JWT_ALGORITHMS` | CSV allow-list, asymmetric only (`RS256` default; `RS384/512`, `ES256/384/512`). `HS*`/`none` always rejected. | `RS256` |
| `JWT_CLOCK_SKEW_SECONDS` | Leeway for `exp`/`nbf`, explicit and small. | `5` |
| `JWT_JWKS_URI` / `JWT_PUBLIC_KEY` | Key source (JWKS preferred; static PEM with `\n` newlines). One required when JWT is used. JWKS needs https (http only with the dev override). | — |
| `API_KEYS` | Key store JSON: `{"keys":[{"id":"svc-a","hash":"sha256:…","scopes":[…],"revoked":false}]}`. Hashes only — raw keys unrecoverable. Required when a route uses `auth: "apikey"`; ignored otherwise. | — |
| `CORS_ORIGINS` | CSV of exact origins (`https://app.example.com`). Empty = no CORS headers. Preflights short-circuit before auth. | `` (none) |
| `IP_ALLOWLIST` / `IP_DENYLIST` | Global CSV: literal IPs or IPv4 CIDR. Deny wins; empty allow-list allows all. Applies to health endpoints too. | `` (none) |
| `BODY_LIMIT` | Max request body | `1mb` |
| `UPSTREAM_TIMEOUT_MS` | Proxy response timeout | `10000` |

Authoritative list: `.env.example`. Every variable must be documented there
before code reads it.

## Health endpoints

- `GET /health` — liveness: process alive? Answered from memory, no
  dependency checks, ever. Never proxied, never authenticated.
- `GET /ready` — readiness: may this instance take traffic? Runs real
  checks (upstream TCP reachability, Redis `PING`, each bounded at 2s).
  200 `{status:"ready", checks:{…}}` when serving; 503 `{status:
  "not-ready"}` otherwise. Responses name outcomes only — no addresses,
  latencies, or error text. Redis-down under `fail-open` stays ready
  (degraded but serving); under `fail-closed` it flips to not-ready.
  Upstream-down is always not-ready. No configured deps → honest empty
  `checks: {}` → 200.

## Contributing / security

- Read `AGENTS.md` first, then `CONTRIBUTING.md` and the relevant skill in
  `.agents/skills/`.
- Report vulnerabilities per `SECURITY.md` — do not open public issues for
  suspected weaknesses.
- License: **MIT** — see `LICENSE`.

## Links

- Roadmap: `docs/roadmap.md`
- Architecture: `docs/architecture.md`
- Decisions: `docs/architecture-decisions/`
- Release runbook: `docs/release.md`
