# Architecture review 16

Date: 2026-12-13
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: cache documentation alignment with 0.3.2. Documentation only.
Verdict: **approve**. No blocker, high, or medium finding.

`claude-tokens` on the three changed docs is under 10k input tokens.

## Findings

| Severity | Item | Resolution |
| --- | --- | --- |
| high | `docs/research-models-dev.md` claimed there was no fixed five-minute window, but unknown models use a five-minute step. | Now stated as a conservative fallback, not a provider fact. |
| medium | README did not mention the five-minute fallback for models without a TTL. | Added. |
| medium | The design mixed "survival" and `bounds`. | Uses `bounds(now − lastPrimaryAt).hi` and `bounds(resumeAt − lastPrimaryAt).lo`. |
| medium | The design status said 0.3.0 only. | "Phases 1 and 2 implemented through 0.3.2; Phase 3 deferred." |
| low | The design section and columns used old terms. | `## Bounds`; columns "Warm probability" and "Pairs". |
| low | 9,746 and 9,781 had no population labels. | 9,746 is consecutive request pairs; the peak/off-peak counts are requests. |
| low | README coverage count had no date. | "As of the December 2026 catalog." |

## Verified

- No banned claim remains: "no cache check", "does not use a cache lifetime", or
  "five-minute window".
- Estimate order matches the code: explicit TTL, DeepSeek prior, learned curve,
  then a five-minute fallback.
- Compaction and model switch reset the step state; a low cache rate alone does
  not.
- The design, README, and research note agree with `src/cache.ts`,
  `src/curve.ts`, `src/policy.ts`, and `src/index.ts`.

No code changed. No test run was needed.
