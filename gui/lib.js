const RPC_ID = "jasontally.model.peak-pause"
const CHANGED_EVENT = `rpc.${RPC_ID}.changed`
const NOTICE_EVENT = `rpc.${RPC_ID}.notice`
const cacheSkipMessage = "Sent now to keep the prompt cache."

function parseSnapshot(value) {
  if (!value || typeof value !== "object" || typeof value.enabled !== "boolean" || !Array.isArray(value.pauses)) {
    return undefined
  }
  const pauses = value.pauses.filter(
    (pause) =>
      pause &&
      typeof pause === "object" &&
      typeof pause.sessionID === "string" &&
      typeof pause.model === "string" &&
      typeof pause.until === "number",
  )
  if (pauses.length !== value.pauses.length) return undefined
  return { enabled: value.enabled, pauses }
}

function parseToggleResult(value) {
  const snapshot = parseSnapshot(value)
  if (!snapshot || typeof value.message !== "string") return undefined
  return { ...snapshot, message: value.message }
}

function parseNotice(value) {
  if (!value || typeof value !== "object" || typeof value.sessionID !== "string" || typeof value.reason !== "string") {
    return undefined
  }
  return { sessionID: value.sessionID, reason: value.reason }
}

function formatUntil(until, timeZone) {
  if (until <= 0) return "off-peak"
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(new Date(until))
}

function pauseToast(pause, timeZone) {
  return `Peak pricing for ${pause.model}. Paused until ${formatUntil(pause.until, timeZone)}. Run /peak to resume this session.`
}

module.exports = {
  RPC_ID,
  CHANGED_EVENT,
  NOTICE_EVENT,
  cacheSkipMessage,
  parseSnapshot,
  parseToggleResult,
  parseNotice,
  pauseToast,
}
