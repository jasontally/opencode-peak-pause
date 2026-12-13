/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { cacheSkipMessage, pauseFooter, pauseToast } from "./copy.js"
import { PLUGIN_ID } from "./id.js"
import { createSignal } from "solid-js"
import { parseNotice, parseSnapshot, parseToggleResult, PeakPauseRpc, type PauseView, type Snapshot } from "./rpc.js"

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
        context.ui.toast.show({
          title: "Peak Pause",
          message: pauseToast(pause),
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

    const unsubscribeNotice = client.events.on("notice", (event) => {
      const notice = parseNotice(event.data)
      if (!notice) return
      context.ui.toast.show({
        title: "Peak Pause",
        message: cacheSkipMessage,
        variant: "info",
        duration: 6_000,
        sessionID: notice.sessionID,
      })
    })

    const unregister = context.ui.slot({
      append: "prompt.footer.status",
      render: ({ sessionID }) => {
        const pause = sessionID ? pauses()[sessionID] : undefined
        if (!pause) return null
        return <text fg={context.theme.text.muted}>{pauseFooter(pause)}</text>
      },
    })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: `${PLUGIN_ID}.command`,
          title: "Peak Pause",
          description: "Resume this session, enable if off, or show status. Use /peak off to disable.",
          palette: true,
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
      unsubscribeNotice()
      unregister()
    }
  },
})
