---
name: testing-qa
description: Design and run Vitest suites for gateway behavior including auth and proxy edge cases. Use when adding tests, fixing bugs, or reporting test results.
---

# Testing & QA

## Purpose

Prove gateway behaviour with fast, deterministic tests — especially negative
cases (bad auth, over-limit, upstream failure).

## When to use it

- Adding or changing any behaviour in `src/`.
- Fixing a bug (first reproduce with a failing test).
- Reporting test results to the maintainer.
- Setting up coverage thresholds or test scripts.

## Engineering principles

- Behaviour over implementation: test status codes, headers, and contracts.
- Every security path gets negative tests (expired/forged/missing creds).
- Deterministic: stub upstreams and Redis/fake timers; no real network.
- Never claim tests passed without running them and showing output.
- Keep suites fast; integration tests clearly separated from unit tests.

## Step-by-step workflow

1. Identify the contract: given request X with config Y, expect status Z.
2. Write the failing test first (TDD preferred for auth/limits/proxy).
3. Implement the minimal code to pass.
4. Run the relevant suite: `npm test -- <file>` then the full `npm test`.
5. Check coverage of the touched module; add edge cases (timeouts, large
   bodies, malformed input).
6. Report exact command + result (pass/fail counts), never paraphrase.

## Project-specific guidance

- Stack: Vitest + Supertest-style HTTP assertions against the app (no live
  ports in unit tests); stub upstream with a local handler or `nock`-style
  mock once dependencies are chosen.
- Required cases per area:
  - Auth: valid, expired, wrong `aud`/`iss`, bad signature, missing header.
  - Rate limit: under/at/over limit, window rollover, Redis failure mode.
  - Proxy: success, timeout → 504, refused → 502, path rewrite correctness.
- Time-dependent tests use fake timers, not sleeps.

## Common mistakes

- Only testing the happy path.
- Hitting real upstreams or real Redis in unit tests.
- Time-based flakiness (`setTimeout` races).
- Editing tests to match buggy code instead of fixing the code.

## Verification checklist

- [ ] Failing-then-passing cycle observed for bug fixes.
- [ ] Negative cases present for auth/limits/proxy.
- [ ] Full suite run reported with command and output.
- [ ] No network-dependent unit tests.
- [ ] Coverage of touched lines is explicit.

## Relevant documentation

- <https://vitest.dev/guide/>
- <https://github.com/ladjs/supertest> (or chosen HTTP test lib)
- <https://owasp.org/www-project-web-security-testing-guide/>
