# Security Policy

## Supported versions

Phase 0: no released code exists, so no versions are supported yet. Once
Phase 11 ships `v1.0.0`, this table will list maintained release lines.

| Version | Supported |
|---|---|
| (unreleased) | n/a — pre-release, no security guarantees |

## Reporting a vulnerability

- **Do not** open a public GitHub issue for suspected vulnerabilities.
- Contact the maintainer privately (add a contact address here before Phase 1).
- Include: affected commit/tag, reproduction steps, impact assessment, and
  whether the issue exposes secrets or enables SSRF/auth bypass.
- Expect acknowledgement within 72 hours and a remediation plan once a
  release line exists.

## Baseline guarantees we build toward

See `docs/security-requirements.md` for the numbered requirements (auth,
SSRF guards, rate limiting, secret hygiene, supply chain, runtime). Every
security-relevant change needs negative tests and a `security:`-prefixed
commit where appropriate.
