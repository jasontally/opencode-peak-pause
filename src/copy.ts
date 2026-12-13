import type { PauseView } from "./rpc.js"

export function formatUntil(until: number, timeZone?: string): string {
  if (until <= 0) return "off-peak"
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(new Date(until))
}

export function pauseToast(pause: PauseView, timeZone?: string): string {
  return `Peak pricing for ${pause.model}. Paused until ${formatUntil(pause.until, timeZone)}. Run /peak to resume this session.`
}

export function pauseFooter(pause: PauseView, timeZone?: string): string {
  return `Peak Pause until ${formatUntil(pause.until, timeZone)} · /peak`
}

/** One notice per peak window when the cost gate sends now to keep the cache. */
export const cacheSkipMessage = "Sent now to keep the prompt cache."
