import { describe, expect, test } from "bun:test"
import { nextOffPeak, type Rule } from "../src/peak.js"
import { decide } from "../src/policy.js"
import { readSession, readSettings, stateJson } from "../src/store.js"

const deepseek: Rule = {
  providerID: "opencode-go",
  modelID: "deepseek-v4.1-flash",
  multipliers: [
    {
      when: {
        utc_days: { in: ["mon", "tue", "wed", "thu", "fri"] },
        any: [
          { all: [{ utc_hours: { gte: "01:00" } }, { utc_hours: { lt: "04:00" } }] },
          { all: [{ utc_hours: { gte: "06:00" } }, { utc_hours: { lt: "10:00" } }] },
        ],
      },
      factor: 2,
    },
  ],
}

const at = (iso: string) => new Date(iso).getTime()
const base = {
  enabled: true,
  overrideUntil: undefined,
  rule: deepseek,
}

describe("nextOffPeak", () => {
  test("finds the end of the current window", () => {
    expect(nextOffPeak(deepseek, new Date("2026-11-27T02:00:00Z"))?.toISOString()).toBe(
      "2026-11-27T04:00:00.000Z",
    )
  })

  test("returns the current instant outside a peak window", () => {
    const now = new Date("2026-11-27T05:00:00Z")
    expect(nextOffPeak(deepseek, now)?.toISOString()).toBe(now.toISOString())
  })
})

const cost = [{ input: 1, output: 2, cache: { read: 0.1, write: 0 } }]
const profile = {
  source: "ttl" as const,
  bounds: (gapMs: number) => (gapMs < 3_600_000 ? { lo: 1, hi: 1 } : { lo: 0, hi: 0 }),
}

const cold = { fresh: true, cost, profile, state: undefined }
const warm = (now: number) => ({
  fresh: true,
  cost,
  profile,
  state: { lastPrimaryAt: now - 60_000, lastStepPrompt: 228_000 },
})

describe("decide", () => {
  test("allows when disabled, overridden, off peak, or without a rule", () => {
    expect(decide({ ...base, mode: "balanced", ...cold, enabled: false, now: at("2026-11-27T02:00:00Z") })).toMatchObject({
      action: "allow",
      reason: "disabled",
    })
    expect(
      decide({
        ...base,
        mode: "balanced",
        ...cold,
        overrideUntil: at("2026-11-27T03:00:00Z"),
        now: at("2026-11-27T02:00:00Z"),
      }),
    ).toMatchObject({ action: "allow", reason: "override" })
    expect(decide({ ...base, mode: "balanced", ...cold, now: at("2026-11-27T05:00:00Z") })).toMatchObject({
      action: "allow",
      reason: "off-peak",
    })
    expect(decide({ ...base, mode: "balanced", ...cold, rule: undefined, now: at("2026-11-27T02:00:00Z") })).toMatchObject({
      action: "allow",
      reason: "no-rule",
    })
  })

  test("parks a cold request at the next off-peak instant", () => {
    expect(decide({ ...base, mode: "balanced", ...cold, now: at("2026-11-27T02:00:00Z") })).toMatchObject({
      action: "hold",
      until: at("2026-11-27T04:00:00Z"),
      reason: "cache-safe",
    })
    expect(decide({ ...base, mode: "balanced", ...cold, now: at("2026-11-27T07:00:00Z") })).toMatchObject({
      action: "hold",
      until: at("2026-11-27T10:00:00Z"),
    })
  })

  test("sends a warm long-wait request now to keep the cache", () => {
    const now = at("2026-11-27T02:00:00Z")
    expect(decide({ ...base, mode: "balanced", ...warm(now), now })).toMatchObject({
      action: "allow",
      reason: "cache-risk",
    })
  })

  test("parks a warm request when the wait is shorter than the cache", () => {
    const short: Rule = {
      providerID: "p",
      modelID: "m",
      multipliers: [{ when: { utc_hours: { gte: "02:00", lt: "02:05" } }, factor: 2 }],
    }
    const now = at("2026-11-27T02:00:00Z")
    expect(decide({ ...base, mode: "balanced", rule: short, ...warm(now), now })).toMatchObject({
      action: "hold",
      until: at("2026-11-27T02:05:00Z"),
    })
  })

  test("always mode holds regardless of cache", () => {
    const now = at("2026-11-27T02:00:00Z")
    expect(decide({ ...base, mode: "always", ...warm(now), now })).toMatchObject({
      action: "hold",
      reason: "always",
    })
  })

  test("off mode and missing prices send now", () => {
    const now = at("2026-11-27T02:00:00Z")
    expect(decide({ ...base, mode: "off", ...cold, now })).toMatchObject({ action: "allow", reason: "mode-off" })
    expect(decide({ ...base, mode: "balanced", ...cold, cost: undefined, now })).toMatchObject({
      action: "allow",
      reason: "no-prices",
    })
    expect(decide({ ...base, mode: "balanced", ...cold, profile: undefined, now })).toMatchObject({
      action: "allow",
      reason: "no-prices",
    })
  })

  test("a free model sends now", () => {
    const now = at("2026-11-27T02:00:00Z")
    const free = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }]
    expect(decide({ ...base, mode: "balanced", ...cold, cost: free, now })).toMatchObject({
      action: "allow",
      reason: "free",
    })
  })

  test("a stale step sends now", () => {
    const now = at("2026-11-27T02:00:00Z")
    expect(decide({ ...base, mode: "balanced", ...warm(now), fresh: false, now })).toMatchObject({
      action: "allow",
      reason: "cache-unknown",
    })
  })

  test("does not park on a weekend", () => {
    expect(decide({ ...base, mode: "balanced", ...cold, now: at("2026-11-28T02:00:00Z") })).toMatchObject({
      action: "allow",
      reason: "off-peak",
    })
  })
})

describe("storage schemas", () => {
  test("defaults a corrupt or missing session state", () => {
    expect(readSession(undefined)).toEqual({})
    expect(readSession({ phase: "broken" })).toEqual({})
    expect(readSession({ model: "p/m", deferral: { providerID: "p", modelID: "m", createdAt: 1 } })).toEqual({
      model: "p/m",
      deferral: { providerID: "p", modelID: "m", createdAt: 1 },
    })
  })

  test("defaults settings to enabled", () => {
    expect(readSettings(undefined)).toEqual({ enabled: true })
    expect(readSettings({ enabled: false })).toEqual({ enabled: false })
  })

  test("serializes only present fields", () => {
    expect(stateJson({ model: undefined, deferral: undefined })).toEqual({})
  })
})
