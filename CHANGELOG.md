# Changelog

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
