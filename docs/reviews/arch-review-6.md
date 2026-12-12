# Architecture review 6

Date: 2026-12-12
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: P0 sharing changes, always-hold simplification, short title, npm packaging,
surface fixture and tests.
Verdict: **approve with findings**. No blocker or high finding.

`claude-tokens` could not authenticate (`ANTHROPIC_API_KEY` unavailable). The
source and test trees are about 74 KB, estimated at about 18k tokens, below the
70k split point.

## Fixed before approval

| Severity | File:line | Finding | Fix |
| --- | --- | --- | --- |
| low | `src/policy.ts` | The dead `reset` field on allow decisions. | Removed from the type, returns, and tests. |
| info | `test/mobile/title.mobile.ts` | The mobile harness uses static HTML and its own CSS, so it proves layout, not the app. | Documented in `docs/testing.md`; the full app test belongs in the OpenCode app e2e suite. |

## Verified

- No cache, drain, phase, or five-minute window remains.
- Always-hold parks at the next primary request during a surcharge.
- Title `⏸ 3h · title` applies, counts down, and restores on finish, toggle,
  interrupt, armed expiry, deletion, and unload.
- The fixture and `src/copy.ts` keep title, RPC, toast, and footer strings
  aligned.
- npm pack includes LICENSE, CHANGELOG, src, dist, and README.
- Dependencies are `@opencode/plugin`/`@opencode/schema` 2.5.1, `effect` 4.1.0.

## Checks

- `bun test`: 38 pass.
- `bun run typecheck`: server, TUI, GUI pass.
- `bunx vite build`: pass.
- `npm pack --dry-run`: 16 files, 16.5 kB.
