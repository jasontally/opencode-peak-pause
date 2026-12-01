import { describe, expect, test } from "bun:test"
import { formatRemaining, pauseTitle, stripPauseTitle } from "../src/title.js"

describe("formatRemaining", () => {
  test("uses up to two digits of the largest unit", () => {
    expect(formatRemaining(4 * 3_600_000)).toBe("4h")
    expect(formatRemaining(3 * 3_600_000 + 59 * 60_000)).toBe("4h")
    expect(formatRemaining(59 * 60_000 + 30_000)).toBe("59m")
    expect(formatRemaining(59_000)).toBe("59s")
    expect(formatRemaining(0)).toBe("0s")
    expect(formatRemaining(100 * 3_600_000)).toBe("99h")
    expect(formatRemaining(3_599_999)).toBe("59m")
    expect(formatRemaining(3_600_000)).toBe("1h")
    expect(formatRemaining(60_000)).toBe("1m")
    expect(formatRemaining(59_999)).toBe("59s")
    expect(formatRemaining(-1)).toBe("0s")
    expect(formatRemaining(Number.NaN)).toBe("0s")
  })
})

describe("pause title", () => {
  test("prefixes the original title", () => {
    expect(pauseTitle("Fix the parser", 4 * 3_600_000)).toBe("⏸ Peak paused 4h · Fix the parser")
    expect(pauseTitle("", 4 * 3_600_000)).toBe("⏸ Peak paused 4h")
  })

  test("replaces an existing marker instead of stacking it", () => {
    const once = pauseTitle("Fix the parser", 4 * 3_600_000)
    expect(pauseTitle(once, 90_000)).toBe("⏸ Peak paused 2m · Fix the parser")
  })

  test("strips the marker", () => {
    expect(stripPauseTitle("⏸ Peak paused 4h · Fix the parser")).toBe("Fix the parser")
    expect(stripPauseTitle("⏸ Peak paused 4h")).toBe("")
    expect(stripPauseTitle("Fix the parser")).toBe("Fix the parser")
  })
})
