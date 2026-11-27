# Contributing

## Ground rules

1. Read `AGENTS.md` — it is the binding engineering contract.
2. Work in small branches from `main`: `feature/*`, `fix/*`, `docs/*`.
3. Load the relevant skill(s) from `.agents/skills/` before starting.
4. One logical change per commit, Conventional Commits messages.

## Workflow

```bash
git status && git branch --show-current
git checkout -b feature/<short-name>
# ... implement + test in small steps ...
npm run typecheck && npm run lint && npm test   # from Phase 1
git diff && git add -p && git diff --cached
git commit -m "feat: <what and why>"
# push only with maintainer approval
```

## Standards

- TypeScript strict, explicit types, centralized validated config.
- Tests with every behaviour change, including negative cases for auth,
  limits, and proxy failures.
- Docs updated alongside code (`docs/`, README config table, CHANGELOG).
- ADRs for significant decisions in `docs/architecture-decisions/`.

## Pull requests (from Phase 1)

- Small, linked to a roadmap phase, with typecheck/lint/test evidence.
- No secrets, no `console.log` leftovers, no unreviewed dependencies.
- Security-relevant changes call out threat impact explicitly.
