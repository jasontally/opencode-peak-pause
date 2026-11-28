import { describe, expect, test } from "bun:test"
import { nextOffPeak, read, type Rule } from "../src/peak.js"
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
  phase: undefined,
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
  test("allows when disabled, overridden, or off peak", () => {
    expect(decide({ ...base, enabled: false, cache: undefined, now: at("2026-11-27T02:00:00Z") })).toEqual({
      action: "allow",
      reset: true,
    })
    expect(
      decide({
        ...base,
        overrideUntil: at("2026-11-27T03:00:00Z"),
        cache: undefined,
        now: at("2026-11-27T02:00:00Z"),
      }),
    ).toEqual({ action: "allow", reset: true })
    expect(decide({ ...base, cache: undefined, now: at("2026-11-27T05:00:00Z") })).toEqual({
      action: "allow",
      reset: true,
    })
    expect(decide({ ...base, rule: undefined, cache: undefined, now: at("2026-11-27T02:00:00Z") })).toEqual({
      action: "allow",
      reset: true,
    })
  })

  test("holds a fresh prompt with no cache", () => {
    const result = decide({ ...base, cache: undefined, now: at("2026-11-27T02:00:00Z") })
    expect(result).toMatchObject({ action: "hold", cacheSurvives: false })
  })

  test("holds when the cache outlives the wait", () => {
    const result = decide({
      ...base,
      cache: { lastUseAt: at("2026-11-27T03:56:00Z") },
      now: at("2026-11-27T03:58:00Z"),
    })
    expect(result).toMatchObject({ action: "hold", cacheSurvives: true })
  })

  test("drains the turn when the cache dies before off-peak", () => {
    const result = decide({
      ...base,
      cache: { lastUseAt: at("2026-11-27T01:28:00Z") },
      now: at("2026-11-27T01:30:00Z"),
    })
    expect(result).toEqual({ action: "drain" })
  })

  test("holds when the cache is already gone", () => {
    const result = decide({
      ...base,
      cache: { lastUseAt: at("2026-11-27T02:50:00Z") },
      now: at("2026-11-27T03:00:00Z"),
    })
    expect(result).toMatchObject({ action: "hold", cacheSurvives: false })
  })

  test("applies the five-minute window at its edges", () => {
    const now = at("2026-11-27T03:58:00Z")
    expect(decide({ ...base, cache: { lastUseAt: now - 299_000 }, now })).toEqual({ action: "drain" })
    expect(decide({ ...base, cache: { lastUseAt: now - 300_000 }, now })).toMatchObject({
      action: "hold",
      cacheSurvives: false,
    })
    expect(decide({ ...base, cache: { lastUseAt: now - 301_000 }, now })).toMatchObject({
      action: "hold",
      cacheSurvives: false,
    })
  })

  test("the remaining cache may equal the wait", () => {
    const now = at("2026-11-27T03:58:00Z")
    const result = decide({ ...base, cache: { lastUseAt: now - 180_000 }, now })
    expect(result).toMatchObject({ action: "hold", cacheSurvives: true })
  })

  test("phase armed holds with a dead cache", () => {
    const result = decide({
      ...base,
      phase: "armed",
      cache: { lastUseAt: at("2026-11-27T02:00:00Z") },
      now: at("2026-11-27T03:00:00Z"),
    })
    expect(result).toMatchObject({ action: "hold", cacheSurvives: false })
  })

  test("phase drain lets the turn finish; phase armed holds the next prompt", () => {
    expect(
      decide({ ...base, phase: "drain", cache: undefined, now: at("2026-11-27T02:00:00Z") }),
    ).toEqual({ action: "allow", reset: false })
    expect(
      decide({ ...base, phase: "armed", cache: undefined, now: at("2026-11-27T02:00:00Z") }),
    ).toMatchObject({ action: "hold" })
  })

  test("does not pause a model with no surcharge now", () => {
    expect(read(deepseek, new Date("2026-11-28T02:00:00Z")).peak).toBe(false)
  })
})

describe("storage schemas", () => {
  test("defaults a corrupt or missing session state", () => {
    expect(readSession(undefined)).toEqual({})
    expect(readSession({ phase: "broken" })).toEqual({})
    expect(readSession({ phase: "armed", model: "p/m" })).toEqual({
      phase: "armed",
      model: "p/m",
    })
  })

  test("defaults settings to enabled", () => {
    expect(readSettings(undefined)).toEqual({ enabled: true })
    expect(readSettings({ enabled: false })).toEqual({ enabled: false })
  })

  test("serializes only present fields", () => {
    expect(stateJson({ phase: undefined, model: undefined })).toEqual({})
  })
})
