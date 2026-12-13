# models.dev peak-pricing data

Last checked: December 2026. The counts and provider lists here are
approximate on purpose. Treat them as an order of magnitude, not exact data.

## Summary

models.dev publishes time-of-day pricing in its experimental v2 catalog, and
OpenCode reads that catalog. OpenCode drops the time multipliers from
`Model.Info.cost`, so a peak-aware plugin must read the catalog itself.

| Surface | Peak data |
| --- | --- |
| `https://models.dev/api.json` (v1) | No. Cost has `input`, `output`, `cache_read`, `cache_write`, context `tiers`, `context_over_200k`, `input_audio`, `output_audio`, and `reasoning`. All `tiers` have `type = "context"`. |
| `https://models.dev/experimental/v2.0/api.json` | Yes. `cost.multipliers[]` with `when.utc_hours`, `when.utc_days`, `when.holiday`, `when.date`, and `factor`. |
| Source repo `sst/models.dev`, `providers/**/models/**.toml` | Yes. Dozens of model files contain `utc_hours`. |
| OpenCode `Model.Info.cost` | No. It keeps only `input`, `output`, `cache`, and an optional context `tier`. A multiplier survives only when it selects a service tier for a mode; time conditions are dropped. |

The v1 endpoint has no time dimension. No priced entry in v1 has a peak,
off-peak, or business-hour field. The only `peak` matches are unrelated text,
such as `active-speaker-detection`.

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
  `batch`, and other request dimensions, combined with `all`, `any`, and `not`.
  The list is not exhaustive.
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

- About 90 model entries across 25 to 30 providers have time-conditioned
  multipliers.
- Frequent providers: `orcarouter`, `tencent-tokenhub`, `commandcode`,
  `huawei-maas`, `deepseek`, `alibaba`, and `ollama-cloud`.
- `opencode-go` lists its DeepSeek models with 2x weekday windows.
- The largest group is one pattern: DeepSeek weekday peak surcharge. `not` plus
  `holiday = "CN"` also appears, which this project cannot evaluate.

## Cache data

models.dev v2 exposes cache read and cache write prices. Some entries also list
cache write prices by TTL, such as `5m` and `1h`. That is a menu of prices, not
a guaranteed lifetime: DeepSeek lists an automatic cache with no TTL, and
OpenCode keeps only the first cache write price.

Peak Pause chooses an estimate in this order:

1. If the model sets `settings.cache.ttl`, the gate uses that TTL.
2. Otherwise it uses a measured DeepSeek warm-probability prior.
3. It learns a per-model curve from this machine's completed steps.
4. With no TTL and no DeepSeek prior, it uses a conservative five-minute step:
   warm below five minutes, cold after. That is a fallback, not a provider fact.
There is no cache-aware drain. The gate compares the peak cost with the paused
cost, including the chance that the cache dies. A warm request with a long wait
is sent now. A cold request or a short wait can still pause. See
[`docs/design-cache-aware-pause.md`](design-cache-aware-pause.md).

## What this means for the plugin

1. The plugin must fetch the experimental v2 catalog itself. OpenCode reads the
   same catalog but drops time multipliers from `Model.Info.cost`
   (`packages/core/src/models-dev.ts`).
2. Provider and model IDs match OpenCode's `providerID` and `Model.Info.modelID`
   in the common case, so an exact join is enough. Peak Pause does not join on
   `canonical_id`; that field is recorded in the catalog but unused.
3. `holiday` has no calendar in this project. The evaluator treats an unsupported
   condition as not peak, so the plugin never pauses on a holiday rule it cannot
   compute. The cost of that choice is a possible miss on a CN holiday.
4. Discount-only entries (factor below 1, base price is the peak price) are not
   treated as peak. The plugin targets surcharge windows only.
5. The pause is cache-aware. It compares the exact previous step usage, the list
   prices, and the cache survival estimate. A request already in flight
   finishes; the next request pauses only when that trade is cheaper.
