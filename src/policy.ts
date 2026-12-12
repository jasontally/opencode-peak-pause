import { nextOffPeak, read, type Rule } from "./peak.js"

export type Decision =
  | { readonly action: "allow" }
  | { readonly action: "hold"; readonly until: number }

export interface Input {
  readonly enabled: boolean
  readonly overrideUntil: number | undefined
  readonly rule: Rule | undefined
  readonly now: number
}

/**
 * During a surcharge, park at the next model request. A request already in
 * flight is never interrupted. There is no cache-aware drain.
 */
export function decide(input: Input): Decision {
  if (!input.enabled) return { action: "allow" }
  if (input.overrideUntil !== undefined && input.overrideUntil > input.now) {
    return { action: "allow" }
  }
  if (!input.rule) return { action: "allow" }
  if (!read(input.rule, new Date(input.now)).peak) return { action: "allow" }
  const until = nextOffPeak(input.rule, new Date(input.now))
  if (!until) return { action: "allow" }
  return { action: "hold", until: until.getTime() }
}
