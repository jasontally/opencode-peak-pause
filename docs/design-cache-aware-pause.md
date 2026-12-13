# Cache-aware pause design

Status: proposed for 0.3.0. Architect review: **approve with findings**; the one
high finding is folded into phase 1 below. The review is recorded in
`docs/reviews/arch-review-10.md`.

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
| Requested cache TTL | `Model.Info.settings.cache.ttl` | Survival when set | Reliable when present |
| `Session.Info.tokens` | OpenCode | Last prompt, cache rate, gaps | Reliable totals; per-request diff has rules |
| `model.request`, `session.idle`, `session.compaction.*` | OpenCode | Request boundaries and resets | Reliable |
| `http.request` / `http.response` | OpenCode | Cache markers and headers | Not verified; phase 2 |
| Observed cache rate after gaps | Learned | Survival curve | Learned; static prior ships first |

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

- `N_lo` = last accepted primary prompt total.
- `N_hi` = `2·N_lo + 4096`.
- `P` = last accepted primary cache read plus cache write (the cacheable prefix).
  `D = N − P`.
- `p0` = survival at `now − lastPrimaryAt`, upper bound.
- `p1` = survival at `resumeAt − lastPrimaryAt`, lower bound.
- Output is excluded (`O = 0`). It only adds `(fo − 1)·O·po` to the gain, so the
  gate is a lower bound on the saving.

Path factors matter. If a factor scales only input, the cache-read saving is
different from a uniform 2x. Evaluate the raw factor object per path.

## Survival

### Explicit TTL

When `Model.Info.settings.cache.ttl` is set:

```
s(g) = 1  when g < TTL − 60s
s(g) = 0  otherwise
```

Anthropic offers 5m and 1h. models.dev prices both:

- Haiku 5.5: write 5m $0.125/M, 1h $0.20/M; read $0.01/M.
- Sonnet 5.5: write 5m $2.50/M, 1h $4.00/M; read $0.10/M.

The 1h option can survive a peak window but costs more to write. Treat a TTL
upgrade as phase 3.

### Unknown TTL

DeepSeek has no TTL and no cache write price. Use the measured prior from 9,746
consecutive DeepSeek requests:

| Gap | Warm survival | Samples |
| --- | ---: | ---: |
| 0–1 min | 0.997 | 8,707 |
| 1–5 min | 0.986 | 500 |
| 5–15 min | 0.984 | 187 |
| 15–30 min | 0.968 | 93 |
| 30–60 min | 0.61 | 90 |
| 60–120 min | 0.35 | 55 |
| 120–360 min | 0.25 | 69 |
| 6–24 h | 0.26 | 35 |
| ≥24 h | 0.0 | 10 |

Use the Wilson 95% bound: upper for `p0`, lower for `p1`. Bins under 50 samples
borrow the next larger bin. Unknown model with no curve: step at 5 minutes
(warm below 4 minutes, cold otherwise).

The 24,971 all-model pairs are only for a generic prior. They are not the
DeepSeek pass criteria.

## Per-request snapshot

`Session.Info.tokens` is cumulative across all requests, including title,
compaction, and generate. A diff at a primary request can include those tokens.
Use a window rule:

1. At every `model.request`, take a snapshot and count the requests in the
   current window. The delta observed at request k+1 belongs to the window that
   request k opened.
2. Accept the delta as primary cache state only when the window has **exactly
   one** request and its kind is `primary`. Also require every token field to be
   non-decreasing and `input + cache.read + cache.write > 0`.
3. Close the window at `session.idle` too, and take a snapshot there, so a
   late-completing request cannot land in the next primary's delta.
4. On rejection, keep `lastPrimaryAt` from the hook clock but discard the token
   state. Use the last accepted primary state. If there is none but the session
   has tokens, assume warm (`p0 = 1`) to avoid a loss; if the session has no
   tokens, treat it as cold.
5. Advance the snapshot every time, even when rejected.

Store in `SessionState`:

```
lastPrimaryAt
lastPrimaryPrompt
lastPrimaryCacheable
lastPrimaryCacheRate
lastPrimaryModel
snapshot { input, output, reasoning, cacheRead, cacheWrite }
window { count, kind }
```

`lastPrimaryAt` is set on every primary start. The cache state is from the last
accepted primary.

### New session and restart

- New session, no tokens: cache cold. A pause has no cache penalty.
- Session has tokens but no accepted snapshot (plugin restart): assume warm
  (`p0 = 1`) and take `p1` from the survival curve at
  `resumeAt − lastPrimaryAt`. Do not pause a long wait on an assumption of cold.
- Compaction: next primary is cold.
- Model switch: state keyed by `provider/model`; a new model has no history.
- Prefix change: not visible. `lastPrimaryCacheRate < 0.10` marks cold.
- Concurrent requests: more than one request in a window; discard.
- Override: `/peak` sends now and clears the deferral.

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
- Non-monotone or zero diff: discarded.
- Title between primaries: the second primary's window has two requests; discard.
- Title overlapping a primary: both windows discarded.
- Per-path factor: input-only 2x differs from uniform 2x.
- Cold formula with `pw > 0`: prefix write plus suffix input.

Historical replay over 9,746 DeepSeek samples, split 70/30 by time:

1. `balanced` total cost ≤ `never`.
2. `balanced` total cost ≤ `always`.
3. No single pause with realized loss above $0.005.
4. Pause count ≥ 50% of realized-savings pauses.

## Phases

Phase 1 (0.3.0):

- `src/cache.ts`: survival, prior, expected cost, gain.
- `src/policy.ts`: mode, snapshot state, price and factor inputs.
- `src/store.ts`: snapshot fields and mode.
- `src/index.ts`: windowed snapshot, gate, resets.
- Tests.

Phase 1.5:

- `src/rpc.ts` / TUI / GUI: one skip notice per session per peak window.
- No transcript message; no mobile UI change.

Phase 2:

- Learned per-model survival curve from accepted windows.
- Decay and Wilson bounds.
- Replay harness.

Phase 3:

- Longer TTL upgrade for Anthropic when the write cost is below the cold
  penalty.
- Keepalive remains rejected: each ping costs a peak read and long pauses need
  several.

## Open checks

Phase 1 must not merge until checks 1 and 2 are verified.

1. **Phase 1 gate:** when does `Session.Info.tokens` update after a response?
   The window rule depends on the total being current at the next
   `model.request`.
2. **Phase 1 gate:** does `model.request` fire on internal retries? If yes,
   discard those windows.
3. Anthropic cache write scope: cold writes the prefix, warm writes the new
   suffix. Verify against the provider docs.
4. Anthropic default TTL when unset.
5. The 1h write price in OpenCode (`Model.Info.cost` keeps the first TTL).

## Architect findings

- High, folded: concurrent requests contaminate the token delta. The window
  count plus `session.idle` close is the fix. Tests added.
- Medium, fixed in this document: `P` includes cache write, the idle snapshot is
  explicit, and restart states `p1` from the survival curve.
- Phase 1 merge gates: token update timing and retry behavior.
- Approved: cost gate, path factors, static prior, balanced default,
  per-request snapshots, free/subscription distinction, one-time notice.

Sizing: `/home/jtally/.local/bin/claude-tokens` on the changed design and review
files is under the 70k input limit.
