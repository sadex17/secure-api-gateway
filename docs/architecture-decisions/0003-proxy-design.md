# ADR 0003 — Reverse proxy design (Phase 2)

- Status: accepted
- Date: 2026-11-27
- Deciders: maintainer (approved stack) + agent

## Context

Phase 2 needs config-driven proxying with SSRF safety, timeouts, and
502/504 mapping. Verified `http-proxy-middleware@4.2.2` (latest 2026-11-27,
no peer deps, Express 4/5 compatible as plain middleware) and read its v4
API (`Options.pathFilter/pathRewrite/on`, `fixRequestBody`, plugin system).

## Decision

- **Library: `http-proxy-middleware@4`**, wrapped in our own
  `createUpstreamProxy()` — never used bare. Providing our own `on.error`
  automatically ejects the library's default error plugin, so responses keep
  our `{error:{code,message}}` shape.
- **Mount per prefix** (`app.use(route.prefix, proxy)`): Express segment
  matching (`/api` ≠ `/apix`) + Express strips the mount path, so
  `stripPrefix:true` needs no rewrite; `stripPrefix:false` re-prepends via
  `pathRewrite` function. Local routes are mounted before proxies, so even a
  `/` catch-all can never shadow `/health` or `/ready` (tested).
- **Timeouts are owned by the gateway**: a per-request timer destroys only
  the *upstream* socket and flags the request, so the resulting error maps
  to 504 deterministically. The library's `timeout` option was rejected — it
  arms the *client-facing* socket (client sees `socket hang up`, no 504
  possible; found by experiment). `proxyTimeout` was rejected — it races the
  timer with an indistinguishable ECONNRESET.
- **Body forwarding**: `express.json()` consumes the stream, so
  `fixRequestBody` re-serializes it — and must run LAST in `proxyReq`,
  because `write()` flushes headers (found by experiment: unhandled
  `ERR_HTTP_HEADERS_SENT` otherwise). Hop-by-hop headers are stripped
  before it; `upgrade` is stripped deliberately (no WS in Phase 2).
- **SSRF in two layers**: sync literal-IP/hostname block in `loadConfig`
  (config stays side-effect free) + async startup DNS resolution in
  `checkUpstreamHosts` (fail closed). `changeOrigin:true`,
  `secure:true` (verify upstream TLS), `xfwd:true`.
- **Known limitation**: per-request DNS re-resolution is not performed, so
  DNS-rebinding after the startup check is residual risk; mitigated by
  config-only targets. Documented in `ssrf-guard.ts`.

## Consequences

- New runtime dep: `http-proxy-middleware@^4` (justified above).
- Security tests pin: strip/preserve rewrite, 504/502 mapping, private-range
  rejection at both layers, `/health` immunity, hop-by-hop stripping.
