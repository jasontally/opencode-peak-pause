# Architecture review 4

Date: 2026-11-28
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: removal of cache-lifetime lookup and fixed five-minute cache window.
Verdict: **approve with findings**. No blocker or high finding. All findings are
fixed or recorded here.

## Verified

- No model/provider `settings.cache.ttl` read, no models.dev TTL parsing, no
  canonical join, no persisted `ttlMs`.
- `decide` uses one fixed window for no-cache, expired, survives-wait, drain,
  armed, override, and disabled paths.
- Old deferrals and catalog entries that still contain the removed fields decode
  successfully and drop them.
- No dead imports from the removal.
- Tests and all three typechecks pass; the GUI builds.

## Findings and fixes

| # | Severity | File:line | Finding | Fix |
| --- | --- | --- | --- | --- |
| F1 | medium | `test/policy.test.ts` | No five-minute boundary tests. | Added age 4:59, 5:00, 5:01, an exact `remaining == wait` case, and armed with a dead cache. |
| F2 | low | `src/index.ts:463` | `CACHE_TTL_MS` was reused as the resume fallback, which coupled two meanings. | Added `RESUME_FALLBACK_MS` for the override window. |
| F3 | low | `src/policy.ts:5` | `CACHE_TTL_MS` kept the removed TTL term. | Renamed to `CACHE_WINDOW_MS`. |
| F4 | low | `test/catalog.test.ts` | Nothing proved a catalog TTL is ignored. | The fixture still contains a `5m` cache write; the test asserts no `cacheTtlMs` field. |
| F5 | medium | `docs/reviews/` | No record for this change. | This file. |
| F6 | info | `docs/research-models-dev.md:116` | Unverified line citation. | Verified `packages/core/src/models-dev.ts:351`. |

## Result

- `bun test`: 39 pass.
- `bun run typecheck`: server, TUI, and GUI pass.
- `bunx vite build`: GUI bundle builds.
- No open blocker or high finding.
