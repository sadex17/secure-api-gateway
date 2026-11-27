---
name: backend-typescript
description: Write strict TypeScript for Node.js backend services in this gateway. Use when creating modules, configuring tsconfig, handling errors, or reviewing types.
---

# Backend TypeScript

## Purpose

Produce type-safe, readable Node.js backend code with strict TypeScript and
consistent error handling.

## When to use it

- Creating or modifying any `src/**/*.ts` file.
- Setting up `tsconfig.json`, lint, or build scripts.
- Defining config schemas, middleware, or error types.
- Reviewing code for type safety.

## Engineering principles

- `strict: true`; prefer `unknown` at I/O boundaries, narrow explicitly.
- Explicit exported interfaces; no implicit `any`.
- Small pure functions where possible; async with timeouts.
- One error-handling path mapping known errors to HTTP statuses.
- No `eslint-disable` / `@ts-ignore` without a dated reason comment.

## Step-by-step workflow

1. Read the consuming module's types and the central config type first.
2. Define (or reuse) interfaces for inputs/outputs before implementing.
3. Validate at boundaries (env, headers, body, upstream responses) with
   explicit checks or a schema validator.
4. Implement the happy path, then known error cases, then timeouts.
5. Run `npx tsc --noEmit` and the linter; fix all findings.
6. Add/extend unit tests for the new behaviour.

## Project-specific guidance

- Config: single `loadConfig()` returning a frozen, fully-typed object.
  Fail fast with a message naming the bad variable.
- Errors: use a discriminated `GatewayError` (code, status, message, cause).
  Map to responses in one middleware; never leak stack traces to clients.
- Logging: pass a child logger with request id; never log secrets.
- Naming: `camelCase` functions, `PascalCase` types, `kebab-case` files.

## Common mistakes

- `any` for request bodies or env vars.
- Throwing raw strings or untyped errors.
- Reading `process.env` outside the config module.
- Swallowing promise rejections without logging/responding.

## Verification checklist

- [ ] `npx tsc --noEmit` passes.
- [ ] Linter passes with no new suppressions.
- [ ] Boundary inputs validated, not cast.
- [ ] Errors map to correct HTTP statuses.
- [ ] No secrets in logs or error responses.

## Relevant documentation

- <https://www.typescriptlang.org/docs/handbook/strict.html>
- <https://nodejs.org/api/errors.html>
- <https://expressjs.com/en/guide/error-handling.html>
