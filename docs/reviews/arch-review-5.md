# Architecture review 5

Date: 2026-11-30
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: compact pause-title countdown for mobile.
Verdict: **approve with findings**. No blocker. All findings are fixed.

## Findings and fixes

| # | Severity | File:line | Finding | Fix |
| --- | --- | --- | --- | --- |
| 1 | medium | `src/index.ts:177` | A late title apply could put the marker back after a resume. | A `Semaphore` serializes title writes, and `applyPauseTitle` re-checks that the pause still exists after it acquires the lock. |
| 2 | medium | `src/index.ts:256` | `hold` stored `until` once; a repeated window left the countdown frozen. | The hold loop updates the pause and title when the next off-peak target changes. |
| 3 | medium | `src/index.ts:578` | A shutdown or plugin removal could leave the marker. | A scope finalizer restores every paused title. A hard process kill is documented. |
| 4 | low | `src/index.ts:668` | The title loop had no error boundary. | Each iteration catches and logs, then sleeps 60 seconds. |
| 5 | low | `src/index.ts:402` | An armed pause with no rule never cleared. | It clears when the catalog is loaded; an empty catalog still waits. |
| 6 | low | `src/title.ts` | Marker-only titles and `NaN` were not handled. | The marker is optional in the strip pattern; `NaN` returns `0s`; tests added. |

## Checks

- `bun test`: 43 pass.
- `bun run typecheck`: server, TUI, and GUI pass.
- `bunx vite build`: GUI bundle builds.
- The title is not added to hooks, synthetic messages, or prompts.
