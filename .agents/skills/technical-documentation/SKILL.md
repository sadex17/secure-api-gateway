---
name: technical-documentation
description: Write clear README, docs, ADRs, and changelog entries for gateway decisions and APIs. Use when documenting architecture, config, routes, or releases.
---

# Technical Documentation

## Purpose

Make the gateway usable by a stranger: accurate README, current docs,
decisions with reasons, and a truthful changelog.

## When to use it

- Creating/updating `README.md`, `docs/*`, `CONTRIBUTING.md`, `SECURITY.md`.
- Recording an architecture decision (ADR).
- Documenting routes, config vars, or operational behaviour.
- Writing changelog entries.

## Engineering principles

- Docs are part of the deliverable, not an afterthought.
- One place for each fact: README points to `docs/`; no duplicated tables
  that drift.
- Concrete over abstract: commands, env vars, ports, example requests.
- Decisions record context, options, choice, and consequences (ADR).
- Never document behaviour you have not verified.

## Step-by-step workflow

1. Identify the reader (new dev, operator, security reviewer) and their job.
2. Draft: what it is → how to run/configure → how to verify → where to look
   next.
3. Include exact commands, file paths, and example inputs/outputs.
4. For decisions: create `docs/architecture-decisions/NNNN-title.md` with
   status, context, options, decision, consequences.
5. Update `CHANGELOG.md` (Unreleased section) for user-facing changes.
6. Re-read the rendered result for stale references and broken links.

## Project-specific guidance

- Required docs: `docs/architecture.md` (with Mermaid diagram),
  `docs/security-requirements.md`, `docs/development-workflow.md`,
  `docs/roadmap.md`, plus ADRs per significant choice.
- Every env var in code must appear in `.env.example` and README config table.
- Mermaid diagrams show trust boundaries: clients → gateway → auth/rate
  limit → upstreams, plus Redis and logging side-channels.

## Common mistakes

- Documenting planned features as if they already exist.
- Copy-pasting config tables that disagree with code.
- ADRs that record the choice but not the rejected alternatives.
- Changelog entries like "misc fixes" with no user impact.

## Verification checklist

- [ ] Commands and paths verified by inspection or execution.
- [ ] No references to unimplemented features as existing.
- [ ] Config docs match `.env.example`.
- [ ] ADR filed for significant decisions.
- [ ] Changelog updated where applicable.

## Relevant documentation

- <https://keepachangelog.com/en/1.0.0/>
- <https://mermaid.js.org/syntax/flowchart.html>
- <https://www.writethedocs.org/guide/writing/beginners/>
