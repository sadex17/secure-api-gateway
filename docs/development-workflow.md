# Development Workflow

How to work in this repository, from first clone to merged change.

## 1. Prerequisites

- Node.js LTS (see `docs/architecture.md` for the pinned line; check with
  `node --version`).
- npm (bundled with Node), Git, Docker (from Phase 9).
- No global installs required in Phase 0.

## 2. First-time setup (from Phase 1 onward)

```bash
git clone https://github.com/sdx-rf17/secure-api-gateway.git
cd secure-api-gateway
cp .env.example .env   # fill in local values; .env is gitignored
npm ci
npm run typecheck && npm run lint && npm test
```

## 3. Daily loop

1. `git status` + `git branch --show-current`. Read `docs/roadmap.md` for
   the active phase.
2. Load the relevant skill(s) from `.agents/skills/` (e.g. `backend-typescript`
   for code, `testing-qa` for tests, `api-security` for auth work).
3. Create a branch: `git checkout -b feature/<short-name>`.
4. Implement in small steps with tests (see `testing-qa` skill).
5. Verify: `npm run typecheck`, `npm run lint`, `npm test` (exact commands
   once `package.json` exists in Phase 1).
6. Review: `git diff`, then `git diff --cached` after staging.
7. Commit with Conventional Commits; push only with maintainer approval.

```bash
# Concept glossary
# Working tree  = your files on disk
# Staging       = `git add`ed snapshot awaiting commit (`git diff --cached` shows it)
# Commit        = immutable snapshot with message on current branch
# Branch        = movable pointer to a commit line
# Remote tracking (origin/main) = last-known remote state; updated by fetch/pull
# Pull request  = proposal to merge a branch, reviewed + CI-checked
# Merge         = join two histories; Tags/Releases = named immutable milestones
```

## 4. Commit & branch conventions

- Branches: `feature/api-routing`, `feature/jwt-auth`, `feature/api-key-auth`,
  `feature/rate-limiting`, `fix/proxy-security`, `docs/architecture`.
- Commits: `feat:`, `fix:`, `test:`, `docs:`, `security:`, `chore:`,
  `refactor:` — e.g. `feat: implement upstream routing`.
- One logical change per commit. Docs and code changes that belong together
  stay together; unrelated work gets its own commit.

## 5. Definition of done (every change)

- [ ] Typecheck + lint + relevant tests pass (output shown, not claimed).
- [ ] Negative/security cases covered where applicable.
- [ ] `git diff` reviewed; no secrets, no junk, no `console.log` leftovers.
- [ ] Docs updated (`docs/*`, README config table, CHANGELOG if user-facing).
- [ ] ADR added for significant decisions.

## 6. What NOT to do in Phase 0

- No gateway implementation, no `npm install` of runtime deps, no images.
- No pushes, releases, or remote-setting changes.
- No global Pi config changes without approval.
