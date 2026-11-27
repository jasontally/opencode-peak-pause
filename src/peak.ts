import { Schema } from "effect"

/**
 * One models.dev `cost.multipliers[]` entry. `when` is kept as raw JSON because
 * models.dev adds condition keys over time; this module evaluates only the keys
 * it understands.
 */
export interface Multiplier extends Schema.Schema.Type<typeof Multiplier> {}
export const Multiplier = Schema.Struct({
  when: Schema.Record(Schema.String, Schema.Json),
  factor: Schema.Json,
})

/** A time-of-day pricing rule for one provider model. */
export interface Rule extends Schema.Schema.Type<typeof Rule> {}
export const Rule = Schema.Struct({
  providerID: Schema.String,
  modelID: Schema.String,
  /** Shortest cache lifetime the catalog lists for this model, when it lists one. */
  cacheTtlMs: Schema.optional(Schema.Number),
  multipliers: Schema.Array(Multiplier),
})

/** Minutes in eight days: covers every weekly schedule with one minute of slack. */
const NEXT_CHANGE_LIMIT = 8 * 24 * 60

/**
 * First minute at or after `at` when this rule does not charge a surcharge.
 * Undefined when the rule never leaves peak inside the scan limit.
 */
export function nextOffPeak(rule: Rule, at: Date): Date | undefined {
  if (!read(rule, at).peak) return at
  const start = new Date(Math.floor(at.getTime() / 60_000) * 60_000)
  for (let minute = 1; minute <= NEXT_CHANGE_LIMIT; minute++) {
    const next = new Date(start.getTime() + minute * 60_000)
    if (!read(rule, next).peak) return next
  }
  return undefined
}

type Conditions = Readonly<Record<string, Schema.Json>>

/**
 * Three-valued condition result. `unknown` means the schedule uses a condition
 * this plugin cannot compute, such as a holiday calendar or a region.
 */
export type Truth = true | false | "unknown"

const isRecord = (value: unknown): value is Conditions =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const

const pad = (value: number) => String(value).padStart(2, "0")

/** Current UTC time as `HH:MM`, the format models.dev uses for `utc_hours`. */
export function utcHour(at: Date): string {
  return `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`
}

/** Current UTC day name, the format models.dev uses for `utc_days`. */
export function utcDay(at: Date): string {
  return DAYS[at.getUTCDay()]!
}

function and(results: readonly Truth[]): Truth {
  if (results.includes(false)) return false
  if (results.includes("unknown")) return "unknown"
  return true
}

function or(results: readonly Truth[]): Truth {
  if (results.includes(true)) return true
  if (results.includes("unknown")) return "unknown"
  return false
}

function negate(result: Truth): Truth {
  return result === "unknown" ? "unknown" : !result
}

/**
 * Compares one value with a leaf condition. Every operator present must hold.
 * A condition with no recognized operator is `unknown`, never a match.
 */
function test(actual: string, condition: Conditions): Truth {
  const bound = (key: string) => {
    const value = condition[key]
    if (value === undefined) return undefined
    return typeof value === "string" ? value : null
  }
  const lower = condition["gt"] !== undefined ? bound("gt") : bound("gte")
  const upper = condition["lt"] !== undefined ? bound("lt") : bound("lte")
  const lowerKey = condition["gt"] !== undefined ? "gt" : "gte"
  const upperKey = condition["lt"] !== undefined ? "lt" : "lte"

  // A window with its lower bound above its upper bound crosses midnight,
  // for example 22:00-02:00. Match either side of the wrap.
  if (typeof lower === "string" && typeof upper === "string" && lower > upper && HOUR.test(lower) && HOUR.test(upper)) {
    const afterLower = lowerKey === "gt" ? actual > lower : actual >= lower
    const beforeUpper = upperKey === "lt" ? actual < upper : actual <= upper
    return afterLower || beforeUpper
  }

  let stated = false
  const equals = condition["equals"]
  if (equals !== undefined) {
    stated = true
    if (equals !== actual) return false
  }
  const inside = condition["in"]
  if (inside !== undefined) {
    stated = true
    if (!Array.isArray(inside)) return "unknown"
    if (!inside.includes(actual)) return false
  }
  for (const [key, held] of [
    ["gt", (left: string, right: string) => left > right],
    ["gte", (left: string, right: string) => left >= right],
    ["lt", (left: string, right: string) => left < right],
    ["lte", (left: string, right: string) => left <= right],
  ] as const) {
    const value = condition[key]
    if (value === undefined) continue
    stated = true
    if (typeof value !== "string") return "unknown"
    if (!held(actual, value)) return false
  }
  return stated ? true : "unknown"
}

/** Evaluates a models.dev `when` tree at one instant. */
export function evaluate(when: Schema.Json, at: Date): Truth {
  if (!isRecord(when)) return "unknown"
  const results: Truth[] = []
  for (const [key, value] of Object.entries(when)) {
    if (value === undefined) continue
    switch (key) {
      case "utc_hours": {
        const hour = utcHour(at)
        results.push(isRecord(value) && HOUR.test(hour) ? test(hour, value) : "unknown")
        break
      }
      case "utc_days":
        results.push(isRecord(value) ? test(utcDay(at), value) : "unknown")
        break
      case "all":
        results.push(Array.isArray(value) ? and(value.map((entry) => evaluate(entry, at))) : "unknown")
        break
      case "any":
        results.push(Array.isArray(value) ? or(value.map((entry) => evaluate(entry, at))) : "unknown")
        break
      case "not":
        results.push(isRecord(value) ? negate(evaluate(value, at)) : "unknown")
        break
      default:
        results.push("unknown")
    }
  }
  return and(results)
}

/**
 * True only when the whole condition definitely holds. `unknown` is reported as
 * false so the plugin never pauses on a schedule it cannot compute.
 */
export function matches(when: Schema.Json, at: Date): boolean {
  return evaluate(when, at) === true
}

function largestFactor(factor: Schema.Json): number | undefined {
  if (typeof factor === "number") return factor
  if (!isRecord(factor)) return undefined
  let largest: number | undefined
  for (const value of Object.values(factor)) {
    const next = largestFactor(value)
    if (next !== undefined) largest = largest === undefined ? next : Math.max(largest, next)
  }
  return largest
}

/**
 * Largest numeric leaf in a models.dev `factor`. 1 when it names no price.
 * A mixed factor (input 0.5, output 2) reports 2.
 */
export function factorOf(factor: Schema.Json): number {
  return largestFactor(factor) ?? 1
}

export interface Reading {
  /** True while a surcharge multiplier (`factor > 1`) definitely applies. */
  readonly peak: boolean
  /** Price multiplier in effect at this instant. 1 when no multiplier applies. */
  readonly factor: number
}

/** Reads the price multiplier for one rule at one instant. */
export function read(rule: Rule, at: Date): Reading {
  let factor = 1
  for (const multiplier of rule.multipliers) {
    if (evaluate(multiplier.when, at) === true) factor = Math.max(factor, factorOf(multiplier.factor))
  }
  return { peak: factor > 1, factor }
}
