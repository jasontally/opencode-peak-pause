# Architecture review 19

Date: 2026-12-17
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5#low`)
Scope: OpenCode 2.6.1 dependency bump, live 2.6.1 verification, and review
against the core-plugin research corpus (`docs/core-plugins/aspects.md` and
`standards.md` in `/home/jtally/opencode`).

Verdict: **approve**. No open blocker, high, medium, or low finding.

## Findings

| Severity | Location | Finding | Resolution |
| --- | --- | --- | --- |
| medium | `src/catalog.ts:12` | Core rule I6: `catalogUrl` was accepted without an `http:`/`https:` scheme check. | `catalogSource` validates with `new URL` and accepts only `http:`/`https:`; otherwise returns `CATALOG_URL`. Added tests for `file:`, `ftp:`, and malformed values. |

## Core-plugin corpus check

- G3: existing 20 s timeout and 32 MB byte cap.
- G9: catalog decoded with Schema.
- H6: failed fetch logs and keeps cached rules.
- C1/C3: scoped fibers; no module-level per-Location state.
- K8: no secret logging.
- L1/L12: tests and review record present.
- README deviations match: A2, B2, F1 (options `mode`, `catalogUrl` via
  `ctx.options`), L2, and GUI outside the core server-plugin contract.

## 2.6.1 verification

- `@opencode/plugin` and `@opencode/schema` 2.6.1; engines `>=2.6.0 <3`.
- `bun test`: 80 pass; `bun run typecheck`: pass; `test:mobile`: pass.
- TUI Drive `test:peak` on 2.6.1: exit 0.
- Rune Desktop 2.6.1: trust dialog, pause toast and composer pill, paused
  title `⏸ 10h`, Resume toast action resumes and shows pong, title restored,
  `Ctrl+K` palette `Peak Pause` command shows enabled status toast.
- Core review tokens: 27,362 input tokens for the compared files plus corpus;
  final catalog fix review: 5,911 tokens.
