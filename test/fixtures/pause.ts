import { pauseFooter, pauseToast } from "../../src/copy.js"
import type { PauseView, Snapshot } from "../../src/rpc.js"

export const now = Date.UTC(2026, 10, 30, 1, 5, 0)
export const until = Date.UTC(2026, 10, 30, 4, 0, 0)

export const pause: PauseView = {
  sessionID: "ses_fixture",
  model: "opencode-go/deepseek-v4.1-flash",
  until,
}

export const snapshot: Snapshot = {
  enabled: true,
  pauses: [pause],
}

export const originalTitle = "Fix the parser"

export const expectedTitle = "⏸ 3h · Fix the parser"
export const expectedToast = pauseToast(pause, "UTC")
export const expectedFooter = pauseFooter(pause, "UTC")
