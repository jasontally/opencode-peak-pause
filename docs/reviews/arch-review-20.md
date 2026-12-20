# Architecture review 20

Date: 2026-12-20
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: OpenCode 2.6.6 dependency bump and verification. Version 0.4.1.

Verdict: **approve**. No findings.

## Changes

- `package.json`, `bun.lock`: `@opencode/plugin` and `@opencode/schema`
  2.6.1 → 2.6.6; version 0.4.0 → 0.4.1.
- `gui/plugin.toml`: version 0.4.1; keeps `contract = "1.21"` and
  `capabilities = ["server-write"]`.
- `README.md`: version line 0.4.1.
- `CHANGELOG.md`: 0.4.1 entry.
- No source code change.

## 2.6.6 plugin-system review

- Server, TUI, and RPC type declarations are unchanged from 2.6.1.
- GUI contract 1.22 is additive: optional `server-rpc` and `shaders`
  capabilities, `.jsx`/`.ts`/`.tsx` entries, new slots and services.
  `Server.RpcAsync` remains satisfied by `server-write`; contract 1.21 remains
  valid on a 1.22 host.
- Schema adds `GuiBundle.files`/`filesError` for Web and remote GUI fetch caps
  (512 files, 2 MiB each, 16 MiB total). `gui/` has four small files and
  `package.json` files includes `gui`.
- No 1.22 feature is needed.

## Checks on 2.6.6

- `bun test`: 80 pass; `bun run typecheck`: pass; `test:mobile`: pass.
- TUI Drive `test:peak`: pass.
- Rune Desktop 2.6.6: trust dialog, pause toast/pill, paused title `⏸ 4h`,
  Resume toast action + reply, title restored, `Ctrl+K` Peak Pause command.
- Core corpus aspects/standards re-checked; no new deviations.
- Review sizing: 26,616 input tokens including corpus.
