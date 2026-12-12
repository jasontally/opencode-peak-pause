# Pause surface test matrix

One fixture: `test/fixtures/pause.ts`. It holds the pause state, original title,
expected title, RPC snapshot, toast, and footer. The server and UI copy use the
same helpers from `src/copy.ts` and `src/title.ts`.

| Surface | Test | Asserts |
| --- | --- | --- |
| Server | `test/surfaces.test.ts`, `test/plugin.test.ts` | title, RPC snapshot, deferral, resume restore |
| TUI | `test/ui/tui-status.test.tsx` | footer fits 42 columns and shows `/peak` |
| GUI | manual/Playwright on the app | toast, composer pill, Resume action |
| Mobile | `test/mobile/title.mobile.ts` | title marker and original title at 390 px |
| Failure | plugin tests | setup failure, deletion, interruption, unload restore |

Commands:

```sh
bun test
bun run test:mobile   # first: bunx playwright install chromium
```

The mobile file is a narrow-width title layout harness. A full app test belongs
in the OpenCode app e2e suite, which can load a fixture session and inspect the
real header. The contract fixture keeps the four surfaces from drifting.
