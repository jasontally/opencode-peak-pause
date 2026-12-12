# Architecture review 8

Date: 2026-12-12
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: TUI/GUI toast wiring tests, a `catalogUrl` option, and an
`opencode-drive` end-to-end harness.
Verdict: **approve**. No blocker or high finding.

`claude-tokens` on the changed sources, tests, docs, and Drive scripts returned
26064 input tokens, below the 70k limit.

## Findings

| Severity | File:line | Finding | Fix |
| --- | --- | --- | --- |
| medium | `tier-guard.drive.ts` | The first `pong` wait used the 5 s default and failed once on a cold start. | Both waits use `{ timeout: 15_000 }`; three reruns pass. |
| low | `peak-pause.drive.ts` | The docstring claimed the prompt parks "without an LLM request", which the script does not check. | Docstring corrected. |
| low | `run-peak.ts` | The fixed port produced a raw `EADDRINUSE` with a stale process. | Binds port 0 and passes `PEAK_CATALOG_URL` with `server.url`. |
| low | `peak-pause/src/catalog.ts:11` | A whitespace-only `catalogUrl` was accepted. | Trim before the length check; test added. |
| low | `tier-guard/test/plugin.test.ts` | The `capLimits` fix had no unit test. | Added a source-list test that clears `limit.input`, emits a start, and asserts the event. |

The reviewer's fourth finding, that an unused final `Llm.text("continued")` could
pass, was checked against `llm-state.ts`: unused responses make settlement wait
and then fail with `settlementTimeoutError`.

## Verified

- The fake-context tests import the real `src/tui` and `src/gui` modules and
  assert exact toast objects, including session ID and variant.
- `catalogSource` falls back on empty, non-string, and whitespace values. The
  override uses its own cache key.
- The JSX pragma matches `tsconfig.tui.json` and does not change production.
- `ui.waitFor` fails the Drive run when the toast or footer is absent.
- README, `docs/testing.md`, CHANGELOG, and version `0.2.2` agree.

## Checks

- `bun test`: 45 pass.
- `bun run typecheck`: server, TUI, GUI pass.
- `bunx vite build`: pass.
- `bun run test:tier`: pass three times.
- `bun run test:peak`: pass three times.
