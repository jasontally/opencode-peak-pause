# Architecture review 1

Date: 2026-11-27
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5#low`)
Scope: v0.1 Promise plugin that disabled models with `ctx.model.transform`.
Verdict: **block**. No blocker or high finding may ship open.

## High

| # | File:line | Finding | Resolution |
| --- | --- | --- | --- |
| H1 | `src/peak.ts:87-110` | An unsupported key inside `not` inverted to a match, so a surcharge applied on a schedule the plugin could not evaluate. | Replaced with three-valued logic. `unknown` is reported as not peak; `not(unknown)` stays unknown. Tests at `test/peak.test.ts`. |
| H2 | `src/index.ts:82,114` | The model transform registration was discarded; cleanup only cleared the timer. | The model transform was removed by design. The hold is an Effect hook in the plugin scope, so scope teardown releases it. |
| H3 | `src/index.ts:68-75` | Paused state was assigned before `ctx.model.reload()`, so a failed reload left stale state. | No reload remains. The hold loop re-reads state after every wake, and `finish` writes only after the release decision. |
| H4 | `test/` | No tests for the setup decision, guard, cache, or cleanup. | Pure decision tests added in `test/policy.test.ts`; catalog, time, and storage tests added. |

## Medium

| # | File:line | Finding | Resolution |
| --- | --- | --- | --- |
| M1 | `src/index.ts:6` | Cache key ignored `options.source`. | There is no configurable source. The key is `catalog` and the source is fixed. |
| M2 | `src/index.ts:46-65` | A successful empty fetch overwrote good rules. | `refresh` keeps the previous rules and logs when the result is empty. |
| M3 | `src/index.ts:56-63` | A failed refresh retried every 30 s. | The retry gate is 5 minutes and the refresh loop wakes every 5 minutes. |
| M4 | `src/peak.ts:47-70` | Windows crossing midnight never matched. | `test` detects a lower bound above its upper bound and matches either side of the wrap. |
| M5 | `src/catalog.ts:10-14` | One malformed multiplier dropped the whole model. | Each multiplier is decoded separately; valid ones survive. |
| M6 | `package.json:15` | `effect` was pinned to 4.1.7 while the host uses 4.1.0. | Pinned to 4.1.0, the host version. |

## Low

| # | File:line | Finding | Resolution |
| --- | --- | --- | --- |
| L1 | `src/peak.ts:87` | Empty condition semantics were implicit. | Documented and tested: top level empty matches, leaf empty is unknown, `all: []` true, `any: []` false. |
| L2 | `src/catalog.ts:9` | `canonical_id` was stored but unused. | Removed from the rule. |
| L3 | `src/index.ts:23` | An invalid `mode` silently became `block`. | Options were removed entirely. |
| L4 | `src/peak.ts:116` | `factorOf` mixes input and output price paths. | Documented as the largest numeric leaf; a mixed factor reports the larger. |
| L5 | `src/index.ts:78` | Setup blocked on a cold catalog fetch. | The plugin adopts the cache synchronously and forks the network refresh. |
| L6 | `src/index.ts:82` | Default-model behavior was unchecked. | Core falls back when the requested default is disabled (`packages/core/src/model.ts:304`). The disable approach is gone. |
| L7 | `docs/reviews/` | The review record was missing. | This file. |
| L8 | `README.md:27` | The README claimed unsupported conditions never hold, which was false under `not`. | Fixed with three-valued logic; README now says they are never peak. |
| L9 | `docs/research-models-dev.md` | Coverage and schema claims were unverified. | Reproduction commands and source lines added. |

## Follow-up

The v0.1 design was replaced after user review. The final design parks requests in
`model.request`, adds cache-aware drain, KV recovery, RPC, and TUI/GUI surfaces.
A second architecture review covers that rewrite.
