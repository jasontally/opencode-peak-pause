# Architecture review 7

Date: 2026-12-12
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: documentation refresh of `docs/research-models-dev.md` and the README
coverage bullet. No code change.
Verdict: **approve**. No blocker or high finding.

The change replaces exact models.dev counts with rough numbers and corrects the
stale claim that OpenCode does not read the v2 catalog.

## Findings

| Severity | File:line | Finding | Fix |
| --- | --- | --- | --- |
| low | `docs/research-models-dev.md:14` | The v1 cost field list omitted `output_audio`. | Added. |
| low | `docs/research-models-dev.md:46` | The `when` key list read as complete but omitted `batch` and other keys. | Added `batch` and an "not exhaustive" note. |
| low | `README.md:73`, `docs/research-models-dev.md:64` | "About 25 providers" understated the measured 27. | Changed to "25 to 30 providers". |

Re-review after the fixes: **approve**, no new defect.

## Verified

- OpenCode reads `https://models.dev/experimental/v2.0/api.json`
  (`packages/core/src/models-dev.ts:497`, `catalogPath`). The switch landed in
  commit `65096cd354`, release `v2.2.0`.
- OpenCode applies a multiplier only when it selects a service tier for a mode
  (`modeCost`); time conditions are dropped from `Model.Info.cost`.
- v1 `api.json` has no `multipliers` entries.
- Measured coverage is 87 time-conditioned entries across 27 providers. The
  rough "about 90" and "25 to 30" both contain the measured values.
- No other exact models.dev counts remain in the README or the research note.
- `opencode-go` still lists `deepseek-v4.1-flash` and `deepseek-v4-pro` with 2x
  weekday windows.

## Checks

- `claude-tokens README.md docs/research-models-dev.md`: 3277 input tokens,
  below the 70k limit.
- `bun test`: 38 pass.
- `bun run typecheck`: server, TUI, GUI pass.
