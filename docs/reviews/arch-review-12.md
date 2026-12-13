# Architecture review 12

Date: 2026-12-13
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: whole 0.3.0 phase plan, Phase 1 checklist, and cross-phase interfaces.
Design only; no code changes.
Verdict: **approve with findings**. No blocker. One high item is a Phase 1
coding gate.

`claude-tokens` on the design document is about 5.5k input tokens, below the 70k
limit.

## Findings

| Severity | Item | Resolution |
| --- | --- | --- |
| high, verify | Event delivery order of `session.step.ended` before the next primary `model.request`. | Sequence guard sends now if stale; verify before coding. |
| medium | The freshness guard compared a hook clock with an event clock. | Use `requestSeq` and `stepSeq` counts. |
| medium | Compaction needs an explicit reset marker. | Increment a generation on compaction/model switch; ignore late steps. |
| medium | The prior table used median cache rates, not warm probability. | Use warm probability from the first 70% by time, with Wilson bounds. |
| low | Per-session persistence was planned without a Phase 2 need. | Drop it in Phase 1; restart sends now. |
| low | The profile carried `ttl` as well as `survival`. | Drop `ttl`; it is an input to the profile builder. |
| low | The decision returned costs. | Return `{ action, reason, gain }`; log costs. |
| approved | Phase 3 longer TTL. | Defer/reject; no current peak model has a TTL. |

## Phase 1 checklist

1. Verify event delivery order and the failed-retry path. **Before coding.**
2. `src/cache.ts`: `survival`, static prior, profile builder, expected cost,
   gain. Pure.
3. `src/policy.ts`: `decide` returns `{ action, reason, gain }`.
4. `src/store.ts`: in-memory step state and `mode`.
5. `src/index.ts`: update state on primary `model.request` and
   `session.step.ended`; sequence freshness guard; reset on compaction and model
   switch.
6. Tests: unit, event ordering, failed retry, restart, free/Go, tiers, path
   factors.
7. Replay: prior fit on the first 70% by time; score the last 30%.

## Phase order

- **1 (0.3.0):** checklist above. No notice.
- **1.5:** skip notice from `reason`, TUI/GUI only.
- **2:** learned curve, same events, plugs into `CacheProfile.survival`.
- **Deferred:** TTL upgrade. Reject unless measured.

## Approved

- Cost gate with path-specific factors.
- Exact `session.step.ended` usage.
- Sequence freshness guard.
- `CacheProfile` seam and decision reason.
- `balanced` default; `always` opt-in.
- Warm-probability prior with a 70/30 split.
- Phase 3 deferral.

No blocker. Phase 1 must not start until the event-delivery and retry checks
pass.
