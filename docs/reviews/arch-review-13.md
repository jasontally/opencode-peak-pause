# Architecture review 13

Date: 2026-12-13
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: implementation of the cache-aware Peak Pause 0.3.0. Code and tests.
Verdict: **approve with findings**. No blocker or high finding open.

`claude-tokens` on the changed code and docs returned 40,082 input tokens,
below the 70k limit.

## Findings

| Severity | Item | Resolution |
| --- | --- | --- |
| high | Sequence guard could stall after a request with no step event. | Realign `stepSeq = requestSeq` when stale; clear state on interruption. Test added. |
| medium | A late step from before a compaction could be accepted. | Remove the generation reset in `resetLive`; late steps fail the generation check. Test added. |
| medium | A held request anchored its gap before the pause. | Anchor `lastPrimaryAt` and `pendingGap` after the hold resumes. Test asserts the 30–60 min curve bin. |
| medium | Free models and zero-gain requests returned `cache-risk`, which could show a notice. | Free returns `allow("free")`; zero gain returns `allow("no-gain")`; only `cache-risk` notifies. Test asserts the reason. |
| low | A failed `session.get` could pause on an unknown cache. | Balanced mode returns `allow("session-unknown")`. |
| low | `stepStates` and `noticeKeys` grew for sessions that were never deleted. | Cleared on interruption and delete. |
| low | A corrupt curve was replaced silently. | Log and reset on decode failure or wrong bin count. |
| low | The free check ignores `cache.write`. | Conservative; no code change. |
| low | The Drive scripts are smoke checks. | Documented in `docs/testing.md`. |

## Verified

- Gate math: warm/cold formulas, per-path factors, tier prices, `p0` upper and
  `p1` lower bounds, two-size check, no division by zero.
- Go subscription uses list prices; a zero session cost is not free.
- TTL takes precedence over the learned curve; the curve needs 50 samples.
- `balanced` default; `always` and `off`.
- Notice: one RPC event per session per peak window; TUI/GUI only.
- Core APIs only; no DB reads.

## Checks

- `bun test`: 70 pass.
- `bun run typecheck`: pass.
- `bunx vite build`: pass.
- `bun run test:peak` and `bun run test:tier`: exit 0.

No blocker or high finding remains. 0.3.0 can be tagged.
