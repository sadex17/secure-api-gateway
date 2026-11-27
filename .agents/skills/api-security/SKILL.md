---
name: api-security
description: Apply authentication, authorization, input validation, and safe defaults to gateway routes. Use when adding auth, guarding endpoints, or handling tokens and keys.
---

# API Security

## Purpose

Ensure every gateway path enforces authentication, authorization, and input
safety by default.

## When to use it

- Adding JWT or API-key auth, or any guarded route.
- Handling tokens, secrets, CORS, body limits, or IP controls.
- Reviewing middleware order or proxy trust decisions.
- Responding to a security finding.

## Engineering principles

- Deny by default: unknown → 404, unauthenticated → 401, unauthorised → 403.
- Validate signature + claims (`exp`, `nbf`, `iss`/`aud`, allow-listed `alg`).
- Never accept `alg: none`; never trust client-supplied upstream URLs.
- Never log or return secrets; redact `Authorization` and API keys.
- Timeouts on every network hop.

## Step-by-step workflow

1. Identify the trust boundary (client → gateway → upstream) and the asset
   being protected.
2. Choose the mechanism (JWT, API key, IP allow-list) and where it runs in
   the middleware chain.
3. Validate: signature, claims/expiry, key scope, input shape/size.
4. Map failures to 401/403/429 without leaking reasons useful to attackers
   (log details server-side with redaction).
5. Add positive + negative tests (valid, expired, wrong audience, missing,
   malformed, over-size).
6. Document the behaviour in `docs/security-requirements.md` if it changes
   the contract.

## Project-specific guidance

- Middleware order: request-id → logging → CORS → body limits → IP controls
  → auth → rate limit → proxy. Auth always precedes proxying.
- API keys: compare with timing-safe equality, support scoping per route and
  revocation; store hashes server-side, never plaintext in logs.
- JWT: JWKS or static public keys from config only; clock-skew tolerance
  explicit and small.
- CORS: never `*` with credentials; allow-list origins from config.

## Common mistakes

- Trusting `X-Forwarded-For` from untrusted clients.
- Using client input to select upstream hosts (SSRF).
- Logging headers/bodies containing credentials.
- Returning stack traces or upstream internals on auth failure.

## Verification checklist

- [ ] Unauthenticated requests denied with correct status.
- [ ] Expired/forged/wrong-audience tokens rejected.
- [ ] Oversized/invalid bodies rejected before auth/proxy work.
- [ ] No secrets in logs, errors, or responses.
- [ ] Security-relevant behaviour has negative tests.

## Relevant documentation

- <https://owasp.org/www-project-api-security/>
- <https://www.rfc-editor.org/rfc/rfc8725.html> (JWT best practices)
- <https://expressjs.com/en/resources/middleware/cors.html>
