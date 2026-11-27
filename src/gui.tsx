import { ComposerPill, Command, Plugin } from "@opencode/plugin/gui"
import { createStore, reconcile } from "solid-js/store"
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
  i18n: {
    en: {
      title: "Peak Pause",
      command: "Peak Pause",
      commandDescription: "Resume this session, or turn Peak Pause on or off",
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
        const cache = pause.cacheSurvives ? "The prompt cache stays warm." : "The prompt cache will expire."
        ctx.toast.show({
          title: ctx.t("title"),
          description: `Peak pricing for ${pause.model}. Paused until ${formatUntil(pause.until)}. ${cache}`,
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

    const removePill = ctx.add(ComposerPill, {
      id: "pause",
      show: (input) => {
        const pause = pauses[input.session.id]
        if (!pause) return undefined
        return {
          label: ctx.t("paused"),
          tone: "warning",
          title: `Peak pause until ${formatUntil(pause.until)}`,
          run: () => void toggle(input.session.id),
        }
      },
    })

    const removeCommand = ctx.add(
      Command,
      (): Command => ({
        id: "toggle",
        title: ctx.t("command"),
        description: ctx.t("commandDescription"),
        slash: { name: "peak" },
        run: () => {
          void toggle(ctx.sessions.current()?.id)
        },
      }),
    )

    return () => {
      unsubscribe()
      removePill()
      removeCommand()
    }
  },
})
