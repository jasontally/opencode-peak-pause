import { ComposerPill, Command, Plugin } from "@opencode/plugin/gui"
import { createStore, reconcile } from "solid-js/store"
import { cacheSkipMessage, pauseToast } from "./copy.js"
import { parseNotice, parseSnapshot, parseToggleResult, PeakPauseRpc, type PauseView, type Snapshot } from "./rpc.js"

export default Plugin.define({
  i18n: {
    en: {
      title: "Peak Pause",
      command: "Peak Pause",
      commandDescription: "Resume this session, enable if off, or show status. Use /peak off to disable.",
      resume: "Resume",
      paused: "Peak pause",
    },
  },
  setup(ctx) {
    const [pauses, setPauses] = createStore<Record<string, PauseView>>({})
    let seeded = false

    const client = () => ctx.client.rpc(PeakPauseRpc)

    const toggle = async (sessionID?: string) => {
      try {
        const result = parseToggleResult(await client().toggle(sessionID ? { sessionID } : {}))
        ctx.toast.show({
          title: ctx.t("title"),
          description: result?.message ?? "Peak Pause changed.",
          variant: "success",
          duration: 8_000,
        })
      } catch (error) {
        ctx.toast.show({
          title: ctx.t("title"),
          description: error instanceof Error ? error.message : "Peak Pause command failed.",
          variant: "error",
          duration: 10_000,
        })
      }
    }

    const apply = (snapshot: Snapshot, announce: boolean) => {
      const next: Record<string, PauseView> = {}
      for (const pause of snapshot.pauses) next[pause.sessionID] = pause
      const previous = { ...pauses }
      setPauses(reconcile(next))
      if (!announce) return
      for (const pause of snapshot.pauses) {
        if (previous[pause.sessionID]) continue
        ctx.toast.show({
          title: ctx.t("title"),
          description: pauseToast(pause),
          duration: 15_000,
          actions: [{ label: ctx.t("resume"), run: () => void toggle(pause.sessionID) }],
        })
      }
    }

    void client()
      .status({})
      .then((value) => {
        const snapshot = parseSnapshot(value)
        if (snapshot) apply(snapshot, seeded)
        seeded = true
      })
      .catch(() => {
        seeded = true
      })

    const unsubscribe = client().events.on("changed", (event) => {
      const snapshot = parseSnapshot(event.data)
      if (snapshot) apply(snapshot, true)
    })

    const unsubscribeNotice = client().events.on("notice", (event) => {
      if (!parseNotice(event.data)) return
      ctx.toast.show({
        title: ctx.t("title"),
        description: cacheSkipMessage,
        duration: 6_000,
      })
    })

    const removePill = ctx.add(ComposerPill, {
      id: "pause",
      show: (input) => {
        const pause = pauses[input.session.id]
        if (!pause) return undefined
        return {
          label: ctx.t("paused"),
          tone: "warning",
          title: pauseToast(pause),
          run: () => void toggle(input.session.id),
        }
      },
    })

    const removeCommand = ctx.add(
      Command,
      (): Command => ({
        id: "status",
        title: ctx.t("command"),
        description: ctx.t("commandDescription"),
        run: () => {
          void toggle(ctx.sessions.current()?.id)
        },
      }),
    )

    return () => {
      unsubscribe()
      unsubscribeNotice()
      removePill()
      removeCommand()
    }
  },
})
