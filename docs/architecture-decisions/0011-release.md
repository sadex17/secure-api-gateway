# ADR 0011 — Versioned release and Docker Hub publication (Phase 11)

- Status: accepted
- Date: 2026-12-18
- Deciders: maintainer + agent

## Context

Phases 0–10 leave a verified `main` with no publishing path: no image
registry, no tag discipline, no runbook a stranger could follow. Phase 11
must turn `main` into installable artifacts without weakening the Phase 10
gates. Registry owner is `sdx17` (maintainer's Docker Hub); the GitHub repo
is `sadex17/secure-api-gateway`. First release is `1.0.0`
(`package.json` already carries it; no tags exist yet).

## Options considered

1. **Manual `docker push` from a laptop** — pros: no CI work; cons: snowflake
   artifact, credentials on a workstation, no parity enforcement, no audit
   trail. Rejected.
2. **Tag-triggered CI publish (chosen)** — pros: reproducible build from the
   tagged commit, parity gate before push, secrets stay in GitHub Secrets,
   every publish traceable to a tag; cons: first green publish only
   observable after the maintainer pushes the tag (same remote-only limit
   as Phase 10).
3. **`latest`-only tagging** — pros: short docs; cons: unrepeatable deploys,
   violates the devsecops skill (`no latest-only releases`). Rejected:
   `latest` ships only alongside the versioned tag, same digest.

## Decision

- **Image name `sdx17/secure-api-gateway`**; per release two tags from one
  build: `<X.Y.Z>` (canonical — equals git tag minus `v`, `CHANGELOG.md`
  section, `package.json` version) and `latest` (same digest, convenience).
- **`.github/workflows/release.yml`** runs on `v*.*.*` tag pushes only:
  `checkout` → `setup-node` → parity check (fail closed) → `docker login`
  via stdin (scoped access token, never printed) → `build-push-action`
  with `push: true`. Pins reuse Phase 10 (`checkout v7.0.1`,
  `setup-node v7.2.0`, `buildx v4.4.1`, `build-push v7.4.0`);
  `permissions: contents: read`; no images from branches/PRs.
- **Docs are the deliverable alongside the workflow**: `docs/release.md`
  (prereqs, tag parity table, cut/verify/rollback), README pull-and-run
  section, `CHANGELOG.md [1.0.0]`.
- Tags are immutable: never move one; fix a bad release with a new patch.

## Consequences

- First publish happens on the first pushed tag — not observable from this
  environment (no registry credentials here by design); maintainer runs
  `docs/release.md` steps 3–5 and the pull-and-run check.
- Follow-ups (not this phase): image scan (Trivy/Scout) before push, image
  signing/attestations, digest pinning in compose, Dependabot for actions.
