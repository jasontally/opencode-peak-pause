# Architecture review 17

Date: 2026-12-17
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5#low`)
Scope: OpenCode 2.6.0 compatibility migration. Desktop GUI moved from the
removed legacy Electron CJS bundle to the Psychoscript plugin format; deps
bumped to `@opencode/plugin`/`@opencode/schema` 2.6.0 and
`engines.opencode >=2.6.0 <3`; version 0.4.0.

Verdict: **approve with findings**. No blocker or high finding remains.

## Findings

| Severity | Location | Finding | Resolution |
| --- | --- | --- | --- |
| low | `gui/init.js` `resume` | A stale Resume toast or pill click for a session with no deferral fell through to the global enable path. | Guarded: `resume` returns without RPC when the session is not in the current pause map; command still calls `toggle`. Added tests. |
| low | `gui/init.js` `apply`, status seed | A changed event before the status response could re-toast old pauses or be overwritten by a late status response. | Changed event now seeds with `seeded` announce flag and sets `sawEvent`; late status is ignored after an event. Added test. |
| low | `gui/init.js` pill `show` | Expired `until` values stay visible until the server emits `changed`. | Accepted: the server emits `changed` on resume and off-peak. |
| low | `test/gui/plugin.test.ts` | Manifest test did not check capabilities against the schema enum. | Fixed to check `schema.properties.capabilities.items.enum`. |
| low | `.gitignore`, `dist/` | Stale GUI bundle comment and tracked legacy `dist/gui-experimental.cjs`. | Comment removed; tracked `dist` file deleted and removed from `files`. |
| medium | live Desktop check | GUI verified against a stub of the 2.6.0 Psychoscript services, not a running Desktop app. | Documented in `docs/testing.md` as a manual check before any GUI-changing release. |

## Verified

- `gui/init.js` matches the 2.6.0 Psychoscript contract: `defineWindow`,
  `Server.RpcAsync` (`{output}` wrapper and error messages), `Server.OnEvent`
  prefix `rpc.<id>.`, Toast duration in seconds, valid variants,
  `ComposerPill` `show`/`run`/`Refresh`, `I18n.T`, `AddCommand`.
- `gui/plugin.toml`: id pattern, version matches `package.json`, contract 1.21,
  capability `server-write`.
- `package.json`: `./gui-experimental` points to `./gui/plugin.toml`, `files`
  includes `gui` and excludes `dist`, deps and engines updated.
- Server, RPC, and TUI sources unchanged.
- Docs and CHANGELOG updated; no stale `build:gui` instructions.

## Checks

- `bun test`: 79 pass, 0 fail.
- `bun run typecheck`: pass.
- `test:mobile`: pass.
- `npm pack --dry-run`: includes `gui/` files.
- External TUI drive smoke `test:peak` on OpenCode 2.6.0: exit 0.
- Manual check: `/peak off` disables and bare `/peak` re-enables under
  OpenCode 2.6.0 TUI; synthetic notices deliver on the next wake.
