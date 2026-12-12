import { describe, expect, test } from "bun:test"
import { parseSnapshot } from "../src/rpc.js"
import { pauseTitle } from "../src/title.js"
import {
  expectedFooter,
  expectedTitle,
  expectedToast,
  now,
  originalTitle,
  snapshot,
  until,
} from "./fixtures/pause.js"

describe("pause surface contract", () => {
  test("server title, RPC snapshot, toast, and footer agree", () => {
    expect(pauseTitle(originalTitle, until - now)).toBe(expectedTitle)
    expect(parseSnapshot(snapshot)).toEqual(snapshot)
    expect(expectedToast).toContain("Paused until")
    expect(expectedFooter).toBe("Peak Pause until 04:00 AM UTC · /peak")
  })
})
