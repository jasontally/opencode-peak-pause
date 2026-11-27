import { describe, expect, test } from "bun:test"
import type { Schema } from "effect"
import { factorOf, matches, read, utcDay, utcHour, type Rule } from "../src/peak.js"

// Real schedule published for deepseek/deepseek-v4.1-flash (models.dev v2).
const deepseek: Rule = {
  providerID: "deepseek",
  modelID: "deepseek-flash",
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

const at = (iso: string) => new Date(iso)

describe("clock helpers", () => {
  test("format UTC hour and day", () => {
    expect(utcHour(at("2026-11-27T01:05:00Z"))).toBe("01:05")
    expect(utcDay(at("2026-11-27T23:59:00Z"))).toBe("fri")
    expect(utcDay(at("2026-11-28T00:00:00Z"))).toBe("sat")
  })
})

describe("matches", () => {
  test("window edges are half-open", () => {
    const morning = deepseek.multipliers[0]!.when
    expect(matches(morning, at("2026-11-27T00:59:00Z"))).toBe(false)
    expect(matches(morning, at("2026-11-27T01:00:00Z"))).toBe(true)
    expect(matches(morning, at("2026-11-27T03:59:00Z"))).toBe(true)
    expect(matches(morning, at("2026-11-27T04:00:00Z"))).toBe(false)
    expect(matches(morning, at("2026-11-27T06:00:00Z"))).toBe(true)
    expect(matches(morning, at("2026-11-27T09:59:00Z"))).toBe(true)
    expect(matches(morning, at("2026-11-27T10:00:00Z"))).toBe(false)
  })

  test("weekends are off peak", () => {
    const morning = deepseek.multipliers[0]!.when
    expect(matches(morning, at("2026-11-28T02:00:00Z"))).toBe(false)
    expect(matches(morning, at("2026-11-29T07:00:00Z"))).toBe(false)
  })

  test("unsupported conditions never hold", () => {
    expect(matches({ holiday: { equals: "CN" } }, at("2026-11-27T02:00:00Z"))).toBe(false)
    expect(matches({ date: { gte: "2026-12-01" } }, at("2026-11-27T02:00:00Z"))).toBe(false)
  })

  test("not and nested any", () => {
    const off: Schema.Json = { not: { all: [{ utc_hours: { gte: "01:00" } }, { utc_hours: { lt: "10:00" } }] } }
    expect(matches(off, at("2026-11-27T02:00:00Z"))).toBe(false)
    expect(matches(off, at("2026-11-27T11:00:00Z"))).toBe(true)
  })

  test("an empty window states nothing", () => {
    expect(matches({ utc_hours: {} }, at("2026-11-27T02:00:00Z"))).toBe(false)
  })
})

describe("factorOf", () => {
  test("scalar and nested price factors", () => {
    expect(factorOf(2)).toBe(2)
    expect(factorOf({ text: { input: { price: 0.5 }, output: 0.75 } })).toBe(0.75)
    expect(factorOf({ text: {} })).toBe(1)
  })
})

describe("read", () => {
  test("reports the surcharge factor during peak", () => {
    expect(read(deepseek, at("2026-11-27T02:00:00Z"))).toEqual({ peak: true, factor: 2 })
    expect(read(deepseek, at("2026-11-27T04:30:00Z"))).toEqual({ peak: false, factor: 1 })
  })

  test("keeps the largest applicable factor", () => {
    const rule: Rule = {
      providerID: "p",
      modelID: "m",
      multipliers: [
        { when: { utc_hours: { gte: "00:00" } }, factor: 2 },
        { when: { utc_hours: { gte: "06:00" } }, factor: 3 },
      ],
    }
    expect(read(rule, at("2026-11-27T07:00:00Z")).factor).toBe(3)
  })
})
