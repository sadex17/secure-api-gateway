---
name: devsecops
description: Wire verification, secret hygiene, supply-chain checks, and release readiness. Use when adding scans, audits, CI gates, or preparing versioned releases.
---

# DevSecOps

## Purpose

Make security verification automatic and releases boring: every change is
scanned, every release is traceable, no secrets ever leak.

## When to use it

- Adding `npm audit`, secret scanning, image scanning, or dependency review.
- Defining release steps (tag, changelog, image tag parity).
- Reviewing supply-chain risk of a new dependency.
- Preparing Docker Hub publication (Phase 11).

## Engineering principles

- Least privilege everywhere: tokens, CI permissions, container users.
- Scan on every change: SAST/lint, dependency audit, secret scan, image scan.
- Reproducible builds from `main`; immutable release tags (`vX.Y.Z`).
- Fail closed: audit/high-severity findings block release until waived with
  a recorded reason and expiry.
- No manual artifacts; no `latest`-only releases.

## Step-by-step workflow

1. Inventory: dependencies, base images, secrets surface, exposed ports.
2. Add gates in order: typecheck/lint/test → `npm audit` → secret scan
   (e.g. gitleaks) → image build + scan (later phases).
3. Assess new dependencies: maintenance, CVEs, license, necessity; record
   in an ADR.
4. For releases: update `CHANGELOG.md`, tag `vX.Y.Z`, build image with the
   same tag, attach notes. Maintainer performs the push/publish.
5. Report scan outputs verbatim; distinguish fixed vs. waived findings.

## Project-specific guidance

- Phase 0: no publishing, no pushes. Establish scripts and workflow files
  only with maintainer approval.
- Future required gates: `npm audit --omit=dev`, dependency-review on PRs,
  gitleaks on history, image scan (e.g. Trivy) before Docker Hub push.
- Redis and upstream TLS posture are release blockers — document them in
  `docs/security-requirements.md`.

## Common mistakes

- Waiving audit findings without a record.
- Scanning only `dependencies` while dev deps pull vulns into builds.
- Tagging images `latest` without a versioned tag.
- Storing registry credentials in the repo or image.

## Verification checklist

- [ ] Audit/scan commands run with output shown.
- [ ] Findings triaged (fixed or recorded waiver with expiry).
- [ ] CHANGELOG updated for user-facing changes.
- [ ] Release tag matches image tag and changelog version.
- [ ] No secrets in history, logs, or layers.

## Relevant documentation

- <https://docs.npmjs.com/cli/v10/commands/npm-audit>
- <https://github.com/gitleaks/gitleaks>
- <https://docs.docker.com/scout/> / <https://aquasecurity.github.io/trivy/>
