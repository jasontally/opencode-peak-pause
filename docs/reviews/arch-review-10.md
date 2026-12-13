# Architecture review 10

Date: 2026-12-13
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: cache-aware pause policy for Peak Pause 0.3.0. Design only; no code
changes.
Verdict: **approve with findings**. No blocker. The one high finding is folded
into the design. Two phase 1 merge gates remain verification checks.

`claude-tokens` on the design document returned 4,189 input tokens, below the
70k limit.

## Rounds

1. Initial design: cost gate, TTL fallback, static survival prior.
2. Correction round: free vs Go subscription, cold-cache formula, per-request
   snapshot, path-specific peak factors.
3. Snapshot round: concurrent and title/compaction contamination.
4. Written-document check: formula and rule verification.

## Findings

| Severity | Location | Finding | Resolution |
| --- | --- | --- | --- |
| high | `docs/design-cache-aware-pause.md` window rule | A token delta can include title, compaction, or concurrent request tokens. | Window count, exactly one primary request, `session.idle` snapshot, discard otherwise. Tests added. |
| medium | cost model, `P` | `P` from cache read alone underestimates the next cacheable prefix after a cold request. | `P` is cache read plus cache write. |
| medium | window rule | Closing at `session.idle` without taking a snapshot lets a late delta land in the next window. | Idle snapshot added. |
| medium | restart rule | Warm-on-restart did not state `p1`. | `p1` comes from survival at `resumeAt − lastPrimaryAt`. |
| low | phase list | The skip notice was listed in phase 1 and phase 1.5. | Moved to phase 1.5 only. |
| low | mobile claim | "Mobile keeps the title behavior only" was not reviewed. | Replaced with "no mobile UI change". |
| low | window rule | The delta attribution to the previous window was ambiguous. | Stated explicitly. |
| low | header | The document claimed the review ran before this file existed. | This record is now the source. |
| verify | open check 1 | `Session.Info.tokens` update timing is a phase 1 merge gate. | Listed as a gate, not a later check. |
| verify | open check 2 | Internal retries may double count. | Listed as a phase 1 merge gate. |

## Approved

- Cost gate with path-specific peak factors.
- Static survival prior for DeepSeek; explicit TTL for models that set one.
- Per-request snapshot with window counting.
- `balanced` default; `always` opt-in; `off`.
- Free means all list prices zero; Go subscription with cost 0 still runs the
  gate.
- One skip notice per session per peak window, TUI/GUI only, phase 1.5.
- Cache keepalive rejected; longer TTL upgrade deferred to phase 3.

## Evidence

- 9,746 consecutive DeepSeek requests: warm through 30 minutes, then decay.
- 670 peak-hour requests: 96.7% warm, 3.1% cold.
- Warm 228k pause: about $0.031 loss.
- Already-cold 681k pause: about $0.102 gain.

## Open checks for implementation

1. Token update timing before phase 1 merge.
2. Retry behavior before phase 1 merge.
3. Anthropic write scope before phase 3.
4. Anthropic default TTL and 1h write price before phase 3.

No blocker or unmitigated high finding remains in the design. Phase 1 must not
merge until checks 1 and 2 pass.
