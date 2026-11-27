---
name: code-review
description: Review gateway changes for correctness, security, tests, and maintainability. Use when asked to review a diff, branch, or pull request.
---

# Code Review

## Purpose

Catch bugs, security gaps, and maintainability debt before code reaches `main`.

## When to use it

- Reviewing `git diff`, a branch, or a PR.
- Pre-commit self-review.
- Auditing auth, proxy, config, or error-handling changes.
- Mentoring: explaining *why* a change is requested.

## Engineering principles

- Correctness first, then security, then tests, then readability.
- Small diffs; one concern per review.
- Findings are specific: file, line, problem, suggested fix, severity.
- Praise good patterns; don't nitpick style the linter covers.
- Never approve code with failing checks, secrets, or untested security paths.

## Step-by-step workflow

1. Get context: branch purpose, linked roadmap phase, related ADR.
2. Read the full diff (`git diff main...HEAD` or `git diff --cached`).
3. Check in order: (a) does it do what it claims? (b) security impact —
   auth bypass, SSRF, secret leak, trust-proxy, timeouts? (c) tests cover
   positive + negative cases? (d) types/lint/docs updated?
4. Run typecheck/lint/tests if the change is local (report output).
5. Deliver verdict: approve / request changes / needs discussion, with a
   prioritized finding list. Explain the *why* for learning.

## Project-specific guidance

- High-risk files: auth middleware, route table, upstream validation,
  rate limiter, config loader, error handler, Dockerfile.
- Always verify: upstream targets from config only, timeouts present,
  `Authorization` never logged, middleware order preserved, `/health`
  stays local.
- Finding severity: blocker (security/correctness), should-fix (tests/docs),
  nit (style, non-blocking).

## Common mistakes

- Approving large mixed diffs without asking to split them.
- Focusing on formatting while missing an SSRF or auth bypass.
- "LGTM" on code whose tests were never run.
- Requesting abstractions instead of the smallest correct fix.

## Verification checklist

- [ ] Full diff read, not just the description.
- [ ] Security paths checked against `api-security` rules.
- [ ] Tests present for new behaviour, including negatives.
- [ ] Typecheck/lint status known (run or cited).
- [ ] Verdict and next steps explicit.

## Relevant documentation

- <https://google.github.io/eng-practices/review/reviewer/>
- <https://owasp.org/www-project-code-review-guide/>
