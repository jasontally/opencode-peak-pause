import { evaluate, type Rule } from "./peak.js"

/** One price entry from `Model.Info.cost`, in USD per million tokens. */
export interface CostEntry {
  readonly input: number
  readonly output: number
  readonly cache: { readonly read: number; readonly write: number }
  readonly tier?: { readonly type: "context"; readonly size: number }
}

export interface Price {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

export interface Bounds {
  readonly lo: number
  readonly hi: number
}

export interface Factors {
  readonly input: number
  readonly output: number
  readonly read: number
  readonly write: number
}

export interface CacheProfile {
  readonly bounds: (gapMs: number) => Bounds
  readonly source: "ttl" | "prior" | "learned"
}

export interface StepCache {
  readonly lastPrimaryAt?: number
  readonly lastStepPrompt?: number
}

const MINUTE = 60_000

/** Gap bins and the measured DeepSeek warm counts from the first 70% by time. */
export const PRIOR_BINS: ReadonlyArray<{
  readonly minutes: number
  readonly warm: number
  readonly samples: number
}> = [
  { minutes: 1, warm: 6051, samples: 6051 },
  { minutes: 5, warm: 381, samples: 389 },
  { minutes: 15, warm: 147, samples: 148 },
  { minutes: 30, warm: 78, samples: 80 },
  { minutes: 60, warm: 45, samples: 67 },
  { minutes: 120, warm: 19, samples: 46 },
  { minutes: 360, warm: 17, samples: 54 },
  { minutes: 1440, warm: 9, samples: 20 },
  { minutes: Number.POSITIVE_INFINITY, warm: 0, samples: 2 },
]

const Z = 1.96

export function wilson(warm: number, samples: number): Bounds {
  if (samples <= 0) return { lo: 0, hi: 1 }
  const p = warm / samples
  const denominator = 1 + (Z * Z) / samples
  const centre = p + (Z * Z) / (2 * samples)
  const spread = Z * Math.sqrt((p * (1 - p)) / samples + (Z * Z) / (4 * samples * samples))
  return {
    lo: Math.max(0, (centre - spread) / denominator),
    hi: Math.min(1, (centre + spread) / denominator),
  }
}

function binFor(gapMs: number) {
  const minutes = Math.max(0, gapMs) / MINUTE
  return PRIOR_BINS.find((bin) => minutes < bin.minutes) ?? PRIOR_BINS[PRIOR_BINS.length - 1]!
}

export function priorBounds(gapMs: number): Bounds {
  const bin = binFor(gapMs)
  return wilson(bin.warm, bin.samples)
}

export function ttlBounds(ttlMs: number): (gapMs: number) => Bounds {
  return (gapMs: number) => (gapMs < Math.max(0, ttlMs - MINUTE) ? { lo: 1, hi: 1 } : { lo: 0, hi: 0 })
}

export function stepBounds(stepMs: number): (gapMs: number) => Bounds {
  return (gapMs: number) => (gapMs < stepMs ? { lo: 1, hi: 1 } : { lo: 0, hi: 0 })
}

/** Accepts the `CacheTTL` form, for example `5m`, `90s`, or `1h`. */
export function parseTtl(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(value)
  if (!match) return undefined
  const amount = Number(match[1])
  const unit = match[2]
  const scale = unit === "ms" ? 1 : unit === "s" ? 1_000 : unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000
  return amount * scale
}

/**
 * The same price entry OpenCode would use for this prompt size. The last tier
 * at or below the prompt wins.
 */
export function priceAt(cost: readonly CostEntry[] | undefined, prompt: number): Price | undefined {
  if (!cost || cost.length === 0) return undefined
  let selected = cost[0]!
  for (const entry of cost) {
    if (entry.tier?.type === "context" && prompt > entry.tier.size) selected = entry
  }
  return {
    input: selected.input,
    output: selected.output,
    cacheRead: selected.cache.read,
    cacheWrite: selected.cache.write,
  }
}

/** The factor for one price path. A number at any level applies to its subtree. */
export function factorAt(factor: unknown, path: readonly string[]): number {
  let node = factor
  for (const key of path) {
    if (typeof node === "number") return node
    if (typeof node !== "object" || node === null) return 1
    node = (node as Record<string, unknown>)[key]
  }
  return typeof node === "number" ? node : 1
}

const PATHS = {
  input: ["text", "input", "price"],
  output: ["text", "output", "price"],
  read: ["text", "input", "cache", "read"],
  write: ["text", "input", "cache", "write"],
} as const

/** The largest factor per path among the multipliers active at `now`. */
export function activeFactors(rule: Rule, now: number): Factors | undefined {
  const at = new Date(now)
  const result: { input: number; output: number; read: number; write: number } = {
    input: 1,
    output: 1,
    read: 1,
    write: 1,
  }
  for (const multiplier of rule.multipliers) {
    if (evaluate(multiplier.when, at) !== true) continue
    result.input = Math.max(result.input, factorAt(multiplier.factor, PATHS.input))
    result.output = Math.max(result.output, factorAt(multiplier.factor, PATHS.output))
    result.read = Math.max(result.read, factorAt(multiplier.factor, PATHS.read))
    result.write = Math.max(result.write, factorAt(multiplier.factor, PATHS.write))
  }
  return result.input > 1 || result.output > 1 || result.read > 1 || result.write > 1 ? result : undefined
}

const OFF: Factors = { input: 1, output: 1, read: 1, write: 1 }

function warmInput(price: Price, factor: Factors, prefix: number, suffix: number, writePrice: number): number {
  return (
    factor.read * prefix * price.cacheRead +
    factor.input * suffix * price.input +
    (writePrice > 0 ? factor.write * suffix * writePrice : 0)
  )
}

function coldInput(
  price: Price,
  factor: Factors,
  prefix: number,
  suffix: number,
  writePrice: number,
): number {
  return writePrice > 0
    ? factor.write * prefix * writePrice + factor.input * suffix * price.input
    : factor.input * (prefix + suffix) * price.input
}

function expectedInput(
  price: Price,
  factor: Factors,
  prefix: number,
  suffix: number,
  warm: number,
  writePrice: number,
): number {
  return (
    warm * warmInput(price, factor, prefix, suffix, writePrice) +
    (1 - warm) * coldInput(price, factor, prefix, suffix, writePrice)
  )
}

export interface GateInput {
  readonly cost: readonly CostEntry[]
  readonly peak: Factors
  readonly prefix: number
  readonly p0: number
  readonly p1: number
  readonly writePrice: number
}

export interface GateResult {
  readonly hold: boolean
  readonly gain: number
  readonly peakCost: number
  readonly pauseCost: number
}

/**
 * Compare the peak and paused expected costs at the previous prompt size and a
 * conservative upper size. Output is excluded, so the gain is a lower bound.
 */
export function gate(input: GateInput): GateResult {
  const prefix = Math.max(0, input.prefix)
  const sizes = prefix === 0 ? [4096] : [prefix, 2 * prefix + 4096]
  let hold = true
  let gain = 0
  let peakCost = 0
  let pauseCost = 0
  for (const size of sizes) {
    const price = priceAt(input.cost, size)
    if (!price) return { hold: false, gain: 0, peakCost: 0, pauseCost: 0 }
    const suffix = Math.max(0, size - prefix)
    const peak = expectedInput(price, input.peak, prefix, suffix, input.p0, input.writePrice)
    const pause = expectedInput(price, OFF, prefix, suffix, input.p1, input.writePrice)
    const margin = Math.max(0.0001, 0.25 * peak)
    gain = peak - pause
    peakCost = peak
    pauseCost = pause
    if (!(gain > margin)) hold = false
  }
  return { hold, gain, peakCost, pauseCost }
}

/** A profile for a model with no learned curve. */
export function defaultProfile(input: {
  readonly providerID: string
  readonly modelID: string
  readonly ttl?: unknown
}): CacheProfile {
  const ttl = parseTtl(input.ttl)
  if (ttl !== undefined) return { bounds: ttlBounds(ttl), source: "ttl" }
  if (input.providerID === "opencode-go" && /^deepseek/i.test(input.modelID)) {
    return { bounds: priorBounds, source: "prior" }
  }
  return { bounds: stepBounds(5 * MINUTE), source: "prior" }
}
