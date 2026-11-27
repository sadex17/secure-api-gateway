---
name: github-workflows
description: Set up GitHub Actions CI, branch protection expectations, and release hygiene. Use when adding CI, Docker builds, security scans, or preparing releases.
---

# GitHub Workflows

## Purpose

Automate verification (typecheck, lint, test, audit, image build) so `main`
stays releasable, without touching remote settings in Phase 0.

## When to use it

- Creating or modifying `.github/workflows/*`.
- Adding CI jobs for Node, Docker, or security scanning.
- Preparing versioning, changelog, or release notes.
- Explaining PRs, checks, tags, and releases to the maintainer.

## Engineering principles

- CI fails fast on typecheck → lint → test → audit.
- Pinned action versions (SHA or immutable tag), minimal permissions.
- Secrets only via GitHub Secrets; never echoed in logs.
- Every image build is reproducible from `main`; no manual artifacts.
- Do not push, create releases, or change remote settings in Phase 0.

## Step-by-step workflow

1. Read existing workflows (if any) before adding new ones.
2. Define jobs: `verify` (node LTS, `npm ci`, typecheck, lint, test),
   `audit` (`npm audit` / dependency review), `docker` (build, no push on PR).
3. Use explicit Node version (LTS), cache `npm`, set timeouts per job.
4. For releases (later phases): tag `vX.Y.Z`, changelog entry, built image
   tagged identically, release notes from changelog.
5. Validate workflow YAML locally (parse + `actionlint` if available) and
   report that remote runs require a push/PR by the maintainer.

## Project-specific guidance

- Roadmap phases 10–11 own CI/DevSecOps and Docker Hub publication; Phase 0
  only scaffolds `.github/workflows/` if the maintainer approves.
- Required future checks: typecheck, lint, `vitest run`, `npm audit --omit=dev`
  (or equivalent), Docker build, secret scan (e.g. gitleaks).
- Keep workflows small and commented: what each job proves and why.

## Common mistakes

- `pull_request_target` with untrusted checkout, or over-broad `permissions`.
- Printing secrets or full env dumps in job logs.
- Unpinned `actions/*@main` leading to supply-chain drift.
- Claiming "CI passes" without a remote run observed by the maintainer.

## Verification checklist

- [ ] YAML parses; job names and triggers correct.
- [ ] Actions pinned; permissions minimal.
- [ ] No secrets in logs or workflow files.
- [ ] Local equivalents of CI steps pass.
- [ ] No remote changes made without approval.

## Relevant documentation

- <https://docs.github.com/en/actions>
- <https://docs.github.com/en/actions/security-guides>
- <https://keepachangelog.com/en/1.0.0/>
