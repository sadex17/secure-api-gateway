# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project will adhere to [Semantic Versioning](https://semver.org/)
once releases begin (Phase 11).

## [Unreleased]

### Added

- Phase 2 reverse proxy: config-driven `UPSTREAMS` route table with prefix
  routing, strip/preserve path rewrite, per-route timeouts, SSRF guard
  (literal-IP block + startup DNS check, `ALLOW_PRIVATE_UPSTREAMS` dev
  override), 502/504 error mapping, request-id propagation, hop-by-hop
  header stripping, and stub-upstream integration tests.

- Phase 1 minimal HTTP server: strict-TS Express 5 app with centralized
  config validation, `/`, `/health`, `/ready`, consistent 404/error
  responses, helmet secure headers, pino structured logging with secret
  redaction, SIGTERM/SIGINT graceful shutdown, Vitest unit + integration
  suites, and `dev`/`build`/`start`/`test`/`typecheck`/`lint` scripts.
