import { Option, Schema } from "effect"
import { PRIOR_BINS, priorBounds, wilson, type Bounds, type CacheProfile } from "./cache.js"

const DAY = 24 * 60 * 60 * 1000
const HALF_LIFE_DAYS = 14

export const Curve = Schema.Struct({
  bins: Schema.Array(
    Schema.Struct({
      warm: Schema.Number,
      samples: Schema.Number,
    }),
  ),
  updatedAt: Schema.Number,
})
export type Curve = Schema.Schema.Type<typeof Curve>

const decode = Schema.decodeUnknownOption(Curve)

export function readCurve(value: unknown): Curve | undefined {
  return Option.getOrUndefined(decode(value))
}

export function emptyCurve(now: number): Curve {
  return { bins: PRIOR_BINS.map(() => ({ warm: 0, samples: 0 })), updatedAt: now }
}

/** Halves every count once per 14 days. */
export function decay(curve: Curve, now: number): Curve {
  const days = Math.max(0, now - curve.updatedAt) / DAY
  if (days < HALF_LIFE_DAYS) return curve
  const factor = Math.pow(0.5, days / HALF_LIFE_DAYS)
  return {
    bins: curve.bins.map((bin) => ({ warm: bin.warm * factor, samples: bin.samples * factor })),
    updatedAt: now,
  }
}

function binIndex(gapMs: number): number {
  const minutes = Math.max(0, gapMs) / 60_000
  const index = PRIOR_BINS.findIndex((bin) => minutes < bin.minutes)
  return index < 0 ? PRIOR_BINS.length - 1 : index
}

export function observe(curve: Curve, gapMs: number, warm: boolean, now: number): Curve {
  const decayed = decay(curve, now)
  const index = binIndex(gapMs)
  const bins = decayed.bins.map((bin, current) =>
    current === index ? { warm: bin.warm + (warm ? 1 : 0), samples: bin.samples + 1 } : bin,
  )
  return { bins, updatedAt: now }
}

export function learnedBounds(curve: Curve, gapMs: number): Bounds | undefined {
  const bin = curve.bins[binIndex(gapMs)]
  if (!bin || bin.samples < 50) return undefined
  return wilson(bin.warm, bin.samples)
}

/** The learned curve when the bin has enough data, otherwise the static prior. */
export function curveProfile(
  curve: Curve | undefined,
  now: number,
  fallback: (gapMs: number) => Bounds = priorBounds,
): CacheProfile {
  if (!curve) return { bounds: fallback, source: "prior" }
  const current = decay(curve, now)
  return {
    source: "learned",
    bounds: (gapMs) => learnedBounds(current, gapMs) ?? fallback(gapMs),
  }
}
