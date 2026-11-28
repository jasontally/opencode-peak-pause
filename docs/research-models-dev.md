# models.dev peak-pricing data

Checked on 2026-11-27.

## Summary

models.dev does publish time-of-day pricing, but not in the catalog that OpenCode reads.

| Surface | Peak data |
| --- | --- |
| `https://models.dev/api.json` (v1) | No. Cost has `input`, `output`, `cache_read`, `cache_write`, `tiers`, `context_over_200k`, `input_audio`, `reasoning`. All `tiers` have `type = "context"`. |
| `https://models.dev/experimental/v2.0/api.json` | Yes. `cost.multipliers[]` with `when.utc_hours`, `when.utc_days`, `when.holiday`, `when.date`, and `factor`. |
| Source repo `sst/models.dev`, `providers/**/models/**.toml` | Yes. 81 model files contain `utc_hours`. |
| OpenCode `Model.Info.cost` | No. It keeps only `input`, `output`, `cache`, and an optional context `tier`. |

The v1 endpoint has no time dimension. A scan of all 9,616 priced model entries found
zero peak, off-peak, or business-hour fields. The only `peak` matches were unrelated
text, such as `active-speaker-detection`.

## Shape

```json
{
  "cost": {
    "text": { "input": { "price": 0.075, "cache": { "read": 0.0015 } }, "output": { "price": 0.3 } },
    "multipliers": [
      {
        "when": {
          "utc_days": { "in": ["mon", "tue", "wed", "thu", "fri"] },
          "any": [
            { "all": [{ "utc_hours": { "gte": "01:00" } }, { "utc_hours": { "lt": "04:00" } }] },
            { "all": [{ "utc_hours": { "gte": "06:00" } }, { "utc_hours": { "lt": "10:00" } }] }
          ]
        },
        "factor": 2
      }
    ]
  }
}
```

Schedule rules:

- `when` supports `utc_hours`, `utc_days`, `holiday`, `date`, `region`, `service_tier`,
  and other request dimensions, combined with `all`, `any`, and `not`.
- Times are `"HH:MM"` UTC. Comparisons use string order (see `packages/core/src/schema-v2.ts`
  in `sst/models.dev`).
- `factor` is a number, or a nested object keyed by price path, for example
  `{ "text": { "input": { "price": 0.5 } } }`.
- A factor above 1 is a surcharge. A factor below 1 is a discount.
- The repo comment in `providers/zenmux/models/deepseek/deepseek-v4.1-flash.toml`
  says ZenMux publishes two price levels with no schedule, and the author mapped the
  2x level to DeepSeek's documented peak hours. Some entries are therefore inferred,
  not provider-published.

## Coverage

From `experimental/v2.0/api.json`:

- 74 model entries, 23 providers, have time-conditioned multipliers.
- Top providers: `orcarouter` (7), `huawei-maas` (5), `commandcode` (5),
  `tencent-tokenhub` (5), `ollama-cloud` (4), `deepseek` (4), `alibaba` (4).
- `opencode-go` has two: `deepseek-v4.1-flash` and `deepseek-v4-pro`, both 2x on
  weekdays 01:00-04:00 and 06:00-10:00 UTC.
- The largest group is one pattern: DeepSeek weekday peak surcharge. `not` plus
  `holiday = "CN"` also appears, which this project cannot evaluate.

## Cache lifetimes

`cost.text.input.cache.write` is a price, or a map keyed by cache lifetime.
555 models list lifetime keys:

| Keys | Models | Example |
| --- | --- | --- |
| `5m`, `1h` | 469 | `anthropic/claude-sonnet-5` |
| `30m` | 51 | `amazon-bedrock/us.openai.gpt-6-sol` |
| `12h`, `30m` | 32 | `openai/gpt-daybreak-blue-latest` |
| `5m` | 3 | `concentrate/kimi-k3-1-pro` |

These are alternatives, not the lifetime a request used. OpenCode sends one TTL
from `settings.cache.ttl`; Peak Pause treats the shortest listed key as the safe
assumption when no setting names one.

The coverage and the peak windows do not overlap much: every one of the 74
time-priced entries that lists a cache price lists only `cache.read` and no
write lifetimes. DeepSeek and `opencode-go` are in that group; their
`capabilities.cache.implicit` is true but carries no lifetime. Peak Pause falls
back to 5 minutes for them, or to an explicit `settings.cache.ttl` in OpenCode
configuration when present.

## Cross-version cache-lifetime check

I checked whether the older catalog or a canonical-model join could supply the
missing lifetime.

- The v1 `api.json` has `cache_write` as a **price** and no lifetime keys. It
  adds nothing.
- In v2, none of the 56 time-priced models has a direct `cache.write` lifetime.
- Joining on `canonical_id` finds a lifetime for 45 of the 56 time-priced models
  and 403 of the 964 peak-or-tier models.
- Every one of those 45 time-priced matches comes from a single third-party
  reseller, `doubleword` (`5m`, `1h`). **Zero** come from the model's own
  canonical provider. The reseller price is for its explicit cache, not the
  provider's default cache.
- The source TOML for DeepSeek says: `Context caching (automatic disk cache, no
  write price, no TTL)`. DeepSeek's public guide says cache is cleared
  "usually within a few hours to a few days" when no longer used. There is no
  fixed value.
- Anthropic-style explicit caches do have reliable `5m`/`1h` keys, and those
  joins are safe. They are not the peak-priced set.

Conclusion: do not use a reseller's explicit TTL for an implicit provider
cache. Keep the 5-minute fallback; it is conservative, and an explicit
`settings.cache.ttl` still overrides it. Measuring the implicit lifetime would
require repeated cache-hit probes over hours or days, not a catalog join. The price side of the same map is dropped
by `packages/core/src/models-dev.ts:351` (`opencode has one cache write price:
the first TTL listed`).

Reproduce the counts:

```sh
curl -sSL https://models.dev/experimental/v2.0/api.json -o /tmp/models.json
python3 - <<'PY'
import json
d = json.load(open("/tmp/models.json"))
n = 0
for p in d.values():
    for m in p.get("models", {}).values():
        w = (((m.get("cost") or {}).get("text") or {}).get("input") or {}).get("cache", {}).get("write")
        if isinstance(w, dict): n += 1
print(n)
PY
```

## What this means for the plugin

1. The plugin must fetch the experimental v2 catalog itself. OpenCode keeps
   `multipliers` only when they select a service tier
   (`packages/core/src/models-dev.ts:364`).
2. Provider and model IDs match OpenCode's `providerID` and `Model.Info.modelID`
   in the common case, so an exact join is enough. Peak Pause does not join on
   `canonical_id`; that field is recorded in the catalog but unused.
3. `holiday` has no calendar in this project. The evaluator treats an unsupported
   condition as not peak, so the plugin never pauses on a holiday rule it cannot
   compute. The cost of that choice is a possible miss on a CN holiday.
4. Discount-only entries (factor below 1, base price is the peak price) are not
   treated as peak. Blocking those outside the discount window would disable the
   model for most of the day. The plugin targets surcharge windows only.
