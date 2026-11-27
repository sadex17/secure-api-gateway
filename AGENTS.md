# AGENTS.md — Secure API Gateway

Permanent engineering contract for all AI agents and human contributors
working in this repository. Read this file before any task.

## 1. Engineering principles

- **TypeScript strict mode.** `strict: true`, no implicit `any`, no unchecked
  indexed access without validation. Prefer `unknown` over `any` at boundaries.
- **Separation of concerns.** Config, routing, auth, rate limiting, logging,
  and proxying live in separate modules with explicit interfaces between them.
- **Modular architecture.** One responsibility per module. Gateway entry point
  (`src/index.ts` / `src/server.ts` in later phases) only wires modules together.
- **Small, focused functions.** One function, one job. Extract helpers instead
  of growing handlers.
- **Explicit interfaces and types.** Export the types a module consumes and
  produces. No hidden cross-module imports of internals.
- **No unnecessary abstractions.** No generic frameworks, plugin systems, or
  DI containers until a concrete second use case demands them.
- **No unnecessary dependencies.** Every dependency needs a justification in
  `docs/architecture-decisions/`. Prefer Node stdlib. Check maintenance status
  (recent release, open issues, download health) before adding.
- **Consistent naming.** `camelCase` functions/variables, `PascalCase`
  types/classes, `kebab-case` files, `UPPER_SNAKE_CASE` env vars.
- **Centralized configuration.** All runtime config flows through one validated
  config module fed by environment variables. No `process.env` reads scattered
  through business logic. Fail fast on invalid config with a clear message.
- **Structured logging.** JSON-capable logs with `level`, `msg`, request
  correlation id, route, status, and latency. Never log secrets (see below).
- **Consistent error handling.** Known errors map to explicit HTTP statuses via
  one error-handling path. Unknown errors become `500` without leaking internals.
- **Secure defaults.** Deny by default: unknown routes 404, unauthenticated
  requests 401, unauthorised 403, over-limit 429. Timeouts always set.
- **Maintainability.** Code must be readable by a new backend developer with no
  AI assistance. Comment the *why*, not the *what*.

## 2. Development rules

1. **Inspect before editing.** Read the files you will touch, plus linked
   types/config, before changing them.
2. **Plan significant changes.** For anything touching routing, auth, proxying,
   or config schema: state the plan (files, interfaces, tests) before coding.
3. **Small increments.** One feature or fix per change set. Do not bundle
   unrelated work.
4. **Tests.** Add or update tests with behaviour changes. Relevant suites must
   pass before a change is presented as done (see `testing-qa` skill).
5. **Lint + typecheck.** `npm run lint` and `npm run typecheck` (once defined)
   must pass. No `eslint-disable` or `@ts-ignore` without a dated comment.
6. **Review the diff.** Run `git diff` / `git status` and read the full diff
   before reporting work complete.
7. **Document decisions.** Non-trivial choices go to
   `docs/architecture-decisions/` as a short ADR.
8. **Never claim unexecuted work.** Do not say tests, lint, builds, or Docker
   steps passed unless you actually ran them in this session and show output.
9. **Never silently ignore failures.** A failing test, warning, or audit
   finding is either fixed or explicitly recorded as a known issue with a
   follow-up — never hidden.

## 3. Security rules

- **Never commit secrets.** No tokens, passwords, private keys, `.env` files,
  or real credentials in git. Use `.env.example` with placeholders only.
- **Never log secrets.** No tokens, API keys, `Authorization` headers, or PII
  in logs. Redact before logging.
- **Validate untrusted input.** Route params, query strings, headers, and
  bodies are untrusted. Validate shape, size, and type at the boundary.
- **JWT.** Always validate signature, `iss`/`aud` (once defined), `exp`/`nbf`,
  and algorithm allow-list. Never accept `alg: none`. Verify against
  documented key sources only.
- **Trusted proxies.** `trust proxy` / `X-Forwarded-*` handling must be
  explicitly configured for the deployment topology. Never trust these headers
  from arbitrary clients.
- **SSRF / unsafe upstreams.** Upstream destinations come only from validated
  server-side config, never from client input. Block private/link-local ranges
  unless explicitly enabled for development with a warning.
- **Timeouts.** Every network hop (client body, upstream connect/response,
  Redis) gets an explicit timeout. No unbounded waits.
- **Least privilege.** Processes run as non-root, filesystem/network access is
  minimal, dependencies are minimal.
- **Fail safely.** Auth failures, config errors, and upstream failures default
  to denying or degrading safely — never to bypassing a check.

## 4. Git rules

- `main` is the stable default branch. Never commit directly to `main` for
  feature work; use feature branches (`feature/...`, `fix/...`, `docs/...`).
- **Conventional Commits:** `feat:`, `fix:`, `test:`, `docs:`, `security:`,
  `chore:`, `refactor:`.
- Review staged changes (`git diff --cached`) before every commit.
- Never `push --force`, never rewrite published history.
- Never commit without explaining the changes first.
- **Never push without the maintainer's explicit authorization.** Prepare
  commits locally; pushing is a human decision.

## 5. Docker rules

- Multi-stage builds: build TypeScript in a builder stage, ship only compiled
  output + production deps in the runtime stage.
- Run as a non-root user (`USER` directive, numeric UID preferred).
- Minimize size: `node:<lts>-slim` or `-alpine` with justification, no dev
  dependencies or build tools in the final image.
- Never embed secrets. Runtime secrets arrive via environment / mounted files.
- Health checks: `HEALTHCHECK` hitting `/health` (liveness) — readiness
  (`/ready`) checks upstream/Redis reachability.
- Graceful shutdown: handle `SIGTERM`/`SIGINT`, drain connections, close
  server and Redis clients, exit promptly.
- Document every runtime env var and port in `README.md` and `.env.example`.

## 6. How to work in this repo (Phase 0+)

- Start: `git status`, `git branch --show-current`, read `README.md`,
  `docs/roadmap.md`, and the relevant skill in `.agents/skills/`.
- Skills live in `.agents/skills/<name>/SKILL.md`. Load the relevant one(s)
  for the task; do not load all skills by default.
- Docs live in `docs/`. Update them when behaviour, config, or architecture
  changes — docs are part of the deliverable.
- Ask the maintainer before: adding dependencies, changing config schema,
  choosing frameworks, pushing, publishing, or modifying global agent config.
