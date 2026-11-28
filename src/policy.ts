import { nextOffPeak, read, type Rule } from "./peak.js"
import type { Phase } from "./store.js"

/** Fixed cache lifetime assumption. models.dev has no reliable lifetime for the peak-priced models. */
export const CACHE_WINDOW_MS = 5 * 60_000

export interface CacheState {
  /** Last step that read or wrote the prompt cache. */
  readonly lastUseAt: number
}

export type Decision =
  | { readonly action: "allow"; readonly reset: boolean }
  | { readonly action: "drain" }
  | {
      readonly action: "hold"
      readonly until: number
      readonly cacheSurvives: boolean
      readonly cache: CacheState | undefined
    }

export interface Input {
  readonly enabled: boolean
  readonly overrideUntil: number | undefined
  readonly phase: Phase | undefined
  readonly rule: Rule | undefined
  readonly cache: CacheState | undefined
  readonly now: number
}

/**
 * Decides one model request.
 *
 * - No surcharge, disabled, overridden, or no rule: allow.
 * - No cache, or a cache that is already gone: park now. There is nothing left
 *   to protect, so the next request pays peak prices for nothing.
 * - Cache outlives the wait until off-peak: park now and keep it warm.
 * - Cache dies before off-peak: drain. The current turn reaches its idle
 *   boundary, including a turn that just started, and the next prompt parks.
 *   Interrupting a live provider call would not save the cache and would lose
 *   work already in progress.
 */
export function decide(input: Input): Decision {
  if (!input.enabled) return { action: "allow", reset: true }
  if (input.overrideUntil !== undefined && input.overrideUntil > input.now) {
    return { action: "allow", reset: true }
  }
  if (!input.rule) return { action: "allow", reset: true }
  if (!read(input.rule, new Date(input.now)).peak) return { action: "allow", reset: true }

  const until = nextOffPeak(input.rule, new Date(input.now))
  if (!until) return { action: "allow", reset: true }

  if (input.phase === "drain") return { action: "allow", reset: false }

  const wait = until.getTime() - input.now
  const cache = input.cache
  const remaining = cache === undefined ? 0 : CACHE_WINDOW_MS - (input.now - cache.lastUseAt)
  const survives = cache !== undefined && remaining >= wait

  if (input.phase === "armed") {
    return { action: "hold", until: until.getTime(), cacheSurvives: survives, cache }
  }
  if (cache === undefined || remaining <= 0) {
    return { action: "hold", until: until.getTime(), cacheSurvives: false, cache }
  }
  if (survives) {
    return { action: "hold", until: until.getTime(), cacheSurvives: true, cache }
  }
  return { action: "drain" }
}
