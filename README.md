# Peak Pause

[![npm version](https://img.shields.io/npm/v/opencode-peak-pause?label=npm)](https://www.npmjs.com/package/opencode-peak-pause)
[![npm downloads](https://img.shields.io/npm/dm/opencode-peak-pause?label=downloads%2Fmonth)](https://www.npmjs.com/package/opencode-peak-pause)
[![license](https://img.shields.io/npm/l/opencode-peak-pause)](https://github.com/jasontally/opencode-peak-pause/blob/main/LICENSE)

An OpenCode V2 plugin that parks model requests while a provider charges
peak-hour prices, then continues automatically at off-peak prices.

It reads [models.dev](https://models.dev) only. There is no configuration file,
no holiday calendar, and no schedule to maintain. See
[`docs/research-models-dev.md`](docs/research-models-dev.md).

## Behavior

1. Before each primary model request, Peak Pause reads the model's
   `cost.multipliers` from the models.dev v2 catalog.
2. If a surcharge applies (`factor > 1`), it parks the request. The request is
   not sent and no provider timeout starts. At off-peak, the same request
   continues.
3. A request already in flight is never interrupted. The pause applies at the
   next request boundary. There is no cache check, no drain, and no delay after
   the peak window starts.
4. A request parked when the plugin stops is resumed after restart with a
   synthetic continuation at the tail of the session.

## Command

`/peak` is a server command. Every client, including the mobile app, lists it
from the server. It takes no arguments:

| State | Action |
| --- | --- |
| This session is paused | Resume this session until the window ends |
| Peak Pause is enabled | Disable Peak Pause for every session |
| Peak Pause is disabled | Enable Peak Pause |

Pause and resume are per session. Enable and disable are global. On a session
that is not paused, `/peak` disables Peak Pause for every session; the next
`/peak` enables it again.

While paused, the session title becomes `⏸ 4h · <original title>`. It counts
down in hours, then minutes, then seconds. The marker is restored on resume and
does not enter the model context. This is the only pause indicator the mobile
client can show. Normal plugin unload restores it through a finalizer; a hard
process kill can leave it until the plugin starts again.

The TUI shows a 15-second toast, a persistent `prompt.footer.status` line while
paused, and a success toast on resume. The desktop GUI shows the same toast with
a **Resume** button and a persistent composer pill. The server command adds a
short synthetic notice to the session, so mobile shows the result without
starting a model turn.

If `/peak` is missing on a client, reload the config or restart that client. The
desktop **Settings > Extensions > Plugins** switch turns off only the desktop UI;
to unload the server plugin, prefix its ID with `-` in `plugins`.

## Install

From npm, after publishing:

```sh
opencode plugin add opencode-peak-pause
```

From GitHub:

```sh
opencode plugin add github:jasontally/opencode-peak-pause#main
```

From a local checkout, add its absolute path to `plugins` and run
`bun install && bun run build:gui`.

### Catalog override

Peak Pause reads `https://models.dev/experimental/v2.0/api.json` by default.
For a mirror or a test, set the `catalogUrl` option:

```jsonc
{
  "plugins": [
    {
      "package": "opencode-peak-pause",
      "options": { "catalogUrl": "https://example.com/api.json" }
    }
  ]
}
```

The override uses its own cache entry, so it cannot read rules cached from the
default catalog.

## Limits

- models.dev has time-of-day pricing for only about 90 provider-model entries
  across 25 to 30 providers. Every other model never pauses.
- A condition Peak Pause cannot evaluate, such as a Chinese statutory holiday,
  is never treated as peak. That fails open: no pause on a day the provider may
  be cheaper.
- Only surcharges pause a model. A discount-only entry does not pause the model
  outside its discount window.
- A request already streaming is never interrupted.
- Recovery assumes the session still exists. A deleted session drops its stored
  state.
- The 15-second toasts are TUI/desktop only. Mobile uses the title marker and
  the `/peak` command.

## Standards

The server part follows the core plugin standards. Deviations:

- `A2` does not apply: this package is not registered in the core
  `internal.ts` list.
- `B2`: the ID is `jasontally.model.peak-pause`, not `opencode.*`, until it
  moves into core. The ID is stable API; the move adds an alias.
- `F1` does not apply: the plugin reads no config by design.
- `L2` does not apply: the core `PluginTestLayer` and `PluginHost.make` fixtures
  are not published.
- The GUI part is experimental and ships as a prebuilt CommonJS bundle.

## Develop

```sh
bun install
bun test
bun run typecheck
bun run build:gui
```
