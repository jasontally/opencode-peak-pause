/** Compact pause marker. Kept short because mobile title space is limited. */
export const TITLE_PREFIX = "⏸ Peak paused "

const MARKER = /^⏸ Peak paused \d{1,2}[hms](?: · )?/u

/** Up to two digits of the largest unit, then h, m, or s. */
export function formatRemaining(ms: number): string {
  if (!Number.isFinite(ms)) return "0s"
  const remaining = Math.max(0, ms)
  if (remaining >= 3_600_000) return `${Math.min(99, Math.ceil(remaining / 3_600_000))}h`
  if (remaining >= 60_000) return `${Math.min(59, Math.ceil(remaining / 60_000))}m`
  return `${Math.min(59, Math.ceil(remaining / 1_000))}s`
}

/** Removes an existing pause marker from a title. */
export function stripPauseTitle(title: string): string {
  return title.replace(MARKER, "")
}

/** Prefixes the original title with the current pause countdown. */
export function pauseTitle(title: string, ms: number): string {
  const base = stripPauseTitle(title)
  return base === "" ? `${TITLE_PREFIX}${formatRemaining(ms)}` : `${TITLE_PREFIX}${formatRemaining(ms)} · ${base}`
}
