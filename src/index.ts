import { define } from "@opencode/plugin/effect/plugin"
import type { RpcRegistration } from "@opencode/plugin/effect/rpc"
import { Session } from "@opencode/schema/session"
import { Cause, Clock, Deferred, Duration, Effect, Exit, Fiber, FiberMap, Option, Result, Schema, Semaphore, Stream } from "effect"
import { catalogSource, CATALOG_URL, fetchRules } from "./catalog.js"
import { defaultProfile, priceAt, PRIOR_BINS, type CostEntry } from "./cache.js"
import { curveProfile, emptyCurve, observe, readCurve, type Curve } from "./curve.js"
import { PLUGIN_ID } from "./id.js"
import { decide, type Mode } from "./policy.js"
import { nextOffPeak, read, Rule } from "./peak.js"
import { PeakPauseRpc, type PauseView, type Snapshot } from "./rpc.js"
import { pauseTitle, stripPauseTitle } from "./title.js"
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

interface LiveState {
  lastPrimaryAt?: number
  lastPrimaryModel?: string
  lastStepPrompt?: number
  lastStepCacheRate?: number
  requestSeq: number
  stepSeq: number
  requestGeneration: number
  generation: number
  pendingGap?: number
  cold: boolean
}

const CATALOG_KEY = "catalog"
const catalogKey = (source: string) => (source === CATALOG_URL ? CATALOG_KEY : `catalog:${source}`)
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000
const RESUME_FALLBACK_MS = 5 * 60 * 1000
const RETRY_MS = 5 * 60 * 1000
const POLL_MS = 5 * 60 * 1000
const RECOVERY_LIMIT_MS = 8 * 24 * 60 * 60 * 1000
const SESSION_RETRY_MS = 30_000
const CURVE_PREFIX = "curve:"
const NOTICE_REASON = "cache-risk"

const CatalogCache = Schema.Struct({ at: Schema.Number, rules: Schema.Array(Rule) })
const decodeCatalogCache = Schema.decodeUnknownOption(CatalogCache)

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

const parseModel = (label: string): [string, string] => {
  const index = label.indexOf("/")
  return index < 0 ? [label, ""] : [label.slice(0, index), label.slice(index + 1)]
}

export const Plugin = define({
  id: PLUGIN_ID,
  effect: Effect.fn("PeakPausePlugin")(function* (ctx) {
    const source = catalogSource(ctx.options)
    const sourceKey = catalogKey(source)
    const mode = parseMode(ctx.options.mode)
    let settings: Settings = readSettings(undefined)
    let rules: readonly Rule[] = []
    let fetchedAt = 0
    let attemptedAt = 0
    let publish: Emitter | undefined
    let lastSnapshot = ""
    const waiters = new Map<string, Deferred.Deferred<void>>()
    const pauses = new Map<string, PauseView>()
    const fibers = yield* FiberMap.make<string>()
    const titleLock = yield* Semaphore.make(1)
    const stepStates = new Map<string, LiveState>()
    const curves = new Map<string, Curve>()
    const noticeKeys = new Set<string>()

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

    const liveState = (sessionID: string): LiveState => {
      const current = stepStates.get(sessionID)
      if (current) return current
      const next: LiveState = {
        requestSeq: 0,
        stepSeq: 0,
        requestGeneration: 0,
        generation: 0,
        cold: false,
      }
      stepStates.set(sessionID, next)
      return next
    }

    const resetLive = (state: LiveState) => {
      state.generation += 1
      state.requestSeq = 0
      state.stepSeq = 0
      state.lastPrimaryAt = undefined
      state.lastPrimaryModel = undefined
      state.lastStepPrompt = undefined
      state.lastStepCacheRate = undefined
      state.pendingGap = undefined
      state.cold = true
    }

    const curveKey = (model: string) => CURVE_PREFIX + model

    const loadCurve = Effect.fn("PeakPausePlugin.loadCurve")(function* (model: string, now: number) {
      const cached = curves.get(model)
      if (cached) return cached
      const raw = yield* ctx.storage.get(curveKey(model))
      const stored = readCurve(raw)
      if (raw !== undefined && (stored === undefined || stored.bins.length !== PRIOR_BINS.length)) {
        yield* Effect.logWarning("discarding a corrupt Peak Pause cache curve", { model })
      }
      const curve =
        stored !== undefined && stored.bins.length === PRIOR_BINS.length ? stored : emptyCurve(now)
      curves.set(model, curve)
      return curve
    })

    const modelEntry = Effect.fn("PeakPausePlugin.modelEntry")(function* (providerID: string, modelID: string) {
      const listed = yield* ctx.model.list().pipe(Effect.option)
      if (Option.isNone(listed)) return undefined
      return listed.value.data.find((entry) => entry.providerID === providerID && entry.modelID === modelID)
    })

    const profileFor = Effect.fn("PeakPausePlugin.profileFor")(function* (
      providerID: string,
      modelID: string,
      ttl: unknown,
      now: number,
    ) {
      const fallback = defaultProfile({ providerID, modelID, ttl })
      if (fallback.source === "ttl") return fallback
      const model = `${providerID}/${modelID}`
      const curve = yield* loadCurve(model, now)
      return curve.bins.some((bin) => bin.samples >= 50) ? curveProfile(curve, now, fallback.bounds) : fallback
    })

    const notifyCacheSkip = Effect.fn("PeakPausePlugin.notifyCacheSkip")(function* (
      sessionID: string,
      rule: Rule,
      now: number,
    ) {
      const until = nextOffPeak(rule, new Date(now))?.getTime()
      if (until === undefined) return
      const key = `${sessionID}:${until}`
      if (noticeKeys.has(key)) return
      noticeKeys.add(key)
      if (!publish) return
      yield* publish.events
        .emit("notice", { sessionID, reason: NOTICE_REASON })
        .pipe(Effect.catchCause(warning("failed to publish a Peak Pause notice")))
    })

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
      const cached = decodeCatalogCache(yield* ctx.storage.get(sourceKey))
      if (Option.isSome(cached) && cached.value.at > fetchedAt) {
        rules = cached.value.rules
        fetchedAt = cached.value.at
      }
    })

    const refresh = Effect.fn("PeakPausePlugin.refresh")(function* () {
      const now = yield* Clock.currentTimeMillis
      if (now - fetchedAt < CATALOG_TTL_MS) return
      if (now - attemptedAt < RETRY_MS) return
      attemptedAt = now
      const next = yield* fetchRules({ source, userAgent }).pipe(Effect.result)
      if (Result.isFailure(next)) {
        yield* Effect.logWarning("cannot refresh the models.dev catalog; keeping the previous rules", {
          cause: next.failure,
        })
        return
      }
      if (next.success.length === 0) {
        yield* Effect.logWarning("models.dev returned no peak rules; keeping the previous rules")
        return
      }
      rules = next.success
      fetchedAt = now
      yield* ctx.storage
        .set(sourceKey, { at: fetchedAt, rules })
        .pipe(Effect.catchCause(warning("failed to cache the models.dev catalog")))
    })

    const applyPauseTitle = Effect.fn("PeakPausePlugin.applyPauseTitle")(function* (
      sessionID: string,
      until: number,
    ) {
      yield* titleLock.withPermits(1)(
        Effect.gen(function* () {
          if (!pauses.has(sessionID)) return
          const session = yield* ctx.session.get({ sessionID: Session.ID.make(sessionID) }).pipe(Effect.option)
          if (Option.isNone(session)) return
          const current = session.value.title ?? ""
          const next = pauseTitle(current, until - (yield* Clock.currentTimeMillis))
          if (next === current) return
          yield* ctx.session
            .update({ sessionID: Session.ID.make(sessionID), title: next })
            .pipe(Effect.catchCause(warning("failed to update the Peak Pause title")))
        }),
      )
    })

    const restorePauseTitle = Effect.fn("PeakPausePlugin.restorePauseTitle")(function* (sessionID: string) {
      yield* titleLock.withPermits(1)(
        Effect.gen(function* () {
          const session = yield* ctx.session.get({ sessionID: Session.ID.make(sessionID) }).pipe(Effect.option)
          if (Option.isNone(session)) return
          const current = session.value.title ?? ""
          const next = stripPauseTitle(current)
          if (next === current) return
          yield* ctx.session
            .update({ sessionID: Session.ID.make(sessionID), title: next })
            .pipe(Effect.catchCause(warning("failed to restore the Peak Pause title")))
        }),
      )
    })

    const setPaused = Effect.fn("PeakPausePlugin.setPaused")(function* (
      sessionID: string,
      pause: PauseView | undefined,
    ) {
      if (pause) {
        pauses.set(sessionID, pause)
        if (pause.until > (yield* Clock.currentTimeMillis)) yield* applyPauseTitle(sessionID, pause.until)
        return
      }
      pauses.delete(sessionID)
      yield* restorePauseTitle(sessionID)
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
      yield* writeState(sessionID, { ...state, deferral: undefined })
      waiters.delete(sessionID)
      yield* setPaused(sessionID, undefined)
      yield* emit()
      yield* Effect.logInfo("Peak Pause resumed a request", { sessionID })
    })

    const hold = Effect.fn("PeakPausePlugin.hold")(function* (
      event: { readonly sessionID: string; readonly model: { readonly providerID: string; readonly id: string } },
      action: { readonly until: number },
    ) {
      const waiting = waiters.get(event.sessionID)
      if (waiting) return yield* Deferred.await(waiting)

      const state = yield* readState(event.sessionID)
      const now = yield* Clock.currentTimeMillis
      const label = `${event.model.providerID}/${event.model.id}`
      const deferral: Deferral = {
        providerID: event.model.providerID,
        modelID: event.model.id,
        createdAt: now,
      }
      yield* writeState(event.sessionID, { ...state, deferral, model: label })
      const waiter = yield* Deferred.make<void>()
      waiters.set(event.sessionID, waiter)
      yield* setPaused(event.sessionID, { sessionID: event.sessionID, model: label, until: action.until })
      yield* emit()
      yield* Effect.logInfo("Peak Pause parked a request", {
        sessionID: event.sessionID,
        model: label,
        until: action.until,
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
          const activePause = pauses.get(event.sessionID)
          if (activePause && activePause.until !== target.getTime()) {
            yield* setPaused(event.sessionID, { ...activePause, until: target.getTime() })
          }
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
      const now = yield* Clock.currentTimeMillis
      const label = `${event.model.providerID}/${event.model.id}`
      const state = yield* readState(event.sessionID)
      const session = yield* ctx.session
        .get({ sessionID: Session.ID.make(event.sessionID) })
        .pipe(Effect.result)
      const sessionUnknown = Result.isFailure(session)
      const tokens = Result.isSuccess(session) ? session.success.tokens : undefined
      const hasTokens =
        tokens !== undefined &&
        tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write > 0
      const live = liveState(event.sessionID)
      const switched = live.lastPrimaryModel !== undefined && live.lastPrimaryModel !== label
      if (switched) resetLive(live)
      const stale = live.stepSeq < live.requestSeq
      const hasStep = live.lastStepPrompt !== undefined
      const fresh = (switched || live.cold) ? true : hasStep ? !stale : !hasTokens
      // A request with no step event (cancel, interruption) must not push the
      // counters permanently apart. Realign before starting this request.
      if (stale) live.stepSeq = live.requestSeq
      const previousAt = live.lastPrimaryAt
      const previousPrompt = live.lastStepPrompt
      live.cold = false
      live.lastPrimaryModel = label
      live.requestSeq += 1
      live.requestGeneration = live.generation

      const rule = findRule(event.model.providerID, event.model.id)
      const model = yield* modelEntry(event.model.providerID, event.model.id)
      const profile = model
        ? yield* profileFor(event.model.providerID, event.model.id, model.settings?.cache?.ttl, now)
        : undefined
      const decision = decide({
        mode,
        enabled: settings.enabled,
        overrideUntil: state.overrideUntil,
        rule,
        now,
        cost: model?.cost as readonly CostEntry[] | undefined,
        profile,
        state: { lastPrimaryAt: previousAt, lastStepPrompt: previousPrompt },
        fresh,
        sessionUnknown,
      })
      if (decision.action === "allow") {
        live.lastPrimaryAt = now
        live.pendingGap = previousAt === undefined ? undefined : now - previousAt
        if (state.deferral !== undefined) {
          yield* writeState(event.sessionID, { ...state, deferral: undefined })
          yield* setPaused(event.sessionID, undefined)
          yield* emit()
        }
        if (decision.reason === NOTICE_REASON && rule && mode === "balanced") {
          yield* notifyCacheSkip(event.sessionID, rule, now)
        }
        return
      }
      yield* hold(event, decision)
      const resumed = yield* Clock.currentTimeMillis
      live.lastPrimaryAt = resumed
      live.pendingGap = previousAt === undefined ? undefined : resumed - previousAt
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
        if (!nextOffPeak(rule, new Date(yield* Clock.currentTimeMillis))) break
      }

      let attempt = 0
      while (true) {
        const session = yield* Effect.result(ctx.session.get({ sessionID: Session.ID.make(sessionID) }))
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

    const toggle = Effect.fn("PeakPausePlugin.toggle")(function* (
      sessionID: string | undefined,
      action?: "on" | "off",
    ) {
      if (action === "off") {
        if (!settings.enabled) {
          return { ...snapshot(yield* Clock.currentTimeMillis), message: "Peak Pause is already disabled." }
        }
        yield* writeSettings({ enabled: false })
        yield* releaseAll
        yield* emit()
        return { ...snapshot(yield* Clock.currentTimeMillis), message: "Peak Pause disabled." }
      }
      if (action === "on") {
        if (settings.enabled) {
          return { ...snapshot(yield* Clock.currentTimeMillis), message: "Peak Pause is already enabled." }
        }
        yield* writeSettings({ enabled: true })
        yield* emit()
        return { ...snapshot(yield* Clock.currentTimeMillis), message: "Peak Pause enabled." }
      }
      if (sessionID) {
        const state = yield* readState(sessionID)
        if (state.deferral !== undefined) {
          const now = yield* Clock.currentTimeMillis
          const [providerID, modelID] = state.model ? parseModel(state.model) : ["", ""]
          const rule = findRule(providerID, modelID)
          const until = rule ? nextOffPeak(rule, new Date(now))?.getTime() : undefined
          yield* writeState(sessionID, {
            ...state,
            deferral: undefined,
            overrideUntil: until ?? now + RESUME_FALLBACK_MS,
          })
          yield* setPaused(sessionID, undefined)
          yield* release(sessionID)
          yield* emit()
          return { ...snapshot(yield* Clock.currentTimeMillis), message: "Peak Pause resumed this session." }
        }
      }
      if (!settings.enabled) {
        yield* writeSettings({ enabled: true })
        yield* emit()
        return {
          ...snapshot(yield* Clock.currentTimeMillis),
          message: "Peak Pause was disabled and is now enabled. Run /peak off to disable it.",
        }
      }
      return {
        ...snapshot(yield* Clock.currentTimeMillis),
        message: "Peak Pause is enabled. Run /peak off to disable it.",
      }
    })

    yield* adoptCatalog()
    settings = readSettings(yield* ctx.storage.get(SETTINGS_KEY))

    const registration = yield* ctx.rpc
      .register(PeakPauseRpc, {
        status: () =>
          Effect.gen(function* () {
            return snapshot(yield* Clock.currentTimeMillis)
          }),
        toggle: (input) => toggle(readSessionID(input), readAction(input)),
      })
      .pipe(Effect.orDie)
    publish = registration

    yield* ctx.command
      .transform((editor) => {
        editor.add({
          name: "peak",
          description: "Resume this session, or show status. Use /peak off to disable.",
          execute: ({ sessionID, prompt }) =>
            Effect.gen(function* () {
              const argument = prompt.text.trim().toLowerCase()
              const action =
                argument === "off" ? "off" : argument === "on" ? "on" : argument === "" ? undefined : "invalid"
              if (action === "invalid") {
                yield* ctx.session
                  .synthetic({
                    sessionID: Session.ID.make(sessionID),
                    text: "Usage: /peak, /peak off, or /peak on.",
                    resume: false,
                    metadata: { source: "peak-pause" },
                  })
                  .pipe(Effect.catchCause(warning("failed to report the Peak Pause command")))
                return
              }
              const result = yield* toggle(sessionID, action)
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

    yield* ctx.event
      .subscribe({
        types: [
          "session.step.ended",
          "session.step.failed",
          "session.compaction.started",
          "session.compaction.ended",
        ],
      })
      .pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            const sessionID = event.data.sessionID
            const live = liveState(sessionID)
            if (event.type === "session.step.failed") {
              if (live.requestGeneration === live.generation) {
                live.stepSeq += 1
                live.lastStepPrompt = undefined
                live.lastStepCacheRate = undefined
                live.pendingGap = undefined
              }
              return
            }
            if (event.type !== "session.step.ended") {
              resetLive(live)
              return
            }
            if (live.requestGeneration !== live.generation) return
            const tokens = event.data.tokens
            const prompt = tokens.input + tokens.cache.read + tokens.cache.write
            live.stepSeq += 1
            live.lastStepPrompt = prompt
            live.lastStepCacheRate = prompt > 0 ? tokens.cache.read / prompt : 0
            const model = live.lastPrimaryModel
            const gap = live.pendingGap
            live.pendingGap = undefined
            if (model !== undefined && gap !== undefined && prompt > 0) {
              const now = yield* Clock.currentTimeMillis
              const curve = yield* loadCurve(model, now)
              const next = observe(curve, gap, live.lastStepCacheRate >= 0.1, now)
              curves.set(model, next)
              yield* ctx.storage
                .set(curveKey(model), next)
                .pipe(Effect.catchCause(warning("failed to store a Peak Pause cache curve")))
            }
          }).pipe(Effect.catchCause(warning("Peak Pause step handling failed"))),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )

    yield* ctx.event
      .subscribe({
        types: ["session.deleted", "session.execution.interrupted"],
      })
      .pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            if (event.type === "session.deleted") {
              yield* stopFiber(event.data.sessionID)
              yield* release(event.data.sessionID)
              waiters.delete(event.data.sessionID)
              pauses.delete(event.data.sessionID)
              stepStates.delete(event.data.sessionID)
              for (const key of noticeKeys) if (key.startsWith(`${event.data.sessionID}:`)) noticeKeys.delete(key)
              yield* ctx.storage.remove(sessionKey(event.data.sessionID))
              yield* emit()
              return
            }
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
            stepStates.delete(event.data.sessionID)
            for (const key of noticeKeys) if (key.startsWith(`${event.data.sessionID}:`)) noticeKeys.delete(key)
            yield* setPaused(event.data.sessionID, undefined)
            const state = yield* readState(event.data.sessionID)
            yield* writeState(event.data.sessionID, { ...state, deferral: undefined })
            yield* emit()
          }).pipe(Effect.catchCause(warning("Peak Pause event handling failed"))),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )

    yield* Effect.gen(function* () {
      yield* refresh()
      let after: string | undefined
      do {
        const page = yield* ctx.storage.scan({ prefix: SESSION_PREFIX, after, limit: 100 })
        for (const entry of page.entries) {
          const sessionID = entry.key.slice(SESSION_PREFIX.length)
          const state = readSession(entry.value)
          if (!state.deferral) continue
          const session = yield* Effect.result(ctx.session.get({ sessionID: Session.ID.make(sessionID) }))
          if (Result.isFailure(session)) {
            if (isMissingSession(session.failure)) yield* ctx.storage.remove(entry.key)
            else yield* Effect.logWarning("cannot inspect a stored Peak Pause session", { sessionID })
            continue
          }
          const label = state.model ?? `${state.deferral.providerID}/${state.deferral.modelID}`
          const rule = findRule(state.deferral.providerID, state.deferral.modelID)
          const until = rule ? nextOffPeak(rule, new Date()) : undefined
          yield* setPaused(sessionID, {
            sessionID,
            model: label,
            until: until?.getTime() ?? 0,
          })
          yield* FiberMap.run(fibers, sessionID, recover(sessionID, state.deferral), {
            onlyIfMissing: true,
          })
        }
        after = page.next
      } while (after !== undefined)
      yield* emit()
    }).pipe(
      Effect.catchCause(warning("Peak Pause recovery scan failed")),
      Effect.forkScoped({ startImmediately: true }),
    )

    yield* Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(Duration.millis(POLL_MS))
        yield* refresh()
        yield* emit()
      }
    }).pipe(
      Effect.catchCause(warning("Peak Pause refresh loop failed")),
      Effect.forkScoped({ startImmediately: true }),
    )

    const titles = Effect.fn("PeakPausePlugin.titles")(function* () {
      while (true) {
        yield* Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          let delay = 60_000
          for (const [id, pause] of pauses) {
            const remaining = pause.until - now
            if (remaining <= 0) continue
            yield* applyPauseTitle(id, pause.until)
            if (remaining <= 60_000) delay = 1_000
          }
          yield* Effect.sleep(Duration.millis(delay))
        }).pipe(
          Effect.catchCause((cause) =>
            warning("Peak Pause title loop failed")(cause).pipe(Effect.andThen(Effect.sleep(Duration.seconds(60)))),
          ),
        )
      }
    })
    yield* titles().pipe(Effect.forkScoped({ startImmediately: true }))

    // Removing or reloading the plugin must not leave a paused title behind.
    yield* Effect.addFinalizer(() =>
      Effect.forEach([...pauses.keys()], restorePauseTitle, { discard: true }).pipe(
        Effect.catchCause(warning("failed to restore pause titles on unload")),
      ),
    )
  }),
})

function readAction(input: unknown): "on" | "off" | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const value = (input as { action?: unknown }).action
  return value === "on" || value === "off" ? value : undefined
}

function parseMode(value: unknown): Mode {
  return value === "always" || value === "off" ? value : "balanced"
}

function readSessionID(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const value = (input as { sessionID?: unknown }).sessionID
  return typeof value === "string" ? value : undefined
}

export default Plugin
