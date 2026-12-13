# Architecture review 14

Date: 2026-12-13
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: second-step confirmation for `/peak`. Code, tests, and docs.
Verdict: **approve with findings**. No blocker or high finding.

`claude-tokens` on the changed files returned 27,167 input tokens, below the
70k limit.

## Findings

| Severity | Item | Resolution |
| --- | --- | --- |
| low | The GUI palette item id `toggle` suggested a global switch. | Renamed to `status`; the command only resumes or reports. |
| low | No test for unknown `/peak` arguments or a bare command on a paused session. | Added both. |
| low | `readAction` silently maps an invalid RPC action to `undefined`. | The RPC schema restricts `action` to `on` or `off`; the fallback stays as a boundary guard. |
| low | The Drive scripts are smoke checks. | Documented in `docs/testing.md`. |

## Verified

- Bare `/peak` never changes global state. A paused session resumes; otherwise it
  reports the state and says `/peak off` disables.
- `/peak off` disables and releases every parked session. The title restores.
- `/peak on` enables. Unknown arguments show usage.
- The RPC `toggle` accepts an optional `on`/`off` action and shares the same
  internal toggle as the command.
- TUI and GUI call the RPC without an action, so their palette items cannot
  disable the plugin by accident.
- README, CHANGELOG, and version `0.3.1` agree.

## Checks

- `bun test`: 71 pass.
- `bun run typecheck`: pass.
- `bunx vite build`: pass.
- `bun run test:peak` and `bun run test:tier`: exit 0.

No blocker or high finding. `0.3.1` can be tagged.
