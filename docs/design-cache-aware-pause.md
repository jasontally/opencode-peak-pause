# Cache-aware pause design

Status: Phases 1 and 2 implemented through 0.3.2; Phase 3 deferred. Architect
reviews: **approve with findings**. Review 11 covers exact `session.step.ended`
usage; review 12 covers the phase plan; review 13 covers the implementation.
No blocker or high finding is open.

## Problem

The 0.2.2 policy parks every primary request during a surcharge. That is not
always cheaper. A prompt cache read is 50x cheaper than input on the main
DeepSeek model, so a pause that kills a warm cache can cost more than the peak
premium it avoids.

Observed on this machine:

- A warm 228k-token request paused from 01:18 to 04:00 UTC. It resumed with a
  0.008 cache rate. Off-peak cost was about $0.034; the same request at peak with
  a warm cache was about $0.0028. The pause lost about $0.031.
- A request after a 21-hour idle was already cold. The pause saved about
  $0.102 with no cache penalty.
- Of 670 peak-hour requests on `opencode-go/deepseek-v4.1-flash`, 96.7% were
  cache-warm (median rate 0.998, token-weighted 0.96). Always pausing loses on
  almost all of them.

## Decision

Ship a **cost gate** as the default `balanced` mode. Pause only when the
expected off-peak saving exceeds the expected cold-cache penalty, with a safety
margin.

`always` keeps the 0.2.2 behavior as an opt-in. `off` disables pauses.

## Signals

| Signal | Source | Use | Rating |
| --- | --- | --- | --- |
| Peak windows and `factor` | models.dev v2 `cost.multipliers` | When to pause, and the per-path multiplier | Schedule reliable; some entries inferred |
| Input, output, cache read prices | `Model.Info.cost` | Cost math | Reliable |
| Cache write price and TTL keys (`5m`, `1h`) | models.dev v2 `cache.write` | Write cost, TTL options | Hint; OpenCode keeps only the first TTL |
| Context tiers | `Model.Info.cost` and raw overrides | Price at the prompt size | Reliable |
| Requested cache TTL | `Model.Info.settings.cache.ttl` | Bounds when set | Reliable when present |
| `session.step.ended` | OpenCode | Exact last primary prompt, cache rate, time | Reliable; one event per successful primary step |
| `model.request`, `session.idle`, `session.compaction.*` | OpenCode | Request boundaries and resets | Reliable |
| `http.request` / `http.response` | OpenCode | Cache markers and headers | Not used; the step event is sufficient |
| Observed cache rate after gaps | Learned | Warm curve | Learned; static prior ships first |

Do not use `Session.Info.cost` for decisions. It has no peak multiplier. Do not
treat a Go subscription session with cost 0 as free: Go has a dollar allowance.
Free means every list price is zero.

## Cost model

Definitions for one request:

- `P`: cached prefix tokens.
- `D`: new suffix tokens.
- `N = P + D`: prompt tokens.
- `pi`, `pr`, `pw`, `po`: input, cache read, cache write, output list prices.
- `fi`, `fr`, `fw`, `fo`: factors for each path. Peak uses the raw models.dev
  factor object; off-peak uses 1.

```
warm(f) = fr·P·pr + fi·D·pi + (pw > 0 ? fw·D·pw : 0)
cold(f) = pw > 0 ? (fw·P·pw + fi·D·pi) : (fi·N·pi)
E(f, p) = p·warm(f) + (1 − p)·cold(f)
```

The cold path writes the prefix when the provider has an explicit cache write.
DeepSeek has `pw = 0`, so a cold request is `N·pi`.

Expected costs:

```
E_peak  = E(f_peak, p0_hi)
E_pause = E(1, p1_lo)
gain    = E_peak − E_pause
margin  = max(0.0001, 0.25·E_peak)
```

Pause only when `gain > margin` at both `N_lo` and `N_hi`, for every candidate
tier. Otherwise send now.

- `N_lo` = `lastStepPrompt` (the previous prompt total).
- `N_hi` = `2·N_lo + 4096`.
- `P = lastStepPrompt` (the previous prompt total; a lower bound on the next
  cached prefix). `D = N − P`.
- `p0 = bounds(now − lastPrimaryAt).hi`.
- `p1 = bounds(resumeAt − lastPrimaryAt).lo`.
- Output is excluded (`O = 0`). It only adds `(fo − 1)·O·po` to the gain, so the
  gate is a lower bound on the saving.

Path factors matter. If a factor scales only input, the cache-read saving is
different from a uniform 2x. Evaluate the raw factor object per path.

## Bounds

### Explicit TTL

When `Model.Info.settings.cache.ttl` is set:

```
s(g) = 1  when g < TTL − 60s
s(g) = 0  otherwise
```

Anthropic offers 5m and 1h. models.dev prices both:

- Haiku 5.5: write 5m $0.125/M, 1h $0.20/M; read $0.01/M.
- Sonnet 5.5: write 5m $2.50/M, 1h $4.00/M; read $0.10/M.

The 1h option can survive a peak window but costs more to write. The TTL
upgrade is deferred; no current peak model has a TTL.

### Unknown TTL

DeepSeek has no TTL and no cache write price. Use the measured prior from 9,746
consecutive DeepSeek request pairs:

These are warm probabilities from the first 70% of the DeepSeek requests by
time, not median cache rates. The lower 95% bound is used for `p1`; the upper
bound is used for `p0`.

| Gap | Warm probability | Lower 95% | Pairs |
| --- | ---: | ---: | ---: |
| 0–1 min | 1.000 | 0.999 | 6,051 |
| 1–5 min | 0.979 | 0.960 | 389 |
| 5–15 min | 0.993 | 0.963 | 148 |
| 15–30 min | 0.975 | 0.913 | 80 |
| 30–60 min | 0.672 | 0.553 | 67 |
| 60–120 min | 0.413 | 0.283 | 46 |
| 2–6 h | 0.315 | 0.207 | 54 |
| 6–24 h | 0.450 | 0.258 | 20 |
| ≥24 h | 0.000 | 0.000 | 2 |

Use the Wilson 95% bound: upper for `p0`, lower for `p1`. Bins under 50 samples
borrow the next larger bin. Unknown model with no curve: step at 5 minutes
(warm below 4 minutes, cold otherwise).

Fit the prior on the first 70% by time. Do not refit after the test. The 24,971
all-model pairs are only for a generic prior; they are not the DeepSeek pass
criteria.

## Per-step state

Use exact per-step usage, not cumulative counters. OpenCode publishes
`session.step.ended` for each successful primary assistant step
(`packages/core/src/session/runner/step.ts:254`). The event carries `sessionID`,
`assistantMessageID`, `finish`, `cost`, `tokens` (input, output, reasoning,
cache read, cache write), and files.

Title, generate, and compaction do not publish this event. The event therefore
filters the primary path without a window count.

State, in memory only:

```
lastPrimaryAt       model.request start time
lastPrimaryModel    providerID/modelID from the primary request
lastStepPrompt      input + cache.read + cache.write
lastStepCacheRate   cache.read / lastStepPrompt
requestSeq          primary requests started
stepSeq             successful step events seen
requestGeneration   generation captured at the last primary request
generation          increment on compaction or model switch
```

### Freshness guard

Use sequence counts, not two wall clocks:

- At the gate, before incrementing for the current request: if
  `stepSeq < requestSeq`, the previous request has no step. Send now. Then set
  `stepSeq = requestSeq` so a cancelled or interrupted request cannot stall the
  counters permanently. Then increment `requestSeq`, store the start time, the
  model, and `requestGeneration = generation`.
- On each `session.step.ended`: if `requestGeneration === generation`,
  `stepSeq += 1`, then update prompt and cache rate. Otherwise ignore the late
  step.
- This covers delayed delivery, concurrent requests, failed steps, and a retry
  that never emits.
- A late step from before a compaction or model switch is ignored by the
  generation check.

No per-session persistence in Phase 1. After a restart, the first request sends
now. A new session with zero tokens is cold and may pause. This avoids a storage
migration that Phase 2 does not need.

### Reset and fallback

- New session, no tokens: cache cold. A pause is safe.
- Tokens but no state (plugin restart): send now.
- Compaction: increment the generation and clear the step state.
- Model switch: increment the generation; state is per model.
- Interruption: clear the session step state so the next request sends now.
- Prefix change other than compaction or a model switch: not visible. The gate
  does not reset on a low observed cache rate, because a cold step still writes
  its prompt for the next request.
- Override: `/peak` sends now and clears the deferral.
- A host without `session.step.ended`: send now.

## Gate interface

```
CacheProfile {
  bounds(gap): { lo: number; hi: number }
  source: "ttl" | "prior" | "learned"
}

Decision {
  action: "allow" | "hold"
  reason: string
  gain: number
}
```

Phase 1 builds the profile from `Model.Info.settings.cache.ttl`, `Model.Info.cost`,
and the static prior. Phase 2 replaces `bounds` with learned bins. Phase 3 is
deferred. Costs are logged, not returned.

## Modes and UX

- `balanced` (default): the cost gate.
- `always`: the 0.2.2 behavior.
- `off`: no pauses.

Phase 1.5: one status notice per session per peak window when the gate sends now
instead of pausing: "Sent now to keep the prompt cache." A TUI/GUI toast or
status line, not a transcript message. No mobile UI change.

## Tests

Unit:

- Warm 0–1 min, 228k tokens: pause.
- 01:18→04:00 warm: send now. The gate must reject this pause.
- Cold or idle ≥24 h: pause.
- Anthropic 5m TTL: gap 3 min pauses; gap 6 min sends now.
- Unknown TTL, no curve: 5-minute step.
- Free model (all list prices 0): send now.
- Go subscription, session cost 0, nonzero list prices: gate applies.
- Missing list prices: send now.
- Compaction: next primary cold, pause allowed.
- Model switch: no shared state.
- Tier crossing at `N_hi`: send now.
- A step event updates the exact prompt and cache rate.
- A failed step followed by a retry updates state only on the success.
- A title or compaction step does not overwrite primary state.
- Restart with tokens but no step state: send now.
- New session with no tokens: pause allowed.
- Event delivery: the step event is processed before the next primary request.
- Per-path factor: input-only 2x differs from uniform 2x.
- Cold formula with `pw > 0`: prefix write plus suffix input.

Historical replay over 9,746 DeepSeek request pairs, split 70/30 by time:

1. `balanced` total cost ≤ `never`.
2. `balanced` total cost ≤ `always`.
3. No single pause with realized loss above $0.005.
4. Pause count ≥ 50% of realized-savings pauses.

## Phases

Phase 1 (0.3.0, implemented):

1. Verify event delivery order and the failed-retry path. These are merge gates.
2. `src/cache.ts`: bounds, static prior, profile builder, `expectedCost`,
   `gain`. Pure.
3. `src/policy.ts`: `decide` returns `{ action, reason, gain }`.
4. `src/store.ts`: in-memory step state and `mode`.
5. `src/index.ts`: update state on primary `model.request` and
   `session.step.ended`; sequence freshness guard; reset on compaction and model
   switch.
6. Tests and the 70/30 replay.

Phase 1.5:

- One skip notice per session per peak window, from `reason`. TUI/GUI only.
- No transcript message; no mobile UI change.

Phase 2 (implemented):

- Learned per-model survival curve from the same step events.
- Plugs into `CacheProfile.bounds`.
- Decay and Wilson bounds.

Deferred:

- Longer TTL upgrade for Anthropic. No current peak model has a TTL; a global
  model-setting change is invasive and unmeasured. Reject unless measured.
- Cache keepalive remains rejected.

## Verified checks

1. `session.step.ended` delivery is ordered before the next primary request.
   The sequence guard still sends now if a step is late or missing.
2. A failed retry marks `record.failure` and emits `session.step.failed`, not
   `session.step.ended`; the step counter realigns.

Deferred checks, only if the TTL upgrade returns:

3. Anthropic cache write scope: cold writes the prefix, warm writes the new
   suffix.
4. Anthropic default TTL and the 1h write price.

## Architect findings

- High, superseded: exact `session.step.ended` usage replaces the aggregate
  snapshot and the window rule.
- High, verified and tested: plugin delivery order of the step event before the next request.
- Medium, fixed: `P` uses the previous prompt total; the gap anchors at the
  request start; the freshness guard uses sequence counts, not wall clocks.
- Medium, fixed: the prior table is warm probability, not median cache rate,
  fit on the first 70% by time.
- Phase 1 gates: event delivery order and the failed-retry path, both verified.
- Phase 3 deferred/rejected; no Phase 1 rework.
- Approved: decision `reason`/`gain`, `CacheProfile` seam, in-memory state,
  static prior, balanced default, Phase 1.5 notice, free/subscription
  distinction.

Sizing: `/home/jtally/.local/bin/claude-tokens` on the changed design and review
files is under the 70k input limit.
