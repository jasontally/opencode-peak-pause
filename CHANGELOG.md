# Changelog

## 0.4.1

- Update `@opencode/plugin` and `@opencode/schema` to 2.6.6. The OpenCode 2.6.6 plugin API changes are additive: no server, TUI, RPC, or GUI code changes are required.
- Keep the Psychoscript manifest `contract = "1.21"` and `server-write` capability; 2.6.6 adds optional `server-rpc` and 1.22 features that this plugin does not need.
- Verified on OpenCode 2.6.6 TUI and Rune Desktop.

## 0.4.0

- Move the desktop GUI part to the OpenCode 2.6.0 Psychoscript plugin format:
  `./gui-experimental` exports `gui/plugin.toml`, and the window code is plain
  CommonJS in `gui/init.js`. The legacy prebuilt Electron CJS bundle is no
  longer supported by OpenCode 2.6.0.
- Update `@opencode/plugin` and `@opencode/schema` to 2.6.1 and require
  OpenCode `>=2.6.0 <3`. Verified on OpenCode 2.6.1 TUI and Rune Desktop.
- Reject `catalogUrl` values that are not `http:` or `https:` and keep the
  default catalog.
- Keep server, RPC, TUI, `/peak`, pause indicator, and cache gate behavior.
- Use Psychoscript `I18n.Date` for toast times instead of `Intl`; scope GUI RPC
  calls to the session or window workspace directory; write and restore the
  title marker when a session has no title yet.
- Remove the Vite GUI build. The GUI toast and pill use the Psychoscript
  `Toast`, `ComposerPill`, `Command`, `Server`, and `I18n` services.

## 0.3.2

- A bare `/peak` now enables Peak Pause when it is disabled, then shows status.
  Disabling still requires `/peak off`.

## 0.3.1

- A bare `/peak` now shows status and never disables the plugin. Use
  `/peak off` to disable and `/peak on` to enable.
- The RPC `toggle` method accepts an explicit `on` or `off` action.

## 0.3.0

- Add the `balanced` cache-aware cost gate. Pause only when the expected peak
  saving exceeds the cache risk. `always` keeps the 0.2.x behavior; `off`
  disables pauses.
- Use exact `session.step.ended` usage instead of cumulative counters.
- Add a skip notice when a warm request is sent now.
- Learn a per-model cache survival curve from completed steps.

## 0.2.2

- Add a `catalogUrl` plugin option for a mirror or a test catalog. It uses its
  own cache entry.
- Add TUI and GUI toast wiring tests and an `opencode-drive` end-to-end check.

## 0.2.1

- Publish the release to npm. No behaviour change since 0.2.0.

## 0.2.0

- Remove cache-aware drain and the fixed five-minute cache window. Peak Pause
  now parks at the next model request during a surcharge.
- Shorten the session-title marker to `⏸ 4h · <title>`.
- Add a portable server `/peak` command for the mobile client.
- Add npm packaging metadata and update to OpenCode plugin/schema 2.5.1.
