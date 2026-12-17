import { Effect, Option, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Multiplier, type Rule } from "./peak.js"

/** Only chat models matter for a coding session. */
export const CATALOG_URL = "https://models.dev/experimental/v2.0/api.json?type=chat"

/**
 * The catalog URL for one plugin instance. `catalogUrl` lets a mirror or a
 * test serve the same schema without replacing the default.
 */
export function catalogSource(options: Readonly<Record<string, unknown>>): string {
  const value = typeof options.catalogUrl === "string" ? options.catalogUrl.trim() : ""
  if (value.length === 0) return CATALOG_URL
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:" ? value : CATALOG_URL
  } catch {
    return CATALOG_URL
  }
}

/** The v2 catalog is about 12 MB. This cap leaves room without accepting an unbounded body. */
export const MAX_CATALOG_BYTES = 32 * 1024 * 1024

const SourceModel = Schema.Struct({
  id: Schema.String,
  cost: Schema.optional(
    Schema.Struct({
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
