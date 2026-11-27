---
name: debugging
description: Systematically diagnose gateway failures across config, auth, proxy, and Redis. Use when tests fail, the server misbehaves, or an error needs root-causing.
---

# Debugging

## Purpose

Find root causes quickly without guessing: reproduce, isolate, fix, and
regression-test.

## When to use it

- Failing tests, 4xx/5xx surprises, hangs, or crashes.
- Upstream 502/504, Redis errors, config load failures.
- Flaky tests or shutdown/ leak issues.
- Any "it works on my machine" situation.

## Engineering principles

- Reproduce first; no fix without a reproduction.
- Isolate layers: config → middleware order → auth → rate limit → proxy →
  upstream/Redis.
- Read the actual error, config, and logs — don't assume.
- Smallest fix that addresses the cause; regression test included.
- Report what was run and observed, not what "should" happen.

## Step-by-step workflow

1. Restate the symptom: exact command, expected vs. actual (status, logs).
2. Reproduce minimally (single test case or curl against local/stub).
3. Gather evidence: `git status`/`git diff` (what changed?), logs with
   correlation id, effective config (redacted), upstream/Redis reachability.
4. Form one hypothesis, test it (add logging or a focused test), observe.
5. Fix the cause, add/adjust a regression test, run the relevant suite +
   typecheck/lint.
6. Summarize: cause, fix, files changed, verification output, follow-ups.

## Project-specific guidance

- Common culprits: wrong `TRUST_PROXY`, missing env (config fail-fast),
  upstream URL typo/blocked range, Redis down (check fail-open/closed
  policy), middleware order swapped, body-limit too low, port in use.
- Use `/health` (process alive?) vs `/ready` (deps reachable?) to split
  local vs dependency failures.
- Redact secrets when pasting config/logs; keep correlation ids.
- Node specifics: unhandled rejections, open handles keeping Vitest alive,
  `SIGTERM` handling in Docker.

## Common mistakes

- Changing three things at once and declaring victory.
- "Fixing" tests to match broken behaviour.
- Adding `console.log` everywhere instead of one hypothesis-driven probe.
- Claiming fixed without re-running the reproduction.

## Verification checklist

- [ ] Reproduction steps documented.
- [ ] Root cause identified with evidence.
- [ ] Regression test added and fails-without-fix verified (or explained).
- [ ] Relevant suite + typecheck/lint pass with output shown.
- [ ] No secrets in pasted logs/config.

## Relevant documentation

- <https://nodejs.org/en/docs/guides/debugging-getting-started>
- <https://vitest.dev/guide/debugging.html>
- <https://expressjs.com/en/guide/debugging.html>
