# Changelog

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
