import { Plugin } from "@opencode/plugin/tui"
import { PLUGIN_ID } from "./id.js"
import { createSignal } from "solid-js"
import { parseSnapshot, parseToggleResult, PeakPauseRpc, type PauseView, type Snapshot } from "./rpc.js"

const formatUntil = (until: number) => {
  if (until <= 0) return "off-peak"
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(until))
}

export default Plugin.define({
  id: PLUGIN_ID,
  setup(context) {
    const [pauses, setPauses] = createSignal<Record<string, PauseView>>({})
    const client = context.client.rpc(PeakPauseRpc)
    let seeded = false

    const apply = (snapshot: Snapshot, announce: boolean) => {
      const next: Record<string, PauseView> = {}
      for (const pause of snapshot.pauses) next[pause.sessionID] = pause
      const previous = pauses()
      setPauses(next)
      if (!announce) return
      for (const pause of snapshot.pauses) {
        if (previous[pause.sessionID]) continue
        const cache = pause.cacheSurvives ? "The prompt cache stays warm." : "The prompt cache will expire."
        context.ui.toast.show({
          title: "Peak Pause",
          message: `Peak pricing for ${pause.model}. Paused until ${formatUntil(pause.until)}. ${cache} Run /peak to resume this session.`,
          variant: "info",
          duration: 15_000,
          sessionID: pause.sessionID,
        })
      }
    }

    void client
      .status({})
      .then((value) => {
        const snapshot = parseSnapshot(value)
        if (snapshot) apply(snapshot, seeded)
        seeded = true
      })
      .catch(() => {
        seeded = true
      })

    const unsubscribe = client.events.on("changed", (event) => {
      const snapshot = parseSnapshot(event.data)
      if (snapshot) apply(snapshot, true)
    })

    const unregister = context.ui.slot({
      append: "prompt.footer.status",
      render: ({ sessionID }) => {
        const pause = sessionID ? pauses()[sessionID] : undefined
        if (!pause) return null
        return <text fg={context.theme.text.muted}>Peak Pause until {formatUntil(pause.until)} · /peak</text>
      },
    })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: `${PLUGIN_ID}.command`,
          title: "Peak Pause",
          description: "Resume this session, or turn Peak Pause on or off",
          slash: { name: "peak" },
          run: async () => {
            const route = context.ui.router.current()
            const sessionID = route?.type === "session" ? route.sessionID : undefined
            try {
              const result = parseToggleResult(await client.toggle(sessionID ? { sessionID } : {}))
              context.ui.toast.show({
                title: "Peak Pause",
                message: result?.message ?? "Peak Pause changed.",
                variant: "success",
                duration: 8_000,
              })
            } catch (error) {
              context.ui.toast.show({
                title: "Peak Pause",
                message: error instanceof Error ? error.message : "Peak Pause command failed.",
                variant: "error",
                duration: 10_000,
              })
            }
          },
        },
      ],
    }))

    return () => {
      unsubscribe()
      unregister()
    }
  },
})
