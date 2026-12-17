const plugin = require("@opencode/plugin")
const lib = require("./lib")

module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Composer = ctx.GetService("Composer")
  const Toast = ctx.GetService("Toast")
  const I18n = ctx.GetService("I18n")

  const untilLabel = (ms) => `${I18n.Date(ms, "time")} ${I18n.Date(ms, "timeZone")}`
  const toastText = (pause) => lib.pauseToast(pause, untilLabel)

  const pauses = {}
  let seeded = false
  let sawEvent = false
  let pill

  const directoryFor = (sessionID) => {
    if (sessionID) {
      const session = Sessions.Get(sessionID)
      if (session && typeof session.directory === "string" && session.directory !== "") return session.directory
    }
    const directory = Composer.Directory()
    return typeof directory === "string" && directory !== "" ? directory : undefined
  }

  const rpc = async (method, input, sessionID) => {
    const directory = directoryFor(sessionID)
    const res =
      directory === undefined
        ? await Server.RpcAsync(lib.RPC_ID, method, input)
        : await Server.RpcAsync(lib.RPC_ID, method, input, { directory })
    if (!res.ok) {
      const body = res.json
      const message =
        body && typeof body === "object" && typeof body.message === "string"
          ? body.message
          : res.error || res.text || `Peak Pause RPC failed (${res.status}).`
      throw { message }
    }
    const body = res.json
    return body && typeof body === "object" && "output" in body ? body.output : body
  }

  const toggle = async (sessionID) => {
    try {
      const result = lib.parseToggleResult(await rpc("toggle", sessionID ? { sessionID } : {}, sessionID))
      Toast.Show({
        title: I18n.T("title"),
        description: result ? result.message : "Peak Pause changed.",
        variant: "success",
        duration: 8,
      })
    } catch (error) {
      Toast.Show({
        title: I18n.T("title"),
        description: lib.errorMessage(error, "Peak Pause command failed."),
        variant: "error",
        duration: 10,
      })
    }
  }

  const resume = async (sessionID) => {
    if (!pauses[sessionID]) return
    await toggle(sessionID)
  }

  const apply = (snapshot, announce) => {
    const previous = { ...pauses }
    for (const key of Object.keys(pauses)) delete pauses[key]
    for (const pause of snapshot.pauses) pauses[pause.sessionID] = pause
    if (pill) pill.Refresh()
    if (!announce) return
    for (const pause of snapshot.pauses) {
      if (previous[pause.sessionID]) continue
      Toast.Show({
        title: I18n.T("title"),
        description: toastText(pause),
        duration: 15,
        actions: [
          {
            label: I18n.T("resume"),
            run: () => {
              void resume(pause.sessionID)
            },
          },
        ],
      })
    }
  }

  Server.OnEvent(`rpc.${lib.RPC_ID}.`).Connect((event) => {
    if (event.type === lib.CHANGED_EVENT) {
      const snapshot = lib.parseSnapshot(event.data)
      if (!snapshot) return
      apply(snapshot, seeded)
      sawEvent = true
      seeded = true
      return
    }
    if (event.type !== lib.NOTICE_EVENT) return
    if (!lib.parseNotice(event.data)) return
    Toast.Show({
      title: I18n.T("title"),
      description: lib.cacheSkipMessage,
      duration: 6,
    })
  })

  rpc("status", {})
    .then((value) => {
      if (sawEvent) return
      const snapshot = lib.parseSnapshot(value)
      if (snapshot) apply(snapshot, false)
      seeded = true
    })
    .catch(() => {
      if (!sawEvent) seeded = true
    })

  pill = ctx.AddComposerPill({
    id: "pause",
    show: (props) => {
      const pause = pauses[props.sessionId]
      if (!pause) return undefined
      return {
        label: I18n.T("paused"),
        tone: "warning",
        title: toastText(pause),
      }
    },
    run: (props) => {
      void resume(props.sessionId)
    },
  })

  ctx.AddCommand({
    id: "status",
    title: I18n.T("command"),
    description: I18n.T("commandDescription"),
    run: () => toggle(Sessions.Routed()?.id),
  })
})
