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

## Cache lifetime

Peak Pause does not use a cache lifetime. models.dev has no reliable lifetime for
the peak-priced models: DeepSeek documents an automatic cache with no fixed TTL,
and a cross-provider join only finds an unrelated reseller's explicit cache.
The plugin therefore parks at the next request without a cache-aware drain.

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
   treated as peak. The plugin targets surcharge windows only.
5. There is no cache check and no drain. A request already in flight finishes;
   the next request parks during the surcharge.
