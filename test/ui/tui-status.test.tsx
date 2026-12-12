/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { expectedFooter } from "../fixtures/pause.js"

test("the pause footer fits a narrow terminal width", async () => {
  const app = await testRender(() => <text>{expectedFooter}</text>, { width: 42, height: 2 })
  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("Peak Pause until")
    expect(frame).toContain("/peak")
  } finally {
    app.renderer.destroy()
  }
})
