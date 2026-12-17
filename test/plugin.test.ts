import { describe, expect, test } from "bun:test"
import { Effect, Exit, Fiber, Queue, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { Plugin } from "../src/index.js"
import { PEAK_RPC_ID } from "../src/rpc.js"
import { readCurve } from "../src/curve.js"

type Json = Schema.Json
type Hook = (event: unknown) => Effect.Effect<void, never, unknown>

const RULE = {
  providerID: "p",
  modelID: "m",
  multipliers: [{ when: { utc_hours: { gte: "00:00", lt: "01:00" } }, factor: 2 }],
}

const EVENT = { sessionID: "ses_test", model: { providerID: "p", id: "m" }, kind: "primary" }

const MODEL = {
  providerID: "p",
  modelID: "m",
  name: "Model M",
  cost: [{ input: 1, output: 2, cache: { read: 0.1, write: 0 } }],
  settings: { cache: { ttl: "1h" } },
  limit: { context: 1_000_000, input: 1_000_000, output: 100_000 },
}

function makeHost(queue: Queue.Queue<unknown>, steps?: Queue.Queue<unknown>, initialTitle = "Test session") {
  const store = new Map<string, Json>()
  store.set("settings", { enabled: true })
  store.set("catalog", { at: Date.now(), rules: [RULE] })
  const hooks: Record<string, Hook> = {}
  const emitted: unknown[] = []
  const notices: unknown[] = []
  let handlers: Record<string, (input: unknown) => Effect.Effect<unknown, unknown>> = {}
  const calls = { synthetic: 0, notices: [] as string[] }
  let title = initialTitle
  const commands: Array<{
    name: string
    execute: (input: { sessionID: string; prompt?: { text: string } }) => Effect.Effect<void, never, never>
  }> = []

  const storage = {
    get: (key: string) => Effect.sync(() => store.get(key)),
    set: (key: string, value: Json) => Effect.sync(() => void store.set(key, value)),
    remove: (key: string) => Effect.sync(() => void store.delete(key)),
    scan: ({ prefix, after, limit }: { prefix: string; after?: string; limit: number }) =>
      Effect.sync(() => {
        const keys = [...store.keys()].filter((key) => key.startsWith(prefix) && (after === undefined || key > after)).sort()
        const page = keys.slice(0, limit)
        return {
          entries: page.map((key) => ({ key, value: store.get(key)! })),
          next: keys.length > limit ? page[page.length - 1] : undefined,
        }
      }),
  }

  const host = {
    app: { name: "test", version: "0.0.0", channel: "local" },
    options: {},
    storage,
    model: {
      list: () => Effect.succeed({ data: [MODEL] }),
    },
    provider: {
      get: () => Effect.succeed({ data: { settings: {} } }),
    },
    session: {
      hook: (name: string, callback: Hook) => {
        hooks[name] = callback
        return Effect.succeed({ dispose: Effect.void })
      },
      context: () => Effect.succeed([]),
      get: () => Effect.succeed({ id: "ses_test", title }),
      update: (input: { title?: string }) =>
        Effect.sync(() => {
          if (input.title !== undefined) title = input.title
        }),
      synthetic: (input: { text: string }) =>
        Effect.sync(() => {
          calls.synthetic += 1
          calls.notices.push(input.text)
        }),
    },
    command: {
      transform: (callback: (editor: { add: (command: (typeof commands)[number]) => void }) => void) =>
        Effect.sync(() => {
          callback({ add: (command) => commands.push(command) })
          return { dispose: Effect.void }
        }),
    },
    rpc: {
      register: (_definition: unknown, value: typeof handlers) =>
        Effect.sync(() => {
          handlers = value
          return {
            events: {
              emit: (name: string, data: unknown) =>
                Effect.sync(() => {
                  emitted.push(data)
                  if (name === "notice") notices.push(data)
                }),
            },
            dispose: Effect.void,
          }
        }),
    },
    event: {
      subscribe: (input?: { types?: readonly string[] }) =>
        input?.types?.includes("session.step.ended")
          ? steps
            ? Stream.fromQueue(steps as Queue.Queue<any>)
            : Stream.empty
          : Stream.fromQueue(queue as Queue.Queue<any>),
    },
  }

  return { host, store, hooks, emitted, notices, calls, commands, title: () => title, handlers: () => handlers }
}

const yieldUntil = (check: () => Effect.Effect<boolean>) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (yield* check()) return
      yield* Effect.yieldNow
    }
    return yield* Effect.die(new Error("condition not reached"))
  })

describe("Peak Pause lifecycle", () => {
  test("global disable releases a parked request and clears its deferral", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          yield* Plugin.effect(fake.host as never)
          const guard = fake.hooks["model.request"]!
          const fiber = yield* (guard(EVENT) as Effect.Effect<void, never, never>).pipe(Effect.forkScoped)

          yield* yieldUntil(() =>
            Effect.sync(() => {
              const state = fake.store.get("session:ses_test") as { deferral?: unknown } | undefined
              return state?.deferral !== undefined
            }),
          )
          expect(fake.emitted.length).toBeGreaterThan(0)
          expect(fake.title()).toStartWith("⏸ ")
          expect(fake.title()).toContain("Test session")

          yield* (fake.handlers().toggle({ action: "off" }) as Effect.Effect<unknown, never, never>)
          yield* Fiber.join(fiber)

          const state = fake.store.get("session:ses_test") as { deferral?: unknown } | undefined
          expect(state?.deferral).toBeUndefined()
          expect(fake.calls.synthetic).toBe(0)
          expect(fake.title()).toBe("Test session")
          expect(fake.store.get("settings")).toEqual({ enabled: false })
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
    expect(result).toBeUndefined()
  })

  test("per-session resume releases the same parked request without interrupting it", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          yield* Plugin.effect(fake.host as never)
          const fiber = yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void, never, never>).pipe(Effect.forkScoped)

          yield* yieldUntil(() =>
            Effect.sync(() => {
              const state = fake.store.get("session:ses_test") as { deferral?: unknown } | undefined
              return state?.deferral !== undefined
            }),
          )

          yield* (fake.handlers().toggle({ sessionID: "ses_test" }) as Effect.Effect<unknown, never, never>)
          yield* Fiber.join(fiber)

          const state = fake.store.get("session:ses_test") as
            | { deferral?: unknown; overrideUntil?: number }
            | undefined
          expect(state?.deferral).toBeUndefined()
          expect(state?.overrideUntil).toBeGreaterThan(0)
          expect(fake.store.get("settings")).toEqual({ enabled: true })
          expect(fake.calls.synthetic).toBe(0)
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("a bare command resumes a paused session", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          yield* Plugin.effect(fake.host as never)
          const fiber = yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void, never, never>).pipe(
            Effect.forkScoped,
          )
          yield* yieldUntil(() =>
            Effect.sync(() => {
              const state = fake.store.get("session:ses_test") as { deferral?: unknown } | undefined
              return state?.deferral !== undefined
            }),
          )
          const command = fake.commands.find((entry) => entry.name === "peak")
          yield* command!.execute({ sessionID: "ses_test", prompt: { text: "" } })
          yield* Fiber.join(fiber)
          const state = fake.store.get("session:ses_test") as { deferral?: unknown } | undefined
          expect(state?.deferral).toBeUndefined()
          expect(fake.title()).toBe("Test session")
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("pausing a session without a title still writes and restores the marker", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue, undefined, "")
          yield* Plugin.effect(fake.host as never)
          const fiber = yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void, never, never>).pipe(
            Effect.forkScoped,
          )
          yield* yieldUntil(() => Effect.sync(() => fake.title() !== ""))
          expect(fake.title()).toStartWith("⏸ ")
          yield* (fake.handlers().toggle({ sessionID: "ses_test" }) as Effect.Effect<unknown, never, never>)
          yield* Fiber.join(fiber)
          expect(fake.title()).toBe("")
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("a duplicate hold joins the first and is released with it", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          yield* Plugin.effect(fake.host as never)
          const first = yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void, never, never>).pipe(Effect.forkScoped)
          yield* yieldUntil(() =>
            Effect.sync(() => {
              const state = fake.store.get("session:ses_test") as { deferral?: unknown } | undefined
              return state?.deferral !== undefined
            }),
          )
          const second = yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void, never, never>).pipe(Effect.forkScoped)
          yield* Effect.yieldNow

          yield* (fake.handlers().toggle({ action: "off" }) as Effect.Effect<unknown, never, never>)
          yield* Fiber.join(first)
          yield* Fiber.join(second)
          expect(fake.calls.synthetic).toBe(0)
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("recovery released by /peak sends one continuation", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          fake.store.set("session:ses_test", {
            model: "p/m",
            deferral: {
              providerID: "p",
              modelID: "m",
              createdAt: 0,
            },
          })
          yield* Plugin.effect(fake.host as never)
          yield* yieldUntil(() =>
            Effect.sync(() => {
              const snapshot = [...fake.emitted].at(-1) as { pauses?: unknown[] } | undefined
              return (snapshot?.pauses?.length ?? 0) > 0
            }),
          )

          yield* (fake.handlers().toggle({ sessionID: "ses_test" }) as Effect.Effect<unknown, never, never>)
          yield* yieldUntil(() => Effect.sync(() => fake.calls.synthetic === 1))
          const state = fake.store.get("session:ses_test") as { deferral?: unknown } | undefined
          expect(state?.deferral).toBeUndefined()
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("session deletion interrupts the hold and leaves no state behind", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          yield* Plugin.effect(fake.host as never)
          const fiber = yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void, never, never>).pipe(Effect.forkScoped)

          yield* yieldUntil(() =>
            Effect.sync(() => {
              const state = fake.store.get("session:ses_test") as { deferral?: unknown } | undefined
              return state?.deferral !== undefined
            }),
          )

          yield* Queue.offer(queue, { type: "session.deleted", data: { sessionID: "ses_test" } })
          const exit = yield* Fiber.await(fiber)
          expect(Exit.isFailure(exit)).toBe(true)

          yield* yieldUntil(() => Effect.sync(() => !fake.store.has("session:ses_test")))
          yield* Effect.yieldNow
          expect(fake.store.has("session:ses_test")).toBe(false)
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("the server command toggles Peak Pause and reports in the session", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          yield* Plugin.effect(fake.host as never)
          const command = fake.commands.find((entry) => entry.name === "peak")
          expect(command).toBeDefined()
          yield* command!.execute({ sessionID: "ses_test", prompt: { text: "" } })
          expect(fake.store.get("settings")).toEqual({ enabled: true })
          expect(fake.calls.notices.at(-1)).toContain("Run /peak off to disable")
          yield* command!.execute({ sessionID: "ses_test", prompt: { text: "off" } })
          expect(fake.store.get("settings")).toEqual({ enabled: false })
          expect(fake.calls.notices.at(-1)).toContain("Peak Pause disabled")
          yield* command!.execute({ sessionID: "ses_test", prompt: { text: "" } })
          expect(fake.store.get("settings")).toEqual({ enabled: true })
          expect(fake.calls.notices.at(-1)).toContain("was disabled and is now enabled")
          yield* command!.execute({ sessionID: "ses_test", prompt: { text: "on" } })
          expect(fake.store.get("settings")).toEqual({ enabled: true })
          expect(fake.calls.notices.at(-1)).toContain("already enabled")
          yield* command!.execute({ sessionID: "ses_test", prompt: { text: "bogus" } })
          expect(fake.store.get("settings")).toEqual({ enabled: true })
          expect(fake.calls.notices.at(-1)).toContain("Usage: /peak")
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("the RPC bare toggle enables a disabled plugin", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          fake.store.set("settings", { enabled: false })
          yield* Plugin.effect(fake.host as never)
          yield* (fake.handlers().toggle({}) as Effect.Effect<unknown, never, never>)
          expect(fake.store.get("settings")).toEqual({ enabled: true })
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("the command disables globally while a session is paused", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          yield* Plugin.effect(fake.host as never)
          const fiber = yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void, never, never>).pipe(
            Effect.forkScoped,
          )
          yield* yieldUntil(() =>
            Effect.sync(() => {
              const state = fake.store.get("session:ses_test") as { deferral?: unknown } | undefined
              return state?.deferral !== undefined
            }),
          )
          const command = fake.commands.find((entry) => entry.name === "peak")
          yield* command!.execute({ sessionID: "ses_test", prompt: { text: "off" } })
          yield* Fiber.join(fiber)
          expect(fake.store.get("settings")).toEqual({ enabled: false })
          expect(fake.title()).toBe("Test session")
          expect(fake.calls.notices.at(-1)).toContain("Peak Pause disabled")
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("sends a warm long wait now and emits one cache notice", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const steps = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue, steps)
          fake.store.set("catalog", {
            at: Date.now(),
            rules: [
              {
                ...RULE,
                multipliers: [{ when: { utc_hours: { gte: "02:00", lt: "04:00" } }, factor: 2 }],
              },
            ],
          })
          yield* Plugin.effect(fake.host as never)
          yield* TestClock.adjust("90 minutes")
          yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void>)
          yield* Queue.offer(steps, {
            type: "session.step.ended",
            data: {
              sessionID: "ses_test",
              tokens: { input: 1000, output: 10, reasoning: 0, cache: { read: 227000, write: 0 } },
            },
          })
          yield* yieldUntil(() => Effect.sync(() => fake.notices.length === 0))
          yield* TestClock.adjust("30 minutes")
          yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void>)
          yield* yieldUntil(() => Effect.sync(() => fake.notices.length > 0))
          expect(fake.notices).toEqual([{ sessionID: "ses_test", reason: "cache-risk" }])
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("realigns the sequence after a request with no step", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const steps = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue, steps)
          fake.store.set("catalog", {
            at: Date.now(),
            rules: [
              {
                ...RULE,
                multipliers: [{ when: { utc_hours: { gte: "02:00", lt: "04:00" } }, factor: 2 }],
              },
            ],
          })
          yield* Plugin.effect(fake.host as never)
          const hook = fake.hooks["model.request"]!
          yield* TestClock.adjust("90 minutes")
          yield* (hook(EVENT) as Effect.Effect<void>)
          yield* TestClock.adjust("1 minute")
          yield* (hook(EVENT) as Effect.Effect<void>)
          yield* TestClock.adjust("1 minute")
          yield* (hook(EVENT) as Effect.Effect<void>)
          yield* Queue.offer(steps, {
            type: "session.step.ended",
            data: {
              sessionID: "ses_test",
              tokens: { input: 1000, output: 10, reasoning: 0, cache: { read: 227000, write: 0 } },
            },
          })
          yield* yieldUntil(() => Effect.sync(() => [...fake.store.keys()].some((key) => key.startsWith("curve:"))))
          yield* TestClock.adjust("28 minutes")
          yield* (hook(EVENT) as Effect.Effect<void>)
          yield* yieldUntil(() => Effect.sync(() => fake.notices.length > 0))
          expect(fake.notices).toEqual([{ sessionID: "ses_test", reason: "cache-risk" }])
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("ignores a late step from before a compaction", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const steps = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue, steps)
          fake.store.set("catalog", {
            at: Date.now(),
            rules: [
              {
                ...RULE,
                multipliers: [{ when: { utc_hours: { gte: "02:00", lt: "04:00" } }, factor: 2 }],
              },
            ],
          })
          yield* Plugin.effect(fake.host as never)
          yield* TestClock.adjust("90 minutes")
          yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void>)
          yield* Queue.offer(steps, {
            type: "session.step.ended",
            data: {
              sessionID: "ses_test",
              tokens: { input: 1000, output: 10, reasoning: 0, cache: { read: 227000, write: 0 } },
            },
          })
          yield* Queue.offer(steps, {
            type: "session.compaction.started",
            data: { sessionID: "ses_test" },
          })
          yield* Queue.offer(steps, {
            type: "session.step.ended",
            data: {
              sessionID: "ses_test",
              tokens: { input: 1000, output: 10, reasoning: 0, cache: { read: 227000, write: 0 } },
            },
          })
          for (let index = 0; index < 8; index++) yield* Effect.yieldNow
          yield* TestClock.adjust("30 minutes")
          const fiber = yield* Effect.forkChild(fake.hooks["model.request"]!(EVENT) as Effect.Effect<void>)
          yield* TestClock.adjust("2 hours")
          yield* Fiber.join(fiber)
          expect(fake.notices).toHaveLength(0)
          expect(fake.emitted.some((value) => Array.isArray((value as { pauses?: unknown[] }).pauses) && (value as { pauses: unknown[] }).pauses.length > 0)).toBe(true)
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("anchors the learned gap at the resumed send time", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const steps = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue, steps)
          fake.store.set("catalog", {
            at: Date.now(),
            rules: [
              {
                ...RULE,
                multipliers: [{ when: { utc_hours: { gte: "02:00", lt: "02:05" } }, factor: 2 }],
              },
            ],
          })
          yield* Plugin.effect(fake.host as never)
          yield* TestClock.adjust("90 minutes")
          yield* (fake.hooks["model.request"]!(EVENT) as Effect.Effect<void>)
          yield* TestClock.adjust("30 minutes")
          const fiber = yield* Effect.forkChild(fake.hooks["model.request"]!(EVENT) as Effect.Effect<void>)
          yield* TestClock.adjust("5 minutes")
          yield* Fiber.join(fiber)
          yield* Queue.offer(steps, {
            type: "session.step.ended",
            data: {
              sessionID: "ses_test",
              tokens: { input: 1000, output: 10, reasoning: 0, cache: { read: 227000, write: 0 } },
            },
          })
          yield* yieldUntil(() => Effect.sync(() => fake.store.has("curve:p/m")))
          const curve = readCurve(fake.store.get("curve:p/m"))
          expect(curve?.bins[4]?.samples).toBeGreaterThan(0)
          expect(curve?.bins[3]?.samples ?? 0).toBe(0)
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })

  test("the RPC registers the stable id", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          yield* Plugin.effect(fake.host as never)
          expect(PEAK_RPC_ID).toBe("jasontally.model.peak-pause")
          const status = yield* (fake.handlers().status({}) as Effect.Effect<unknown, never, never>)
          expect(status).toMatchObject({ enabled: true, pauses: [] })
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
  })
})
