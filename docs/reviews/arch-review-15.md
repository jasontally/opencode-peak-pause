# Architecture review 15

Date: 2026-12-13
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: bare `/peak` enables a disabled plugin, then shows status. Code and
tests.
Verdict: **approve with findings**. No blocker or high finding.

`claude-tokens` on the changed files returned 26,646 input tokens, below the
70k limit.

## Findings

| Severity | Item | Resolution |
| --- | --- | --- |
| low | A bare `/peak` now enables a disabled plugin; a status-only check can change state. | Intentional. Recorded in the CHANGELOG and README. Disabling still requires `/peak off`. |
| low | The review thought the RPC bare toggle did not enable. | The RPC and command share `toggle`; a test now proves the RPC enables a disabled plugin. |
| low | `/peak off` while paused was tested only through the RPC. | Added a command-path test; it checks the release, title restore, and message. |
| low | Drive scripts are smoke checks. | Documented in `docs/testing.md`. |

## Verified

- Bare `/peak` on a paused session resumes before the enable branch.
- Bare `/peak` while enabled reports status only.
- Bare `/peak` while disabled enables, emits, and reports the change.
- `/peak off` disables globally, releases parked sessions, and restores titles.
- `/peak on` enables; unknown arguments show usage.
- RPC and command share one `toggle`; the palette cannot disable by accident.

## Checks

- `bun test`: 73 pass.
- `bun run typecheck`: pass.
- `bunx vite build`: pass.
- `bun run test:peak` and `bun run test:tier`: exit 0.

No blocker or high finding. `0.3.2` can be tagged.
