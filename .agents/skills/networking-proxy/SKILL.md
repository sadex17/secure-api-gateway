---
name: networking-proxy
description: Implement reverse-proxy routing, upstream safety, header handling, and timeouts. Use when adding routes, forwarding requests, or configuring upstreams.
---

# Networking & Proxy

## Purpose

Forward client requests to configured upstreams safely, preserving correctness
of headers, paths, timeouts, and error mapping.

## When to use it

- Adding or changing proxy routes / upstream config.
- Handling `X-Forwarded-*`, path rewriting, or hop-by-hop headers.
- Setting connect/response/body timeouts.
- Debugging bad-gateway, hanging, or SSRF-adjacent issues.

## Engineering principles

- Upstreams come only from validated server config — never client input.
- Block private/link-local/metadata addresses unless explicitly enabled for
  local dev with a logged warning.
- Strip hop-by-hop headers; set `X-Forwarded-*` only behind explicit
  trusted-proxy config.
- Every hop has a timeout; upstream failures map to 502/504, never hang.
- Preserve method, path semantics, and correlation id; don't leak internals.

## Step-by-step workflow

1. Read the route table and upstream config schema first.
2. Define match rule (prefix/host), rewrite rule, allowed methods, per-route
   timeouts and body limits.
3. Implement: resolve upstream from config → validate target → forward with
   timeout and correlation id → map response/error.
4. Handle errors: DNS/connect/timeout → 502/504 with safe message; log
   details server-side.
5. Test with a local stub upstream: happy path, timeout, refused, large body,
   header propagation.
6. Document the route and config vars in README/docs.

## Project-specific guidance

- Candidate libraries (verify before adopting): `http-proxy-middleware` for
  Express integration. Record the ADR with maintenance check.
- `trust proxy` must match deployment topology (e.g. single trusted LB).
  Document the expected value in `.env.example`.
- Health endpoints (`/health`, `/ready`) never proxy; they are answered
  locally (see logging/monitoring scope).

## Common mistakes

- Building upstream URLs from query params or `Host` headers.
- Forgetting to strip `Connection`, `Transfer-Encoding`, `Keep-Alive`.
- No upstream timeout → hung client connections.
- Proxying `/health` to an upstream.

## Verification checklist

- [ ] Route resolves only to configured upstreams.
- [ ] Private-range targets rejected by default.
- [ ] Timeouts fire and return 502/504 with safe messages.
- [ ] Hop-by-hop headers handled; correlation id propagated.
- [ ] Stub-upstream tests cover success and failure modes.

## Relevant documentation

- <https://github.com/chimurai/http-proxy-middleware>
- <https://nodejs.org/api/http.html>
- <https://owasp.org/www-community/attacks/Server_Side_Request_Forgery>
