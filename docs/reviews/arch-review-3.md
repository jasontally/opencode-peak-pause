# Architecture review 3

Date: 2026-11-27
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5#low`)
Scope: fixed code from review 2.
Verdict: **approve with findings**. No high findings. All medium findings below
are fixed in this change.

## Verified

- `releaseAll` is lazy and global disable releases parked holds.
- Holds and recoveries run in a `FiberMap`; deletion and interruption remove the
  fiber before storage is cleared.
- The timeout covers the response body, and recovery does not await the first
  refresh.
- Per-session resume releases the same parked waiter and lets the request run.
- `finish` checks waiter identity.
- Missing-session handling uses a typed or textual not-found check.
- The model is persisted with `drain` and `armed`.
- RPC outputs decode with Effect Schema.
- GUI and TUI cleanups are returned.

## Medium findings and fixes

| # | File:line | Finding | Fix |
| --- | --- | --- | --- |
| 1 | `src/index.ts:373` | `idle` re-armed a pause after a global disable. | `idle` clears the drain and the pill when disabled. Test: "idle does not arm a pause after a global disable". |
| 2 | `src/index.ts:302` | A duplicate hold waited on a waiter that an interrupted first hold deleted without completing. | The non-success exit completes the deferred before deleting it. Test: "a duplicate hold joins the first and is released with it". |
| 3 | `src/index.ts:436` | The no-rule recovery poll did not race the resume waiter. | It now races the poll sleep against the waiter and breaks on resume. |
| 4 | `src/index.ts:464` | Recovery for a missing session still wrote state through `finish`. | A missing session removes storage and memory entries directly, with no write. |
| 5 | `src/index.ts:399` | A restored `drain` was skipped by `expireArmed`. | `expireArmed` accepts `drain`, converts it to `armed` while peak lasts, and clears it at the window edge. |
| 6 | `test/plugin.test.ts` | Toggle, duplicate, recovery, and idle paths were untested. | Tests added for per-session resume, duplicate hold, recovery release, idle after disable, deletion, and global disable. |

## Low findings

| # | Finding | Status |
| --- | --- | --- |
| 7 | `emit` casts the snapshot at the RPC boundary. | Accepted: the RPC schema validates the value, and the cast bridges the JSON schema output type. |
| 8 | `/peak` on an unpaused session disables globally. | Intended by the approved three-state command. README states it explicitly. |
| 9 | User interruption clears the deferral without a continuation. | Intended and documented: only a shutdown leaves a recovery deferral. |
| 10 | A request that arrives while a parked fiber finishes can run without parking. | Rare concurrent-primary edge case; documented in README. |

## Checks

- `bun test`: 37 pass.
- `bun run typecheck`: server, TUI, and GUI configs pass.
- `bunx vite build`: GUI bundle builds.
- No open blocker or high finding.
