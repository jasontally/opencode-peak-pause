import { describe, expect, test } from "bun:test"
import { pause, snapshot } from "../fixtures/pause.js"
import { loadGui, loadLocale } from "./load.js"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const en = loadLocale("en.json")
const RPC_ID = "jasontally.model.peak-pause"

interface Toast {
  title: string
  description?: string
  variant?: string
  duration?: number
  actions?: Array<{ label: string; run: () => void }>
}

type EventHandler = (event: { type: string; data: unknown }) => void

function makeContext() {
  const toasts: Toast[] = []
  const commands: Array<Record<string, any>> = []
  const rpcCalls: Array<{ rpcId: string; method: string; input: unknown; options?: unknown }> = []
  const handlers: EventHandler[] = []
  const prefixes: string[] = []
  let pill: Record<string, any> | undefined
  let refreshes = 0
  let routed: { id: string } | undefined = { id: pause.sessionID }
  let toggleResult: unknown = { message: "Resumed this session.", enabled: true, pauses: [] }
  let toggleError: Error | undefined
  let statusGate: Promise<void> | undefined
  let openStatus: (() => void) | undefined

  const services: Record<string, unknown> = {
    Server: {
      RpcAsync: async (rpcId: string, method: string, input: unknown, options?: unknown) => {
        rpcCalls.push({ rpcId, method, input, ...(options === undefined ? {} : { options }) })
        if (method === "status" && statusGate) await statusGate
        if (method === "toggle") {
          if (toggleError) {
            return { ok: false, status: 400, json: { _tag: "RpcError", message: toggleError.message }, error: toggleError.message }
          }
          return { ok: true, status: 200, json: { output: toggleResult } }
        }
        return { ok: true, status: 200, json: { output: { enabled: true, pauses: [] } } }
      },
      OnEvent: (prefix: string) => {
        prefixes.push(prefix)
        return {
          Connect: (handler: EventHandler) => {
            handlers.push(handler)
            return { Connected: true, Disconnect() {} }
          },
        }
      },
    },
    Sessions: {
      Routed: () => routed,
      Get: (sessionID: string) => (sessionID === pause.sessionID ? { id: sessionID, directory: "/project" } : null),
    },
    Composer: { Directory: () => "/project" },
    Toast: { Show: (toast: Toast) => toasts.push(toast) },
    I18n: {
      T: (key: string) => en[key] ?? key,
      Date: (_ms: number, style: string) => (style === "time" ? "4:00 AM" : "UTC"),
    },
  }

  const context = {
    GetService: (name: string) => services[name],
    AddCommand: (spec: Record<string, any>) => {
      commands.push(spec)
      return { Withdraw() {}, Refresh() {} }
    },
    AddComposerPill: (spec: Record<string, any>) => {
      pill = spec
      return {
        Refresh: () => {
          refreshes += 1
        },
        Withdraw() {},
      }
    },
  }

  return {
    context,
    toasts,
    commands,
    rpcCalls,
    prefixes,
    pill: () => pill,
    refreshes: () => refreshes,
    setRouted: (next: { id: string } | undefined) => {
      routed = next
    },
    setToggleResult: (next: unknown) => {
      toggleResult = next
    },
    setToggleError: (next: Error | undefined) => {
      toggleError = next
    },
    emit: (type: string, data: unknown) => handlers.forEach((handler) => handler({ type, data })),
    holdStatus: () => {
      statusGate = new Promise((resolve) => {
        openStatus = resolve
      })
    },
    releaseStatus: () => {
      openStatus?.()
    },
  }
}

function setup(holdStatus = false) {
  const fake = makeContext()
  if (holdStatus) fake.holdStatus()
  const half = loadGui({ defineWindow: (setupFn) => ({ setup: setupFn }) }) as { setup: (ctx: unknown) => void }
  half.setup(fake.context)
  return fake
}

const CHANGED = `rpc.${RPC_ID}.changed`
const NOTICE = `rpc.${RPC_ID}.notice`
const pauseToast = (p: typeof pause) =>
  `Peak pricing for ${p.model}. Paused until 4:00 AM UTC. Run /peak to resume this session.`

describe("Peak Pause desktop GUI", () => {
  test("subscribes to the server RPC event stream and fetches initial status", async () => {
    const fake = setup()
    await flush()
    expect(fake.prefixes).toEqual([`rpc.${RPC_ID}.`])
    expect(fake.rpcCalls).toEqual([{ rpcId: RPC_ID, method: "status", input: {}, options: { directory: "/project" } }])
  })

  test("announces a pause with a Resume action", async () => {
    const fake = setup()
    await flush()

    const before = fake.refreshes()
    fake.emit(CHANGED, snapshot)
    const toast = fake.toasts.at(-1)!
    expect(toast.title).toBe("Peak Pause")
    expect(toast.description).toBe(pauseToast(pause))
    expect(toast.duration).toBe(15)
    expect(toast.actions?.[0]?.label).toBe("Resume")
    expect(fake.refreshes()).toBe(before + 1)

    toast.actions![0]!.run()
    await flush()
    expect(fake.rpcCalls.at(-1)).toEqual({
      rpcId: RPC_ID,
      method: "toggle",
      input: { sessionID: pause.sessionID },
      options: { directory: "/project" },
    })
    expect(fake.toasts.at(-1)).toMatchObject({ description: "Resumed this session.", variant: "success", duration: 8 })
  })

  test("the composer pill shows the pause and resumes on click", async () => {
    const fake = setup()
    await flush()
    fake.emit(CHANGED, snapshot)

    const pill = fake.pill()!
    const shown = pill.show({ sessionId: pause.sessionID, directory: "/tmp" })
    expect(shown).toMatchObject({ label: "Peak pause", tone: "warning", title: pauseToast(pause) })
    expect(pill.show({ sessionId: "other", directory: "/tmp" })).toBeUndefined()

    pill.run({ sessionId: pause.sessionID, directory: "/tmp" })
    await flush()
    expect(fake.rpcCalls.at(-1)).toEqual({
      rpcId: RPC_ID,
      method: "toggle",
      input: { sessionID: pause.sessionID },
      options: { directory: "/project" },
    })
  })

  test("shows a cache-skip notice", async () => {
    const fake = setup()
    await flush()

    fake.emit(NOTICE, { sessionID: pause.sessionID, reason: "cache-risk" })

    expect(fake.toasts.at(-1)).toEqual({
      title: "Peak Pause",
      description: "Sent now to keep the prompt cache.",
      duration: 6,
    })
  })

  test("ignores events with another type or bad data", async () => {
    const fake = setup()
    await flush()
    fake.emit(`rpc.${RPC_ID}.other`, snapshot)
    fake.emit(CHANGED, { enabled: true, pauses: [{ bad: true }] })
    fake.emit(NOTICE, { reason: "cache-risk" })
    expect(fake.toasts).toEqual([])
  })

  test("the command toggles the routed session and reports success", async () => {
    const fake = setup()
    await flush()
    fake.commands[0]!.run()
    await flush()
    expect(fake.rpcCalls.at(-1)).toEqual({
      rpcId: RPC_ID,
      method: "toggle",
      input: { sessionID: pause.sessionID },
      options: { directory: "/project" },
    })
    expect(fake.toasts.at(-1)).toMatchObject({ title: "Peak Pause", variant: "success", duration: 8 })

    fake.setRouted(undefined)
    fake.commands[0]!.run()
    await flush()
    expect(fake.rpcCalls.at(-1)).toEqual({
      rpcId: RPC_ID,
      method: "toggle",
      input: {},
      options: { directory: "/project" },
    })
  })

  test("a stale Resume action does not toggle the global switch", async () => {
    const fake = setup()
    await flush()
    fake.emit(CHANGED, snapshot)
    const stale = fake.toasts.at(-1)!.actions![0]!
    fake.emit(CHANGED, { enabled: false, pauses: [] })
    const calls = fake.rpcCalls.length
    stale.run()
    await flush()
    expect(fake.rpcCalls.length).toBe(calls)

    const pill = fake.pill()!
    pill.run({ sessionId: pause.sessionID, directory: "/tmp" })
    await flush()
    expect(fake.rpcCalls.length).toBe(calls)

    fake.emit(CHANGED, snapshot)
    pill.run({ sessionId: pause.sessionID, directory: "/tmp" })
    await flush()
    expect(fake.rpcCalls.length).toBe(calls + 1)
  })

  test("a changed event before the status response seeds state and wins the race", async () => {
    const fake = setup(true)
    await flush()
    fake.emit(CHANGED, snapshot)
    expect(fake.toasts).toEqual([])
    fake.releaseStatus()
    await flush()
    expect(fake.toasts).toEqual([])
    expect(fake.pill()!.show({ sessionId: pause.sessionID, directory: "/tmp" })).toBeDefined()
  })

  test("a failed toggle shows an error toast", async () => {
    const fake = setup()
    await flush()
    fake.setToggleError(new Error("rpc unavailable"))
    fake.commands[0]!.run()
    await flush()
    expect(fake.toasts.at(-1)).toEqual({
      title: "Peak Pause",
      description: "rpc unavailable",
      variant: "error",
      duration: 10,
    })
  })
})
