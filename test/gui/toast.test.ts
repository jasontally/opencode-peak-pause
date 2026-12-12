import { describe, expect, test } from "bun:test"
import Plugin from "../../src/gui"
import { pauseToast } from "../../src/copy.js"
import { pause, snapshot } from "../fixtures/pause.js"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

type Add = { kind: unknown; factory: unknown }

function makeContext() {
  const toasts: Array<Record<string, unknown>> = []
  const adds: Add[] = []
  const toggles: Array<Record<string, unknown>> = []
  let changed: ((event: { data: unknown }) => void) | undefined
  let unsubscribed = false
  let removed = 0

  const rpc = {
    status: async () => ({ enabled: true, pauses: [] }),
    toggle: async (input: Record<string, unknown>) => {
      toggles.push(input)
      return { message: "Resumed this session.", enabled: true, pauses: [] }
    },
    events: {
      on: (_name: string, handler: (event: { data: unknown }) => void) => {
        changed = handler
        return () => {
          unsubscribed = true
        }
      },
    },
  }

  const en = (Plugin as unknown as { i18n: { en: Record<string, string> } }).i18n.en

  const context = {
    client: { rpc: () => rpc },
    toast: { show: (toast: Record<string, unknown>) => toasts.push(toast) },
    t: (key: string) => en[key] ?? key,
    add: (kind: unknown, factory: unknown) => {
      adds.push({ kind, factory })
      return () => {
        removed += 1
      }
    },
    sessions: { current: () => ({ id: pause.sessionID }) },
  }

  return {
    context,
    toasts,
    adds,
    toggles,
    emit: (data: unknown) => changed?.({ data }),
    unsubscribed: () => unsubscribed,
    removed: () => removed,
  }
}

describe("Peak Pause desktop", () => {
  test("announces a pause with a Resume action", async () => {
    const fake = makeContext()
    const off = Plugin.setup!(fake.context as never)
    await flush()

    fake.emit(snapshot)
    const toast = fake.toasts.at(-1) as {
      title: string
      description: string
      duration: number
      actions: Array<{ label: string; run: () => void }>
    }
    expect(toast.title).toBe("Peak Pause")
    expect(toast.description).toBe(pauseToast(pause))
    expect(toast.duration).toBe(15_000)
    expect(toast.actions[0]?.label).toBe("Resume")

    toast.actions[0]!.run()
    await flush()
    expect(fake.toggles).toEqual([{ sessionID: pause.sessionID }])
    expect(fake.toasts.at(-1)).toMatchObject({ description: "Resumed this session.", variant: "success" })

    if (typeof off === "function") off()
  })

  test("the composer pill shows the pause and resumes on click", async () => {
    const fake = makeContext()
    const off = Plugin.setup!(fake.context as never)
    await flush()
    fake.emit(snapshot)

    const pill = fake.adds[0]?.factory as {
      show: (input: { session: { id: string } }) => Record<string, unknown> | undefined
    }
    const shown = pill.show({ session: { id: pause.sessionID } })
    expect(shown).toMatchObject({ label: "Peak pause", tone: "warning", title: pauseToast(pause) })
    ;(shown?.run as () => void)()
    await flush()
    expect(fake.toggles).toEqual([{ sessionID: pause.sessionID }])

    if (typeof off === "function") off()
  })

  test("unloading removes both registrations and the subscription", async () => {
    const fake = makeContext()
    const off = Plugin.setup!(fake.context as never)
    await flush()

    if (typeof off === "function") off()

    expect(fake.unsubscribed()).toBe(true)
    expect(fake.removed()).toBe(2)
  })
})
