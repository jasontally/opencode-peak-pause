import { describe, expect, test } from "bun:test"
import { Effect, Exit, Fiber, Queue, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { Plugin } from "../src/index.js"
import { PEAK_RPC_ID } from "../src/rpc.js"

type Json = Schema.Json
type Hook = (event: unknown) => Effect.Effect<void, never, unknown>

const RULE = {
  providerID: "p",
  modelID: "m",
  multipliers: [{ when: { utc_hours: { gte: "00:00", lt: "01:00" } }, factor: 2 }],
}

const EVENT = { sessionID: "ses_test", model: { providerID: "p", id: "m" }, kind: "primary" }

function makeHost(queue: Queue.Queue<unknown>) {
  const store = new Map<string, Json>()
  store.set("settings", { enabled: true })
  store.set("catalog", { at: Date.now(), rules: [RULE] })
  const hooks: Record<string, Hook> = {}
  const emitted: unknown[] = []
  let handlers: Record<string, (input: unknown) => Effect.Effect<unknown, unknown>> = {}
  const calls = { synthetic: 0, notices: [] as string[] }
  let title = "Test session"
  const commands: Array<{ name: string; execute: (input: { sessionID: string }) => Effect.Effect<void, never, never> }> = []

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
      list: () => Effect.succeed({ data: [] }),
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
              emit: (_name: string, data: unknown) =>
                Effect.sync(() => {
                  emitted.push(data)
                }),
            },
            dispose: Effect.void,
          }
        }),
    },
    event: {
      subscribe: () => Stream.fromQueue(queue as Queue.Queue<any>),
    },
  }

  return { host, store, hooks, emitted, calls, commands, title: () => title, handlers: () => handlers }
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
          expect(fake.title()).toStartWith("⏸ Peak paused")
          expect(fake.title()).toContain("Test session")

          yield* (fake.handlers().toggle({}) as Effect.Effect<unknown, never, never>)
          yield* Fiber.join(fiber)

          const state = fake.store.get("session:ses_test") as { deferral?: unknown; phase?: unknown } | undefined
          expect(state?.deferral).toBeUndefined()
          expect(state?.phase).toBeUndefined()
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
            | { deferral?: unknown; overrideUntil?: number; phase?: unknown }
            | undefined
          expect(state?.deferral).toBeUndefined()
          expect(state?.phase).toBeUndefined()
          expect(state?.overrideUntil).toBeGreaterThan(0)
          expect(fake.store.get("settings")).toEqual({ enabled: true })
          expect(fake.calls.synthetic).toBe(0)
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

          yield* (fake.handlers().toggle({}) as Effect.Effect<unknown, never, never>)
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
              lastCacheUseAt: 0,
              cacheSurvives: false,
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

  test("idle does not arm a pause after a global disable", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown>()
          const fake = makeHost(queue)
          yield* Plugin.effect(fake.host as never)
          fake.store.set("session:ses_test", { phase: "drain", model: "p/m" })

          yield* (fake.handlers().toggle({}) as Effect.Effect<unknown, never, never>)
          yield* (fake.hooks["experimental.idle"]!({ sessionID: "ses_test", background: [] }) as Effect.Effect<void, never, never>)

          const state = fake.store.get("session:ses_test") as { phase?: unknown; deferral?: unknown } | undefined
          expect(state?.phase).toBeUndefined()
          expect(state?.deferral).toBeUndefined()
          expect(fake.store.get("settings")).toEqual({ enabled: false })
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
          yield* command!.execute({ sessionID: "ses_test" })
          expect(fake.store.get("settings")).toEqual({ enabled: false })
          expect(fake.calls.notices.at(-1)).toContain("Peak Pause disabled")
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
