import {
  activeFactors,
  gate,
  priceAt,
  type CacheProfile,
  type CostEntry,
  type StepCache,
} from "./cache.js"
import { nextOffPeak, read, type Rule } from "./peak.js"

export type Mode = "balanced" | "always" | "off"

export type Decision =
  | {
      readonly action: "allow"
      readonly reason: string
      readonly gain: number
    }
  | {
      readonly action: "hold"
      readonly until: number
      readonly reason: string
      readonly gain: number
      readonly peakCost: number
      readonly pauseCost: number
    }

export interface Input {
  readonly mode: Mode
  readonly enabled: boolean
  readonly overrideUntil: number | undefined
  readonly rule: Rule | undefined
  readonly now: number
  readonly cost: readonly CostEntry[] | undefined
  readonly profile: CacheProfile | undefined
  readonly state: StepCache | undefined
  readonly fresh: boolean
  readonly sessionUnknown?: boolean
}

const allow = (reason: string, gain = 0): Decision => ({ action: "allow", reason, gain })

/**
 * Decide at the next primary request. `always` keeps the 0.2.2 behavior;
 * `balanced` compares the peak cost with the paused cost, including the chance
 * that the prompt cache dies during the wait.
 */
export function decide(input: Input): Decision {
  if (!input.enabled) return allow("disabled")
  if (input.overrideUntil !== undefined && input.overrideUntil > input.now) return allow("override")
  if (!input.rule) return allow("no-rule")
  if (!read(input.rule, new Date(input.now)).peak) return allow("off-peak")
  const until = nextOffPeak(input.rule, new Date(input.now))
  if (!until) return allow("no-end")

  if (input.mode === "off") return allow("mode-off")
  if (input.mode === "balanced" && input.sessionUnknown) return allow("session-unknown")
  if (input.mode === "always") {
    return {
      action: "hold",
      until: until.getTime(),
      reason: "always",
      gain: 0,
      peakCost: 0,
      pauseCost: 0,
    }
  }

  if (!input.fresh) return allow("cache-unknown")
  if (!input.cost || !input.profile) return allow("no-prices")
  if (input.cost.every((entry) => entry.input === 0 && entry.output === 0 && entry.cache.read === 0)) {
    return allow("free")
  }
  const peak = activeFactors(input.rule, input.now)
  if (!peak) return allow("no-surcharge")

  const prefix = input.state?.lastStepPrompt ?? 0
  const last = input.state?.lastPrimaryAt
  const p0 = last === undefined ? 0 : input.profile.bounds(input.now - last).hi
  const p1 = last === undefined ? 0 : input.profile.bounds(until.getTime() - last).lo
  const writePrice = priceAt(input.cost, prefix)?.cacheWrite ?? 0
  const result = gate({ cost: input.cost, peak, prefix, p0, p1, writePrice })
  if (result.hold) {
    return {
      action: "hold",
      until: until.getTime(),
      reason: "cache-safe",
      gain: result.gain,
      peakCost: result.peakCost,
      pauseCost: result.pauseCost,
    }
  }
  return allow(result.gain === 0 ? "no-gain" : "cache-risk", result.gain)
}
