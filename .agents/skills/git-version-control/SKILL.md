---
name: git-version-control
description: Run a clean Git workflow with feature branches and Conventional Commits. Use when branching, committing, reviewing diffs, or explaining Git state.
---

# Git Version Control

## Purpose

Keep history readable, reversible, and safe: small commits, honest messages,
no history rewriting.

## When to use it

- Starting work (branching), staging, committing, or reviewing diffs.
- Explaining working tree / staging / commits / remotes to the maintainer.
- Recovering from a bad commit or merge conflict.
- Preparing (not pushing) work for a pull request.

## Engineering principles

- `main` is stable; feature work happens on `feature/*`, `fix/*`, `docs/*`.
- Small commits, one logical change each, Conventional Commits format.
- Review `git diff` and `git diff --cached` before every commit.
- Never force-push or rewrite published history.
- Never push without explicit maintainer authorization (Phase 0 rule).

## Step-by-step workflow

1. `git status`, `git branch --show-current`; ensure tree is clean or stash.
2. Create a branch: `git checkout -b feature/<short-name>`.
3. Work in small steps; stage deliberately (`git add -p`), never `git add -A`
   blindly.
4. Review the staged diff, then commit: e.g.
   `feat: implement upstream routing`, `fix: validate trusted proxy headers`,
   `test: add JWT validation tests`, `docs: document gateway architecture`,
   `security: restrict unsafe upstream destinations`.
5. Show `git log --oneline -5` and `git status` as evidence; ask before push.

## Project-specific guidance

- Branch names for this roadmap: `feature/api-routing`, `feature/jwt-auth`,
  `feature/api-key-auth`, `feature/rate-limiting`, `fix/proxy-security`,
  `docs/architecture`.
- Commit messages use imperative scope: what changed and why, not how.
- Docs changes (`AGENTS.md`, `docs/*`, skills) get their own commits.

## Common mistakes

- Committing secrets or `.env` files (check `git diff --cached` for them).
- One giant commit mixing features, fixes, and formatting.
- `git commit -a -m "wip"` with no review.
- Force-pushing to `main` to "fix" history.

## Verification checklist

- [ ] `git status` clean except intended files.
- [ ] Staged diff reviewed, no secrets or junk.
- [ ] Message follows Conventional Commits.
- [ ] Branch name follows `type/short-name`.
- [ ] No push performed without approval.

## Relevant documentation

- <https://www.conventionalcommits.org/>
- <https://git-scm.com/book/en/v2>
- <https://docs.github.com/en/get-started/using-git/about-git>
