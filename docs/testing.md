# Pause surface test matrix

One fixture: `test/fixtures/pause.ts`. It holds the pause state, original title,
expected title, RPC snapshot, toast, and footer. The server and UI copy use the
same helpers from `src/copy.ts` and `src/title.ts`.

| Surface | Test | Asserts |
| --- | --- | --- |
| Server | `test/surfaces.test.ts`, `test/plugin.test.ts` | title, RPC snapshot, deferral, resume restore |
| TUI wiring | `test/ui/toast.test.ts` | one toast per new pause, command session ID, success and failure toasts, unload |
| TUI render | `test/ui/tui-status.test.tsx` | footer fits 42 columns and shows `/peak` |
| GUI wiring | `test/gui/toast.test.ts` | Psychoscript window half: status fetch, changed and notice events, toast text and Resume action, composer pill, command, failure toast |
| Real TUI | external `opencode-drive` harness | toast and footer appear in a launched OpenCode TUI |
| Mobile | `test/mobile/title.mobile.ts` | title marker and original title at 390 px |
| Gate | `test/cache.test.ts`, `test/policy.test.ts` | survival, prices, tiers, path factors, warm/cold, modes, fallbacks |
| Learned curve | `test/curve.test.ts` | sample floor, decay, learned bounds |
| Step state | `test/plugin.test.ts` | warm long send, cache notice, failed step |
| Failure | plugin tests | setup failure, deletion, interruption, unload restore |

Commands:

```sh
bun test
bun run test:mobile   # first: bunx playwright install chromium
```

The mobile file is a narrow-width title layout harness. A full app test belongs
in the OpenCode app e2e suite, which can load a fixture session and inspect the
real header. The contract fixture keeps the surfaces from drifting.

The GUI unit tests use a stub of the Psychoscript services. Before a release that
changes the GUI, run one live OpenCode 2.6.0 Desktop check: the command, the
toast, and the Resume composer pill.

The Drive harness loads the plugin from a local checkout, points `catalogUrl` at
a local catalog, and waits for the pause toast and footer. The Drive scripts are
smoke checks: they exit non-zero on a missing indicator or settlement failure,
but they print no assertion summary. It needs
`opencode-drive` and `effect@4.0.1` in its own tool package; do not add Drive to
the plugin dependencies.
