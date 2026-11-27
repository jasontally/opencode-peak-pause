import { Effect, Option, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Multiplier, type Rule } from "./peak.js"

/** Only chat models matter for a coding session. */
export const CATALOG_URL = "https://models.dev/experimental/v2.0/api.json?type=chat"

/** The v2 catalog is about 12 MB. This cap leaves room without accepting an unbounded body. */
export const MAX_CATALOG_BYTES = 32 * 1024 * 1024

const SourceModel = Schema.Struct({
  id: Schema.String,
  cost: Schema.optional(
    Schema.Struct({
      text: Schema.optional(
        Schema.Struct({
          input: Schema.optional(Schema.Struct({ cache: Schema.optional(Schema.Json) })),
        }),
      ),
      multipliers: Schema.optional(Schema.Array(Schema.Json)),
    }),
  ),
})

const SourceProvider = Schema.Struct({
  models: Schema.Record(Schema.String, Schema.Json),
})

const decodeCatalog = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))
const decodeProvider = Schema.decodeUnknownOption(SourceProvider)
const decodeModel = Schema.decodeUnknownOption(SourceModel)
const decodeMultiplier = Schema.decodeUnknownOption(Multiplier)
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** True when a `when` tree names a UTC hour or day somewhere inside it. */
export function hasTimeCondition(when: Schema.Json): boolean {
  if (Array.isArray(when)) return when.some(hasTimeCondition)
  if (typeof when !== "object" || when === null) return false
  return Object.entries(when).some(([key, value]) => {
    if (key === "utc_hours" || key === "utc_days") return true
    return (key === "all" || key === "any" || key === "not") && hasTimeCondition(value)
  })
}

const UNIT_MS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
}

/** Parses models.dev's `5m`, `30m`, `1h`, `12h`, `1d` cache lifetimes. */
export function parseDurationMs(value: string): number | undefined {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(value)
  if (!match) return undefined
  const amount = Number(match[1])
  const unit = UNIT_MS[match[2]!]
  if (!Number.isFinite(amount) || amount <= 0 || unit === undefined) return undefined
  return amount * unit
}

/**
 * Shortest cache lifetime the catalog lists for a model. OpenCode sends one TTL
 * per request, and the catalog lists the alternatives; the shortest is the safe
 * assumption when the configuration names none.
 */
export function cacheTTL(cache: Schema.Json | undefined): number | undefined {
  if (typeof cache !== "object" || cache === null || Array.isArray(cache)) return undefined
  const write = (cache as Readonly<Record<string, Schema.Json>>)["write"]
  if (typeof write !== "object" || write === null || Array.isArray(write)) return undefined
  const values = Object.keys(write).flatMap((key) => {
    const duration = parseDurationMs(key)
    return duration === undefined ? [] : [duration]
  })
  return values.length === 0 ? undefined : Math.min(...values)
}

/**
 * Builds rules from a decoded models.dev v2 catalog body. A model with no
 * time-of-day multiplier is dropped, as are multipliers this plugin cannot use.
 */
export function extractRules(body: unknown): Rule[] {
  const catalog = decodeCatalog(body)
  if (Option.isNone(catalog)) return []
  const rules: Rule[] = []
  for (const [providerID, raw] of Object.entries(catalog.value)) {
    const provider = decodeProvider(raw)
    if (Option.isNone(provider)) continue
    for (const [key, entry] of Object.entries(provider.value.models)) {
      const model = decodeModel(entry)
      if (Option.isNone(model)) continue
      const multipliers = (model.value.cost?.multipliers ?? []).flatMap((item) => {
        const decoded = decodeMultiplier(item)
        if (Option.isNone(decoded) || !hasTimeCondition(decoded.value.when)) return []
        return [decoded.value]
      })
      if (multipliers.length === 0) continue
      rules.push({
        providerID,
        modelID: model.value.id || key,
        cacheTtlMs: cacheTTL(model.value.cost?.text?.input?.cache),
        multipliers,
      })
    }
  }
  return rules
}

export interface FetchInput {
  readonly source: string
  readonly userAgent: string
}

const readBounded = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.gen(function* () {
    const parts: Uint8Array[] = []
    let size = 0
    yield* Stream.runForEach(HttpClientResponse.stream(Effect.succeed(response)), (chunk: Uint8Array) => {
      size += chunk.length
      if (size > MAX_CATALOG_BYTES) {
        return Effect.fail(new Error(`models.dev catalog exceeds ${MAX_CATALOG_BYTES} bytes`))
      }
      parts.push(chunk)
      return Effect.void
    })
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
      bytes.set(part, offset)
      offset += part.length
    }
    return new TextDecoder().decode(bytes)
  })

/** Downloads the catalog, with a timeout, a byte cap, and schema decoding. */
export const fetchRules = Effect.fn("PeakPausePlugin.fetchRules")(function* (input: FetchInput) {
  const request = HttpClientRequest.get(input.source).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    HttpClientRequest.setHeader("user-agent", input.userAgent),
  )
  const body = yield* Effect.gen(function* () {
    const response = yield* HttpClient.execute(request)
    if (response.status < 200 || response.status >= 300) {
      return yield* Effect.fail(new Error(`models.dev catalog returned ${response.status}`))
    }
    return yield* readBounded(response)
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    // The timeout covers the body, not just the response headers.
    Effect.timeoutOrElse({
      duration: "20 seconds",
      orElse: () => Effect.fail(new Error("models.dev catalog request timed out")),
    }),
  )
  const decoded = decodeJson(body)
  if (Option.isNone(decoded)) return yield* Effect.fail(new Error("models.dev catalog is not valid JSON"))
  return extractRules(decoded.value)
})
