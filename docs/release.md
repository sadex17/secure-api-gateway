# Release runbook — Secure API Gateway

How `vX.Y.Z` goes from `main` to Docker Hub (`sdx17/secure-api-gateway`).
The maintainer performs steps 3–5; the agent prepares everything else.

## 1. Prerequisites (one time)

- Docker Hub account `sdx17` with a **scoped access token**
  (Account Settings → Security → Access Tokens, read/write on the repo).
  Never use the account password; never commit the token.
- GitHub repo secrets (Settings → Secrets → Actions):
  `DOCKERHUB_USERNAME` = `sdx17`, `DOCKERHUB_TOKEN` = the access token above.
- Branch protection on `main` requires the Phase 10 gates
  (`verify`, `audit`, `supply-chain`, `secrets`, `image`) — see
  `docs/architecture-decisions/0010-ci.md`.

## 2. Tag parity rule (blocks the release if broken)

Git tag, image tag, changelog, and `package.json` must agree:

| Artifact | Value for this release |
|---|---|
| Git tag | `v1.0.0` |
| Image tags | `sdx17/secure-api-gateway:1.0.0` (canonical) + `sdx17/secure-api-gateway:latest` (same digest) |
| `CHANGELOG.md` | `## [1.0.0] - 2026-12-18` |
| `package.json` | `"version": "1.0.0"` |

`release.yml` enforces this in CI before any push to the registry.
Never move a tag; a bad release is fixed by a new patch (`v1.0.1`), never
by re-tagging. Never publish `latest`-only.

## 3. Cut the release

```bash
git checkout main && git pull --ff-only
npm run typecheck && npm run lint && npm run test:coverage
npm audit --audit-level=high
# CHANGELOG top section == version below, package.json matches:
git tag -a v1.0.0 -m "Release v1.0.0"
git push origin main v1.0.0
```

Pushing the tag triggers `.github/workflows/release.yml`: parity check →
`docker login` (token via stdin, never printed) → build → push both tags.

## 4. Verify the published image (acceptance: a stranger can run it)

On any machine with Docker, no repo checkout needed:

```bash
docker pull sdx17/secure-api-gateway:1.0.0
docker run -d --name gateway -p 3000:3000 \
  -e PORT=3000 -e LOG_LEVEL=info \
  sdx17/secure-api-gateway:1.0.0
curl -sf http://localhost:3000/health   # 200, liveness
curl -sf http://localhost:3000/ready    # 200 with empty deps, no env config
docker exec gateway whoami              # gateway (non-root)
docker stop gateway
docker inspect -f '{{.State.ExitCode}}' gateway   # 0 (graceful drain)
```

With real config, pass `--env-file .env` instead of `-e` flags and expect
`/ready` to reflect upstream/Redis reachability (see README config table).

## 5. Rollback

- Bad image, registry-side: `docker pull sdx17/secure-api-gateway:<prev>`
  still resolves (tags are immutable) — pin the previous version and
  redeploy; then cut a new patch release.
- Bad tag pushed by mistake: do **not** delete/re-push the tag. Cut the next
  patch version with a CHANGELOG entry explaining the skip.
