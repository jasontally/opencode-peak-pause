# Architecture review 18

Date: 2026-12-17
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5#low`)
Scope: Fixes found during live OpenCode 2.6.0 Rune Desktop checks of the
Psychoscript GUI.

Verdict: **approve with findings**. No blocker or high finding remains.

## Findings

| Severity | Location | Finding | Resolution |
| --- | --- | --- | --- |
| high | `gui/lib.js` | Rune Psychoscript has no `Intl`; the pause toast threw `ReferenceError: Unknown identifier 'Intl'`. | Removed `Intl`. `pauseToast` takes a formatter; `gui/init.js` passes `I18n.Date(ms, "time")` and `I18n.Date(ms, "timeZone")`. |
| high | `gui/init.js` | Desktop `Server.RpcAsync` without a directory hit another location's plugin instance; Resume cleared stored state but did not wake the parked request. | `directoryFor(sessionID)` uses `Sessions.Get(sessionID)?.directory` or `Composer.Directory()`; RPC calls pass `{ directory }`. |
| medium | `src/index.ts` | Pause title marker was skipped when a session had no title yet; title generation then replaced it. | Empty title is treated as `""`; marker is written and restored. Added test. |
| low | `gui/init.js` | Throwing `new Error` plus `instanceof Error` depends on `Error`; replaced with `{ message }` and `lib.errorMessage`. | Fixed. |
| low | `test/gui/plugin.test.ts` | Capability check was a no-op. | Checks schema enum for each capability. |
| low | `gui/init.js` `OnEvent` | Events are not filtered by location; another location's pause can be announced. Pill and Resume target the correct session directory. | Accepted low; noted for future multi-location filtering. |
| low | `gui/init.js` initial `status` | Startup status may run before `Composer.Directory()` is available; events correct it. | Accepted low. |
| low | `src/index.ts` restore path | A session with no title restores to `""`; harmless. | Accepted. |

## Verified live on OpenCode 2.6.0 Rune Desktop

- Trust dialog showed `Peak Pause 0.4.0`, package source, and `server-write`.
- Pause showed the toast and composer pill with `I18n.Date` time
  (`Paused until 6:59 PM GMT-5`).
- Resume toast action resumed the parked request, showed the success toast,
  and the assistant reply arrived.
- `Ctrl+K` palette listed `Peak Pause`; running it showed the enabled status
  toast.
- TUI check: paused title was `⏸ 10h` on a title-less session and restored to
  `""` on resume.

## Checks

- `bun test`: 80 pass, 0 fail.
- `bun run typecheck`: pass.
- `test:mobile`: pass.
- TUI Drive `test:peak`: pass.
