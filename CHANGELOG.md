# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project will adhere to [Semantic Versioning](https://semver.org/)
once releases begin (Phase 11).

## [Unreleased]

### Added

- Phase 1 minimal HTTP server: strict-TS Express 5 app with centralized
  config validation, `/`, `/health`, `/ready`, consistent 404/error
  responses, helmet secure headers, pino structured logging with secret
  redaction, SIGTERM/SIGINT graceful shutdown, Vitest unit + integration
  suites, and `dev`/`build`/`start`/`test`/`typecheck`/`lint` scripts.
