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

describe("decide", () => {
  test("allows when disabled, overridden, off peak, or without a rule", () => {
    expect(decide({ ...base, enabled: false, now: at("2026-11-27T02:00:00Z") })).toEqual({ action: "allow" })
    expect(
      decide({
        ...base,
        overrideUntil: at("2026-11-27T03:00:00Z"),
        now: at("2026-11-27T02:00:00Z"),
      }),
    ).toEqual({ action: "allow" })
    expect(decide({ ...base, now: at("2026-11-27T05:00:00Z") })).toEqual({ action: "allow" })
    expect(decide({ ...base, rule: undefined, now: at("2026-11-27T02:00:00Z") })).toEqual({ action: "allow" })
  })

  test("parks at the next request during a surcharge", () => {
    expect(decide({ ...base, now: at("2026-11-27T02:00:00Z") })).toEqual({
      action: "hold",
      until: at("2026-11-27T04:00:00Z"),
    })
  })

  test("parks the evening window until 10:00", () => {
    expect(decide({ ...base, now: at("2026-11-27T07:00:00Z") })).toEqual({
      action: "hold",
      until: at("2026-11-27T10:00:00Z"),
    })
  })

  test("does not park on a weekend", () => {
    expect(decide({ ...base, now: at("2026-11-28T02:00:00Z") })).toEqual({ action: "allow" })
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
