import { describe, expect, test } from "bun:test"
import {
  activeFactors,
  defaultProfile,
  factorAt,
  gate,
  parseTtl,
  priceAt,
  priorBounds,
  ttlBounds,
  type CostEntry,
} from "../src/cache.js"
import type { Rule } from "../src/peak.js"

const cost: CostEntry[] = [
  { input: 1, output: 2, cache: { read: 0.1, write: 0 } },
  { tier: { type: "context", size: 100_000 }, input: 2, output: 4, cache: { read: 0.2, write: 0 } },
]

describe("survival", () => {
  test("uses the measured DeepSeek prior and Wilson bounds", () => {
    expect(priorBounds(30_000).hi).toBeGreaterThan(0.99)
    expect(priorBounds(45 * 60_000).lo).toBeLessThan(0.7)
    expect(priorBounds(24 * 3_600_000).lo).toBe(0)
    expect(priorBounds(24 * 3_600_000).hi).toBeLessThan(0.8)
  })

  test("honours an explicit TTL with a one-minute guard", () => {
    const bounds = ttlBounds(5 * 60_000)
    expect(bounds(3 * 60_000)).toEqual({ lo: 1, hi: 1 })
    expect(bounds(6 * 60_000)).toEqual({ lo: 0, hi: 0 })
  })

  test("parses the provider TTL forms", () => {
    expect(parseTtl("5m")).toBe(300_000)
    expect(parseTtl("1h")).toBe(3_600_000)
    expect(parseTtl("90s")).toBe(90_000)
    expect(parseTtl("bad")).toBeUndefined()
  })

  test("defaults unknown models to a five-minute step", () => {
    const profile = defaultProfile({ providerID: "other", modelID: "m" })
    expect(profile.bounds(60_000)).toEqual({ lo: 1, hi: 1 })
    expect(profile.bounds(10 * 60_000)).toEqual({ lo: 0, hi: 0 })
  })
})

describe("prices and factors", () => {
  test("selects the context tier for the prompt", () => {
    expect(priceAt(cost, 50_000)?.input).toBe(1)
    expect(priceAt(cost, 150_000)?.input).toBe(2)
  })

  test("reads a number factor and a path factor", () => {
    expect(factorAt(2, ["text", "input", "price"])).toBe(2)
    expect(factorAt({ text: { input: { price: 2 } } }, ["text", "input", "price"])).toBe(2)
    expect(factorAt({ text: { input: { price: 2 } } }, ["text", "output", "price"])).toBe(1)
  })

  test("takes the largest active factor per path", () => {
    const rule: Rule = {
      providerID: "p",
      modelID: "m",
      multipliers: [
        { when: { utc_hours: { gte: "02:00", lt: "04:00" } }, factor: 2 },
        { when: { utc_hours: { gte: "02:00", lt: "04:00" } }, factor: { text: { input: { price: 3 } } } },
      ],
    }
    expect(activeFactors(rule, new Date("2026-11-27T02:30:00Z").getTime())).toEqual({
      input: 3,
      output: 2,
      read: 2,
      write: 2,
    })
    expect(activeFactors(rule, new Date("2026-11-27T05:00:00Z").getTime())).toBeUndefined()
  })
})

describe("gate", () => {
  const peak = { input: 2, output: 2, read: 2, write: 2 }
  const off = { input: 1, output: 1, read: 1, write: 1 }

  test("parks a cold request when the peak premium is positive", () => {
    const result = gate({ cost, peak, prefix: 0, p0: 0, p1: 0, writePrice: 0 })
    expect(result.hold).toBe(true)
  })

  test("sends a warm long-wait request", () => {
    const result = gate({ cost, peak, prefix: 228_000, p0: 1, p1: 0, writePrice: 0 })
    expect(result.hold).toBe(false)
  })

  test("parks a warm short wait", () => {
    const result = gate({ cost, peak, prefix: 228_000, p0: 1, p1: 1, writePrice: 0 })
    expect(result.hold).toBe(true)
  })

  test("uses the tier price at the upper size", () => {
    const result = gate({ cost, peak, prefix: 120_000, p0: 1, p1: 1, writePrice: 0 })
    expect(result.hold).toBe(true)
    expect(off.read).toBe(1)
  })
})
