# Architecture review 11

Date: 2026-12-13
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: replace the aggregate snapshot and window rule in the cache-aware pause
design with exact `session.step.ended` usage. Design only; no code changes.
Verdict: **approve with findings**. No blocker. One high item is a phase 1
verification gate.

`claude-tokens` on the design document is 5,670 input tokens, below the 70k
limit.

## Why the window rule is superseded

OpenCode publishes `session.step.ended` from the primary runner
(`packages/core/src/session/runner/step.ts:254`) with exact `tokens`, `cost`,
`finish`, and `assistantMessageID`. Title, generate, and compaction do not
publish it. The event removes the need to diff cumulative
`Session.Info.tokens` and the need to count requests in a window.

The previous window rule was a correctness guard around a coarse signal. It is
not more elegant than per-session tracking; it is extra state for a problem the
step event already solves.

## Findings

| Severity | Item | Resolution |
| --- | --- | --- |
| high, verify | Plugin delivery of `session.step.ended` must be ordered before the next primary `model.request`. | Phase 1 merge gate. |
| medium | `P` was the prior cache read. | Use the prior prompt total as a lower bound. |
| medium | The gap anchored at step end. | Anchor at `model.request` start. |
| low | The event lacks model and kind. | Take both from the primary `model.request`. |
| low, verify | A failed retry must mark `record.failure` so it emits no `step.ended`. | Phase 1 merge gate. |
| approved | Replace the window rule and aggregate diff. | Done in the design. |
| approved | Keep no aggregate fallback. | A host without the event sends now. |

## Minimal state

```
lastPrimaryAt       model.request start time
lastPrimaryModel    providerID/modelID from the request
lastStepPrompt      input + cache.read + cache.write
lastStepCacheRate   cache.read / lastStepPrompt
```

## Approved

- Cost gate, path factors, static prior.
- `balanced` default; `always` opt-in.
- Per-step state from `session.step.ended`.
- Free vs Go subscription distinction.
- One-time skip notice in phase 1.5, TUI/GUI only.

## Checks

No code changed. Phase 1 must verify event delivery order and the failed-retry
path before merge.
