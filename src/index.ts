import { Provider } from "@opencode/plugin/effect"
import { define } from "@opencode/plugin/effect/plugin"
import type { RpcRegistration } from "@opencode/plugin/effect/rpc"
import { Session } from "@opencode/schema/session"
import { Cause, Clock, Deferred, Duration, Effect, Exit, Fiber, FiberMap, Option, Result, Schema, Stream } from "effect"
import { CATALOG_URL, fetchRules, parseDurationMs } from "./catalog.js"
import { PLUGIN_ID } from "./id.js"
import { decide, type CacheState } from "./policy.js"
import { nextOffPeak, read, Rule } from "./peak.js"
import { PeakPauseRpc, type PauseView, type Snapshot } from "./rpc.js"
import {
  decodeSessionState,
  readSession,
  readSettings,
  SESSION_PREFIX,
  SETTINGS_KEY,
  stateJson,
  type Deferral,
  type SessionState,
  type Settings,
} from "./store.js"

type Emitter = RpcRegistration<typeof PeakPauseRpc>

const CATALOG_KEY = "catalog"
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const RETRY_MS = 5 * 60 * 1000
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const POLL_MS = 5 * 60 * 1000
const RECOVERY_LIMIT_MS = 8 * 24 * 60 * 60 * 1000
const SESSION_RETRY_MS = 30_000

const CatalogCache = Schema.Struct({ at: Schema.Number, rules: Schema.Array(Rule) })
const decodeCatalogCache = Schema.decodeUnknownOption(CatalogCache)

interface LiveModel {
  readonly providerID: string
  readonly modelID: string
}

const CONTINUATION =
  "Peak pricing has ended. Continue the task in this session from the current project state. Do not repeat work that is already complete."

/** Logs a recoverable failure and lets interruption and defects travel unchanged. */
const warning = (message: string) => (cause: Cause.Cause<unknown>) =>
  Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.logWarning(message, { cause })

/** True only for the typed and textual forms of a missing Session. */
function isMissingSession(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  if ((error as { _tag?: unknown })._tag === "SessionNotFoundError") return true
  const message = (error as { message?: unknown }).message
  return typeof message === "string" && /session not found|no such session/i.test(message)
}

const modelLabel = (value: LiveModel) => `${value.providerID}/${value.modelID}`

const parseModel = (label: string): [string, string] => {
  const index = label.indexOf("/")
  return index < 0 ? [label, ""] : [label.slice(0, index), label.slice(index + 1)]
}

export const Plugin = define({
  id: PLUGIN_ID,
  effect: Effect.fn("PeakPausePlugin")(function* (ctx) {
    let settings: Settings = readSettings(undefined)
    let rules: readonly Rule[] = []
    let fetchedAt = 0
    let attemptedAt = 0
    let publish: Emitter | undefined
    let lastSnapshot = ""
    const waiters = new Map<string, Deferred.Deferred<void>>()
    const pauses = new Map<string, PauseView>()
    const cache = new Map<string, CacheState>()
    const seeded = new Set<string>()
    const models = new Map<string, LiveModel>()
    const ttlByModel = new Map<string, number>()
    const fibers = yield* FiberMap.make<string>()

    const sessionKey = (sessionID: string) => SESSION_PREFIX + sessionID
    const userAgent = `opencode/${ctx.app.channel}/${ctx.app.version}/${ctx.app.name}`

    const readState = Effect.fn("PeakPausePlugin.readState")(function* (sessionID: string) {
      const value = yield* ctx.storage.get(sessionKey(sessionID))
      if (value !== undefined && Option.isNone(decodeSessionState(value))) {
        yield* Effect.logWarning("discarding corrupt Peak Pause session state", { sessionID })
      }
      return readSession(value)
    })

    const writeState = Effect.fn("PeakPausePlugin.writeState")(function* (sessionID: string, state: SessionState) {
      yield* ctx.storage.set(sessionKey(sessionID), stateJson(state))
    })

    const writeSettings = Effect.fn("PeakPausePlugin.writeSettings")(function* (next: Settings) {
      settings = next
      yield* ctx.storage.set(SETTINGS_KEY, { enabled: next.enabled })
    })

    const findRule = (providerID: string, modelID: string) =>
      rules.find((rule) => rule.providerID === providerID && rule.modelID === modelID)

    const snapshot = (now: number): Snapshot => ({
      enabled: settings.enabled,
      pauses: [...pauses.values()].map((pause) => {
        const [providerID, modelID] = parseModel(pause.model)
        const rule = findRule(providerID, modelID)
        const until = rule ? nextOffPeak(rule, new Date(now)) : undefined
        return until ? { ...pause, until: until.getTime() } : pause
      }),
    })

    const emit = Effect.fn("PeakPausePlugin.emit")(function* () {
      if (!publish) return
      const data = snapshot(yield* Clock.currentTimeMillis)
      const encoded = JSON.stringify(data)
      if (encoded === lastSnapshot) return
      lastSnapshot = encoded
      yield* publish.events
        .emit("changed", data as unknown as Readonly<Record<string, unknown>>)
        .pipe(Effect.catchCause(warning("failed to publish a Peak Pause change")))
    })

    const adoptCatalog = Effect.fn("PeakPausePlugin.adoptCatalog")(function* () {
      const cached = decodeCatalogCache(yield* ctx.storage.get(CATALOG_KEY))
      if (Option.isSome(cached) && cached.value.at > fetchedAt) {
        rules = cached.value.rules
        fetchedAt = cached.value.at
      }
    })

    const refresh = Effect.fn("PeakPausePlugin.refresh")(function* () {
      const now = yield* Clock.currentTimeMillis
      if (now - fetchedAt < CACHE_TTL_MS) return
      if (now - attemptedAt < RETRY_MS) return
      attemptedAt = now
      const next = yield* fetchRules({ source: CATALOG_URL, userAgent }).pipe(Effect.option)
      if (Option.isNone(next)) {
        yield* Effect.logWarning("cannot refresh the models.dev catalog; keeping the previous rules")
        return
      }
      if (next.value.length === 0) {
        yield* Effect.logWarning("models.dev returned no peak rules; keeping the previous rules")
        return
      }
      rules = next.value
      fetchedAt = now
      ttlByModel.clear()
      yield* ctx.storage
        .set(CATALOG_KEY, { at: fetchedAt, rules })
        .pipe(Effect.catchCause(warning("failed to cache the models.dev catalog")))
    })

    const resolveCacheTTL = Effect.fn("PeakPausePlugin.cacheTTL")(function* (
      providerID: string,
      modelID: string,
      rule: Rule | undefined,
    ) {
      const key = `${providerID}/${modelID}`
      const cached = ttlByModel.get(key)
      if (cached !== undefined) return cached
      const listed = yield* ctx.model.list().pipe(Effect.option)
      if (Option.isSome(listed)) {
        const model = listed.value.data.find(
          (entry) => entry.providerID === providerID && entry.modelID === modelID,
        )
        const explicit = model?.settings?.cache?.ttl
        const parsed = explicit === undefined ? undefined : parseDurationMs(explicit)
        if (parsed !== undefined) {
          ttlByModel.set(key, parsed)
          return parsed
        }
      }
      const provider = yield* ctx.provider.get({ providerID: Provider.ID.make(providerID) }).pipe(Effect.option)
      if (Option.isSome(provider)) {
        const ttl = provider.value.data.settings?.cache?.ttl
        const parsed = ttl === undefined ? undefined : parseDurationMs(ttl)
        if (parsed !== undefined) {
          ttlByModel.set(key, parsed)
          return parsed
        }
      }
      const fallback = rule?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
      ttlByModel.set(key, fallback)
      return fallback
    })

    const seedCache = Effect.fn("PeakPausePlugin.seedCache")(function* (sessionID: string) {
      if (cache.has(sessionID)) return cache.get(sessionID)
      if (seeded.has(sessionID)) return undefined
      const messages = yield* ctx.session.context({ sessionID: Session.ID.make(sessionID) }).pipe(Effect.option)
      if (Option.isNone(messages)) {
        seeded.add(sessionID)
        return undefined
      }
      for (let index = messages.value.length - 1; index >= 0; index--) {
        const message = messages.value[index]!
        if (message.type !== "assistant" || !message.tokens) continue
        if (message.tokens.cache.read + message.tokens.cache.write <= 0) continue
        const rule = findRule(message.model.providerID, message.model.id)
        const ttlMs = yield* resolveCacheTTL(message.model.providerID, message.model.id, rule)
        const entry = { lastUseAt: Number(message.time.completed ?? message.time.created), ttlMs }
        cache.set(sessionID, entry)
        seeded.add(sessionID)
        return entry
      }
      seeded.add(sessionID)
      return undefined
    })

    const setPaused = Effect.fn("PeakPausePlugin.setPaused")(function* (
      sessionID: string,
      pause: PauseView | undefined,
    ) {
      if (pause) pauses.set(sessionID, pause)
      else pauses.delete(sessionID)
    })

    const release = (sessionID: string) => {
      const waiter = waiters.get(sessionID)
      if (!waiter) return Effect.void
      return Deferred.succeed(waiter, undefined).pipe(Effect.asVoid)
    }

    const releaseAll = Effect.suspend(() => Effect.forEach([...waiters.keys()], release, { discard: true }))

    /** Stops this session's parked fiber. `FiberMap.remove` interrupts and awaits it. */
    const stopFiber = (sessionID: string) =>
      FiberMap.remove(fibers, sessionID).pipe(
        Effect.catchCause(warning("failed to stop a Peak Pause fiber")),
      )

    const finish = Effect.fn("PeakPausePlugin.finish")(function* (
      sessionID: string,
      waiter: Deferred.Deferred<void>,
    ) {
      if (waiters.get(sessionID) !== waiter) return
      const state = yield* readState(sessionID)
      yield* writeState(sessionID, { ...state, deferral: undefined, phase: undefined })
      waiters.delete(sessionID)
      yield* setPaused(sessionID, undefined)
      yield* emit()
      yield* Effect.logInfo("Peak Pause resumed a request", { sessionID })
    })

    const hold = Effect.fn("PeakPausePlugin.hold")(function* (
      event: { readonly sessionID: string; readonly model: { readonly providerID: string; readonly id: string } },
      action: { readonly until: number; readonly cacheSurvives: boolean; readonly cache: CacheState | undefined },
    ) {
      const waiting = waiters.get(event.sessionID)
      if (waiting) return yield* Deferred.await(waiting)

      const state = yield* readState(event.sessionID)
      const now = yield* Clock.currentTimeMillis
      const rule = findRule(event.model.providerID, event.model.id)
      const ttlMs = yield* resolveCacheTTL(event.model.providerID, event.model.id, rule)
      const label = `${event.model.providerID}/${event.model.id}`
      const deferral: Deferral = {
        providerID: event.model.providerID,
        modelID: event.model.id,
        createdAt: now,
        ttlMs,
        lastCacheUseAt: action.cache?.lastUseAt ?? now,
        cacheSurvives: action.cacheSurvives,
      }
      yield* writeState(event.sessionID, { ...state, deferral, phase: undefined, model: label })
      const waiter = yield* Deferred.make<void>()
      waiters.set(event.sessionID, waiter)
      yield* setPaused(event.sessionID, {
        sessionID: event.sessionID,
        model: label,
        until: action.until,
        cacheSurvives: action.cacheSurvives,
        phase: "held",
      })
      yield* emit()
      yield* Effect.logInfo("Peak Pause parked a request", {
        sessionID: event.sessionID,
        model: label,
        until: action.until,
        cacheSurvives: action.cacheSurvives,
      })

      const loop = Effect.gen(function* () {
        while (true) {
          const current = yield* readState(event.sessionID)
          if (!settings.enabled) return
          const time = yield* Clock.currentTimeMillis
          if (current.overrideUntil !== undefined && current.overrideUntil > time) return
          const latest = findRule(event.model.providerID, event.model.id)
          if (!latest) return
          const target = nextOffPeak(latest, new Date(time))
          if (!target) return
          const outcome = yield* Effect.raceFirst(
            Effect.sleep(Duration.millis(Math.max(1, target.getTime() - time))).pipe(Effect.as("timeout" as const)),
            Deferred.await(waiter).pipe(Effect.as("resume" as const)),
          )
          if (outcome === "resume") return
          if (!read(latest, new Date(yield* Clock.currentTimeMillis)).peak) return
        }
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isSuccess(exit)
            ? finish(event.sessionID, waiter)
            : Deferred.succeed(waiter, undefined).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    if (waiters.get(event.sessionID) === waiter) waiters.delete(event.sessionID)
                  }),
                ),
              ),
        ),
      )

      const fiber = yield* FiberMap.run(fibers, event.sessionID, loop, {
        onlyIfMissing: true,
        propagateInterruption: true,
      })
      yield* Fiber.join(fiber)
    })

    const guard = Effect.fn("PeakPausePlugin.guard")(function* (event: {
      readonly sessionID: string
      readonly model: { readonly providerID: string; readonly id: string }
      readonly kind: string
    }) {
      if (!settings.enabled) return
      if (event.kind !== "primary") return
      const live = { providerID: event.model.providerID, modelID: event.model.id }
      models.set(event.sessionID, live)
      const state = yield* readState(event.sessionID)
      const rule = findRule(event.model.providerID, event.model.id)
      const now = yield* Clock.currentTimeMillis
      const entry = yield* seedCache(event.sessionID)
      const decision = decide({
        enabled: settings.enabled,
        overrideUntil: state.overrideUntil,
        phase: state.phase,
        rule,
        cache: entry,
        now,
      })
      if (decision.action === "allow") {
        if (decision.reset && (state.phase !== undefined || state.deferral !== undefined)) {
          yield* writeState(event.sessionID, { ...state, phase: undefined, deferral: undefined })
          yield* setPaused(event.sessionID, undefined)
          yield* emit()
        }
        return
      }
      if (decision.action === "drain") {
        if (state.phase !== "drain" && rule) {
          const until = nextOffPeak(rule, new Date(now))
          yield* writeState(event.sessionID, {
            ...state,
            phase: "drain",
            deferral: undefined,
            model: modelLabel(live),
          })
          if (until) {
            yield* setPaused(event.sessionID, {
              sessionID: event.sessionID,
              model: modelLabel(live),
              until: until.getTime(),
              cacheSurvives: false,
              phase: "armed",
            })
          }
          yield* emit()
          yield* Effect.logInfo("Peak Pause will finish this turn before pausing", { sessionID: event.sessionID })
        }
        return
      }
      return yield* hold(event, decision)
    })

    const idle = Effect.fn("PeakPausePlugin.idle")(function* (sessionID: string) {
      const state = yield* readState(sessionID)
      if (state.phase !== "drain") return
      if (!settings.enabled) {
        yield* writeState(sessionID, { ...state, phase: undefined, deferral: undefined })
        yield* setPaused(sessionID, undefined)
        yield* emit()
        return
      }
      const [providerID, modelID] = state.model ? parseModel(state.model) : ["", ""]
      const rule = findRule(providerID, modelID)
      const now = yield* Clock.currentTimeMillis
      if (!rule || !read(rule, new Date(now)).peak) {
        yield* writeState(sessionID, { ...state, phase: undefined })
        yield* setPaused(sessionID, undefined)
        yield* emit()
        return
      }
      const until = nextOffPeak(rule, new Date(now))
      yield* writeState(sessionID, { ...state, phase: "armed" })
      if (until) {
        yield* setPaused(sessionID, {
          sessionID,
          model: state.model ?? "",
          until: until.getTime(),
          cacheSurvives: false,
          phase: "armed",
        })
      }
      yield* emit()
    })

    const expireArmed = Effect.fn("PeakPausePlugin.expireArmed")(function* () {
      const now = yield* Clock.currentTimeMillis
      let changed = false
      for (const [sessionID, pause] of [...pauses]) {
        if (pause.phase !== "armed") continue
        const [providerID, modelID] = parseModel(pause.model)
        const rule = findRule(providerID, modelID)
        if (!rule) continue
        const state = yield* readState(sessionID)
        if (state.phase !== "armed" && state.phase !== "drain") continue
        if (read(rule, new Date(now)).peak) {
          // A drain restored after a restart has no live turn to finish.
          if (state.phase === "drain") yield* writeState(sessionID, { ...state, phase: "armed" })
          continue
        }
        yield* writeState(sessionID, { ...state, phase: undefined })
        pauses.delete(sessionID)
        changed = true
      }
      if (changed) yield* emit()
    })

    const recover = Effect.fn("PeakPausePlugin.recover")(function* (sessionID: string, deferral: Deferral) {
      if (waiters.has(sessionID)) return
      const deadline = (yield* Clock.currentTimeMillis) + RECOVERY_LIMIT_MS
      const waiter = yield* Deferred.make<void>()
      waiters.set(sessionID, waiter)
      while (true) {
        if (!settings.enabled) break
        const now = yield* Clock.currentTimeMillis
        if (now > deadline) break
        const state = yield* readState(sessionID)
        if (state.overrideUntil !== undefined && state.overrideUntil > now) break
        const rule = findRule(deferral.providerID, deferral.modelID)
        if (!rule) {
          if (rules.length > 0) {
            yield* Effect.logWarning("Peak Pause recovery stopped: the model has no pricing rule", {
              sessionID,
              model: `${deferral.providerID}/${deferral.modelID}`,
            })
            break
          }
          const poll = yield* Effect.raceFirst(
            Effect.sleep(Duration.millis(POLL_MS)).pipe(Effect.as("timeout" as const)),
            Deferred.await(waiter).pipe(Effect.as("resume" as const)),
          )
          if (poll === "resume") break
          continue
        }
        const target = nextOffPeak(rule, new Date(now))
        if (!target) break
        const outcome = yield* Effect.raceFirst(
          Effect.sleep(Duration.millis(Math.max(1, target.getTime() - now))).pipe(Effect.as("timeout" as const)),
          Deferred.await(waiter).pipe(Effect.as("resume" as const)),
        )
        if (outcome === "resume") break
        if (!read(rule, new Date(yield* Clock.currentTimeMillis)).peak) break
      }

      let attempt = 0
      while (true) {
        const session = yield* Effect.result(
          ctx.session.get({ sessionID: Session.ID.make(sessionID) }),
        )
        if (Result.isSuccess(session)) {
          yield* ctx.session
            .synthetic({ sessionID: Session.ID.make(sessionID), text: CONTINUATION, metadata: { source: "peak-pause" } })
            .pipe(Effect.catchCause(warning("failed to continue a paused session")))
          break
        }
        if (isMissingSession(session.failure)) {
          yield* ctx.storage.remove(sessionKey(sessionID))
          waiters.delete(sessionID)
          pauses.delete(sessionID)
          yield* emit()
          return
        }
        if (attempt >= 5) break
        attempt += 1
        yield* Effect.sleep(Duration.millis(SESSION_RETRY_MS))
      }
      yield* finish(sessionID, waiter)
      yield* Effect.logInfo("Peak Pause delivered a recovery continuation", { sessionID })
    })

    const toggle = Effect.fn("PeakPausePlugin.toggle")(function* (sessionID: string | undefined) {
      if (sessionID) {
        const state = yield* readState(sessionID)
        if (state.deferral !== undefined || state.phase !== undefined) {
          const now = yield* Clock.currentTimeMillis
          const [providerID, modelID] = state.model ? parseModel(state.model) : ["", ""]
          const rule = findRule(providerID, modelID)
          const until = rule ? nextOffPeak(rule, new Date(now))?.getTime() : undefined
          yield* writeState(sessionID, {
            ...state,
            phase: undefined,
            deferral: undefined,
            overrideUntil: until ?? now + DEFAULT_CACHE_TTL_MS,
          })
          yield* setPaused(sessionID, undefined)
          yield* release(sessionID)
          yield* emit()
          return { ...snapshot(yield* Clock.currentTimeMillis), message: "Peak Pause resumed this session." }
        }
      }
      if (settings.enabled) {
        yield* writeSettings({ enabled: false })
        for (const [id, pause] of [...pauses]) {
          if (pause.phase !== "armed") continue
          const state = yield* readState(id)
          yield* writeState(id, { ...state, phase: undefined, deferral: undefined })
          pauses.delete(id)
        }
        yield* releaseAll
        yield* emit()
        return { ...snapshot(yield* Clock.currentTimeMillis), message: "Peak Pause disabled." }
      }
      yield* writeSettings({ enabled: true })
      yield* emit()
      return { ...snapshot(yield* Clock.currentTimeMillis), message: "Peak Pause enabled." }
    })

    yield* adoptCatalog()
    settings = readSettings(yield* ctx.storage.get(SETTINGS_KEY))

    const registration = yield* ctx.rpc
      .register(PeakPauseRpc, {
        status: () =>
          Effect.gen(function* () {
            return snapshot(yield* Clock.currentTimeMillis)
          }),
        toggle: (input) => toggle(readSessionID(input)),
      })
      .pipe(Effect.orDie)
    publish = registration

    yield* ctx.command
      .transform((editor) => {
        editor.add({
          name: "peak",
          description: "Resume this session, or toggle Peak Pause on or off",
          execute: ({ sessionID }) =>
            Effect.gen(function* () {
              const result = yield* toggle(sessionID)
              yield* ctx.session
                .synthetic({
                  sessionID: Session.ID.make(sessionID),
                  text: result.message,
                  resume: false,
                  metadata: { source: "peak-pause" },
                })
                .pipe(Effect.catchCause(warning("failed to report the Peak Pause command")))
            }),
        })
      })
      .pipe(Effect.orDie)

    yield* ctx.session.hook("model.request", (event) => guard(event))
    yield* ctx.session.hook("experimental.idle", (event) => idle(event.sessionID))

    yield* ctx.event
      .subscribe({
        types: ["session.step.ended", "session.deleted", "session.execution.interrupted"],
      })
      .pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            if (event.type === "session.deleted") {
              yield* stopFiber(event.data.sessionID)
              yield* release(event.data.sessionID)
              waiters.delete(event.data.sessionID)
              pauses.delete(event.data.sessionID)
              cache.delete(event.data.sessionID)
              seeded.delete(event.data.sessionID)
              models.delete(event.data.sessionID)
              yield* ctx.storage.remove(sessionKey(event.data.sessionID))
              yield* emit()
              return
            }
            if (event.type === "session.execution.interrupted") {
              // Shutdown keeps the deferral for recovery but must not leave a
              // sleeping fiber that could delete it later.
              if (event.data.reason === "shutdown") {
                yield* stopFiber(event.data.sessionID)
                waiters.delete(event.data.sessionID)
                return
              }
              yield* stopFiber(event.data.sessionID)
              yield* release(event.data.sessionID)
              waiters.delete(event.data.sessionID)
              pauses.delete(event.data.sessionID)
              const state = yield* readState(event.data.sessionID)
              yield* writeState(event.data.sessionID, { ...state, phase: undefined, deferral: undefined })
              yield* emit()
              return
            }
            if (event.data.tokens.cache.read + event.data.tokens.cache.write <= 0) return
            const model = models.get(event.data.sessionID)
            if (!model) return
            const rule = findRule(model.providerID, model.modelID)
            const ttlMs = yield* resolveCacheTTL(model.providerID, model.modelID, rule)
            cache.set(event.data.sessionID, { lastUseAt: event.created, ttlMs })
          }).pipe(Effect.catchCause(warning("Peak Pause event handling failed"))),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )

    yield* refresh().pipe(
      Effect.catchCause(warning("Peak Pause initial catalog refresh failed")),
      Effect.forkScoped({ startImmediately: true }),
    )

    yield* Effect.gen(function* () {
      let after: string | undefined
      do {
        const page = yield* ctx.storage.scan({ prefix: SESSION_PREFIX, after, limit: 100 })
        for (const entry of page.entries) {
          const sessionID = entry.key.slice(SESSION_PREFIX.length)
          const state = readSession(entry.value)
          if (!state.deferral && !state.phase) continue
          const session = yield* Effect.result(ctx.session.get({ sessionID: Session.ID.make(sessionID) }))
          if (Result.isFailure(session)) {
            if (isMissingSession(session.failure)) yield* ctx.storage.remove(entry.key)
            else yield* Effect.logWarning("cannot inspect a stored Peak Pause session", { sessionID })
            continue
          }
          const label = state.model ?? ""
          if (state.deferral) {
            const rule = findRule(state.deferral.providerID, state.deferral.modelID)
            const until = rule ? nextOffPeak(rule, new Date()) : undefined
            pauses.set(sessionID, {
              sessionID,
              model: label || `${state.deferral.providerID}/${state.deferral.modelID}`,
              until: until?.getTime() ?? 0,
              cacheSurvives: state.deferral.cacheSurvives,
              phase: "held",
            })
            yield* FiberMap.run(fibers, sessionID, recover(sessionID, state.deferral), {
              onlyIfMissing: true,
            })
          } else if (state.phase) {
            pauses.set(sessionID, {
              sessionID,
              model: label,
              until: 0,
              cacheSurvives: false,
              phase: "armed",
            })
          }
        }
        after = page.next
      } while (after !== undefined)
      yield* expireArmed()
      yield* emit()
    }).pipe(
      Effect.catchCause(warning("Peak Pause recovery scan failed")),
      Effect.forkScoped({ startImmediately: true }),
    )

    yield* Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(Duration.millis(POLL_MS))
        yield* refresh()
        yield* expireArmed()
        yield* emit()
      }
    }).pipe(
      Effect.catchCause(warning("Peak Pause refresh loop failed")),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
})

function readSessionID(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const value = (input as { sessionID?: unknown }).sessionID
  return typeof value === "string" ? value : undefined
}

export default Plugin
