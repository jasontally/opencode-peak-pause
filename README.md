# Peak Pause

An OpenCode V2 plugin that parks model requests while a provider charges
peak-hour prices, then continues automatically at off-peak prices.

It reads [models.dev](https://models.dev) only. There is no configuration file,
no holiday calendar, and no schedule to maintain. See
[`docs/research-models-dev.md`](docs/research-models-dev.md).

## Behavior

1. Before each primary model request, Peak Pause reads the model's
   `cost.multipliers` from the models.dev v2 catalog.
2. If a surcharge applies (`factor > 1`), it compares the wait until off-peak
   with a fixed five-minute cache window.
3. The cache outlives the wait, or there is no cache to protect: park the
   request. The request is not sent and no provider timeout starts. At
   off-peak, the same request continues.
4. The cache dies before off-peak: let the current turn reach its idle
   boundary, then park the next prompt. This never interrupts a model call.
5. A request parked when the plugin stops is resumed after restart with a
   synthetic continuation at the tail of the session, so the old prefix stays
   cacheable.

The cache window is fixed at five minutes. Cache age still comes from the last
step that read or wrote the prompt cache. The plugin does not read model or
provider TTL settings, and it does not join other catalogs for a lifetime.
models.dev has no reliable lifetime for the peak-priced models, so a fixed
conservative value is the simplest correct choice. See the research note.

## Command

`/peak` is a server command. Every client, including the mobile app, lists it
from the server. It takes no arguments:

| State | Action |
| --- | --- |
| This session is paused | Resume this session until the window ends |
| Peak Pause is enabled | Disable Peak Pause for every session |
| Peak Pause is disabled | Enable Peak Pause |

Pause and resume are per session. Enable and disable are global. On a session
that is not paused, `/peak` therefore disables Peak Pause for every session;
the next `/peak` enables it again. This is the only path to the disabled state.

While paused, the session title becomes
`⏸ Peak paused 4h · <original title>`. It counts down in hours, then minutes,
then seconds. The marker is restored on resume. It is not part of the model
context. This is the only pause indicator the mobile client can show. Normal
plugin unload restores it through a finalizer; a hard process kill can leave it
until the plugin starts again and refreshes or restores it.

The TUI shows a 15-second toast when a pause starts, a persistent
`prompt.footer.status` line while paused, and a success toast on resume. The
desktop GUI shows the same toast with a **Resume** button and a persistent
composer pill. The server command adds a short synthetic notice to the session,
so the mobile app shows the result without starting a model turn.

If `/peak` is missing on a client, reload the config or restart that client. The
desktop **Settings > Extensions > Plugins** switch turns off only the desktop UI;
to unload the server plugin, prefix its ID with `-` in `plugins`.

No configuration is required. Optional plugin options are not read.

## Install

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/home/me/opencode-peak-pause"
    }
  ]
}
```

Publish as one package with `./`, `./rpc`, `./tui`, and `./gui-experimental`.
Build the GUI bundle with `bun run build:gui` before loading a local checkout.

Remove or disable `opencode-offpeak` while testing this plugin. Both park model
requests, so installing both gives duplicate holds and duplicate notifications.

## Limits

- models.dev has time-of-day pricing for 74 provider-model entries across 23
  providers. Every other model never pauses.
- A condition Peak Pause cannot evaluate, such as a Chinese statutory holiday,
  is never treated as peak. That fails open: no pause on a day the provider
  may be cheaper.
- Only surcharges pause a model. A discount-only entry does not pause the model
  outside its discount window.
- A request already streaming is never interrupted. The pause applies at the
  next request boundary.
- Recovery assumes the session still exists. A deleted session drops its
  stored state.
- A global disable releases every parked request. A restart recovery that is
  still waiting also continues then.
- A user cancel, supersede, or inactivity interruption clears the pause and
  does not continue the turn. Only a server shutdown leaves a deferral for
  restart recovery.
- A second concurrent primary request for the same session joins the parked
  request. A request that arrives while the parked fiber is finishing can run
  without parking; that needs concurrent primary requests in one session.

## Standards

The server part follows the core plugin standards in
`docs/core-plugins/standards.md` of the OpenCode repository. Deviations:

- `A2` does not apply: this package is not registered in
  `packages/core/src/plugin/internal.ts` until it moves into core.
- `F1` does not apply: an external package receives `ctx.options`, not
  `Config.Service`.
- `L2` does not apply: the core `PluginTestLayer` and `PluginHost.make` fixtures
  are not published.
- `B2`: the ID is `jasontally.model.peak-pause`, not `opencode.*`, until the
  plugin moves into core. The ID is stable API; the move adds an alias.
- `K2`: pause transitions are serialized per session by one `FiberMap` fiber,
  but a `/peak` toggle runs in the RPC fiber. There is no compare-and-set, so a
  toggle and a window release can race. The last write wins. The state is a
  single user's pause flag, so the cost is a repeated toggle, not lost work.
- The GUI part is experimental and ships as a prebuilt CommonJS bundle.

## Develop

```sh
bun install
bun test
bun run typecheck
bun run build:gui
```

Layout:

- `src/peak.ts` — models.dev condition evaluator and next off-peak time.
- `src/catalog.ts` — HTTP fetch, bounded body, schema decode, rule extraction.
- `src/policy.ts` — pure pause, drain, or allow decision.
- `src/store.ts` — plugin storage schemas.
- `src/index.ts` — model.request hold, KV recovery, RPC, events.
- `src/tui.tsx`, `src/gui.tsx` — toast and status strip.
- `src/title.ts` — compact pause countdown for the session title.
