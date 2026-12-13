import { describe, expect, test } from "bun:test"
import Plugin from "../../src/tui"
import { cacheSkipMessage, pauseToast } from "../../src/copy.js"
import { pause, snapshot } from "../fixtures/pause.js"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function makeContext() {
  const toasts: Array<Record<string, unknown>> = []
  const toggles: Array<Record<string, unknown>> = []
  const handlers: Record<string, (event: { data: unknown }) => void> = {}
  let commands: Array<{ run: () => Promise<void> }> = []
  let unsubscribed = false
  let slotOff = false

  const rpc = {
    status: async () => ({ enabled: true, pauses: [] }),
    toggle: async (input: Record<string, unknown>) => {
      toggles.push(input)
      return { message: "Resumed this session.", enabled: true, pauses: [] }
    },
    events: {
      on: (name: string, handler: (event: { data: unknown }) => void) => {
        handlers[name] = handler
        return () => {
          unsubscribed = true
        }
      },
    },
  }

  const context = {
    client: { rpc: () => rpc },
    ui: {
      toast: { show: (toast: Record<string, unknown>) => toasts.push(toast) },
      slot: () => () => {
        slotOff = true
      },
      router: { current: () => ({ type: "session", sessionID: pause.sessionID }) },
    },
    theme: { text: { muted: "gray" } },
    keymap: {
      layer: (factory: () => { commands: Array<{ run: () => Promise<void> }> }) => {
        commands = factory().commands
      },
    },
  }

  return {
    context,
    toasts,
    toggles,
    commands: () => commands,
    emit: (name: string, data: unknown) => handlers[name]?.({ data }),
    unsubscribed: () => unsubscribed,
    slotOff: () => slotOff,
  }
}

describe("Peak Pause TUI", () => {
  test("shows one toast for a new pause and none for the same pause again", async () => {
    const fake = makeContext()
    const off = Plugin.setup(fake.context as never)
    await flush()

    expect(fake.toasts).toHaveLength(0)
    fake.emit("changed", snapshot)
    expect(fake.toasts).toHaveLength(1)
    expect(fake.toasts[0]).toEqual({
      title: "Peak Pause",
      message: pauseToast(pause),
      variant: "info",
      duration: 15_000,
      sessionID: pause.sessionID,
    })

    fake.emit("changed", snapshot)
    expect(fake.toasts).toHaveLength(1)

    fake.emit("changed", { enabled: true, pauses: [] })
    fake.emit("changed", snapshot)
    expect(fake.toasts).toHaveLength(2)

    if (typeof off === "function") off()
  })

  test("the palette command resumes the current session and reports success", async () => {
    const fake = makeContext()
    const off = Plugin.setup(fake.context as never)
    await flush()

    await fake.commands()[0]!.run()

    expect(fake.toggles).toEqual([{ sessionID: pause.sessionID }])
    expect(fake.toasts.at(-1)).toEqual({
      title: "Peak Pause",
      message: "Resumed this session.",
      variant: "success",
      duration: 8_000,
    })

    if (typeof off === "function") off()
  })

  test("shows a one-time cache-skip notice", async () => {
    const fake = makeContext()
    const off = Plugin.setup(fake.context as never)
    await flush()

    fake.emit("notice", { sessionID: pause.sessionID, reason: "cache-risk" })

    expect(fake.toasts.at(-1)).toEqual({
      title: "Peak Pause",
      message: cacheSkipMessage,
      variant: "info",
      duration: 6_000,
      sessionID: pause.sessionID,
    })

    if (typeof off === "function") off()
  })

  test("unloading removes the event and slot registrations", async () => {
    const fake = makeContext()
    const off = Plugin.setup(fake.context as never)
    await flush()

    if (typeof off === "function") off()

    expect(fake.unsubscribed()).toBe(true)
    expect(fake.slotOff()).toBe(true)
  })
})
