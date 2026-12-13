import { describe, expect, test } from "bun:test"
import { curveProfile, decay, emptyCurve, learnedBounds, observe } from "../src/curve.js"

const now = Date.UTC(2026, 11, 13)
const minute = 60_000

describe("curve", () => {
  test("learns a bin after enough samples", () => {
    let curve = emptyCurve(now)
    for (let index = 0; index < 60; index++) curve = observe(curve, 40 * minute, true, now)
    const bounds = learnedBounds(curve, 40 * minute)
    expect(bounds?.lo).toBeGreaterThan(0.9)
    expect(curveProfile(curve, now).source).toBe("learned")
  })

  test("falls back to the prior below the sample floor", () => {
    let curve = emptyCurve(now)
    for (let index = 0; index < 10; index++) curve = observe(curve, 40 * minute, true, now)
    expect(learnedBounds(curve, 40 * minute)).toBeUndefined()
  })

  test("halves counts every 14 days", () => {
    let curve = emptyCurve(now)
    for (let index = 0; index < 100; index++) curve = observe(curve, 40 * minute, true, now)
    const later = decay(curve, now + 14 * 24 * 3_600_000)
    expect(later.bins[4]!.samples).toBeCloseTo(50, 5)
  })
})
