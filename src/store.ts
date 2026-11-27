import { Option, Schema } from "effect"

export const SESSION_PREFIX = "session:"
export const SETTINGS_KEY = "settings"

export const Phase = Schema.Literals(["drain", "armed"])
export type Phase = Schema.Schema.Type<typeof Phase>

export const Deferral = Schema.Struct({
  providerID: Schema.String,
  modelID: Schema.String,
  /** When the request was parked. */
  createdAt: Schema.Number,
  /** Cache lifetime used for this decision. */
  ttlMs: Schema.Number,
  /** Last step that read or wrote the prompt cache. */
  lastCacheUseAt: Schema.Number,
  /** True when the cache outlives the wait until off-peak. */
  cacheSurvives: Schema.Boolean,
})
export type Deferral = Schema.Schema.Type<typeof Deferral>

export const SessionState = Schema.Struct({
  /** Set after a resume to skip pauses until this instant. */
  overrideUntil: Schema.optional(Schema.Number),
  /** `drain` finishes the current turn; `armed` pauses the next request. */
  phase: Schema.optional(Phase),
  /** `provider/model` of the request that armed or parked this session. */
  model: Schema.optional(Schema.String),
  deferral: Schema.optional(Deferral),
})
export type SessionState = Schema.Schema.Type<typeof SessionState>

export const Settings = Schema.Struct({ enabled: Schema.Boolean })
export type Settings = Schema.Schema.Type<typeof Settings>

export const decodeSessionState = Schema.decodeUnknownOption(SessionState)
const decodeSettings = Schema.decodeUnknownOption(Settings)

export function readSession(value: Schema.Json | undefined): SessionState {
  const decoded = decodeSessionState(value)
  return Option.isNone(decoded) ? {} : decoded.value
}

export function readSettings(value: Schema.Json | undefined): Settings {
  const decoded = decodeSettings(value)
  return Option.isNone(decoded) ? { enabled: true } : decoded.value
}

/** JSON-safe state for storage. */
export function stateJson(state: SessionState): Schema.Json {
  return {
    ...(state.overrideUntil === undefined ? {} : { overrideUntil: state.overrideUntil }),
    ...(state.phase === undefined ? {} : { phase: state.phase }),
    ...(state.model === undefined ? {} : { model: state.model }),
    ...(state.deferral === undefined ? {} : { deferral: state.deferral }),
  }
}
