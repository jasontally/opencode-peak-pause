# Peak Pause

[![npm version](https://img.shields.io/npm/v/opencode-peak-pause?label=npm)](https://www.npmjs.com/package/opencode-peak-pause)
[![npm downloads](https://img.shields.io/npm/dm/opencode-peak-pause?label=downloads%2Fmonth)](https://www.npmjs.com/package/opencode-peak-pause)
[![license](https://img.shields.io/npm/l/opencode-peak-pause)](https://github.com/jasontally/opencode-peak-pause/blob/main/LICENSE)

An OpenCode V2 plugin that parks model requests while a provider charges
peak-hour prices, then continues automatically at off-peak prices.

It reads [models.dev](https://models.dev) and the model's list prices. It pauses
only when the expected saving is larger than the cost of losing the prompt
cache. The default mode is `balanced`; `always` keeps the unconditional pause.
See [`docs/design-cache-aware-pause.md`](docs/design-cache-aware-pause.md).

## Behavior

1. Before each primary model request, Peak Pause reads the model's
   `cost.multipliers` from the models.dev v2 catalog.
2. On a surcharge, it compares the peak cost with the paused cost. It uses the
   exact usage of the previous step, the list prices, and a cache survival
   estimate.
3. If pausing is cheaper, it parks the request. The request is not sent and no
   provider timeout starts. At off-peak, the same request continues.
4. If sending now is cheaper, it sends now and shows a one-time "sent now to
   keep the prompt cache" notice. This is the common case on a warm session.
5. A request already in flight is never interrupted. A request parked when the
   plugin stops is resumed after restart with a synthetic continuation.

## Command

`/peak` is a server command. Every client, including the mobile app, lists it
from the server:

| Input | Action |
| --- | --- |
| `/peak` on a paused session | Resume this session until the window ends |
| `/peak` on any other session | Show status; if disabled, enable it |
| `/peak off` | Disable Peak Pause for every session |
| `/peak on` | Enable Peak Pause for every session |

Pause and resume are per session. Enable and disable are global. A bare `/peak`
never disables the plugin. If it is disabled, a bare `/peak` enables it and
shows the status. Disabling always requires the explicit `/peak off`. This is
the second-step confirmation.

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
`bun install`.

Peak Pause 0.4.0 requires OpenCode 2.6.0 or later.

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

## Modes

Set `mode` in the plugin options:

```jsonc
{
  "plugins": [
    {
      "package": "opencode-peak-pause",
      "options": { "mode": "balanced" }
    }
  ]
}
```

| Mode | Behavior |
| --- | --- |
| `balanced` (default) | Pause only when the expected saving exceeds the cache risk |
| `always` | Pause every primary request during a surcharge (0.2.x behavior) |
| `off` | Never pause |

The cache survival estimate uses the provider TTL when the model sets one. For
DeepSeek it uses a measured prior, then learns from this machine's own completed
steps. Other models with no TTL use a conservative five-minute step until the
curve learns. A pause that would lose a warm cache is skipped.

## Limits

- As of the December 2026 catalog, models.dev has time-of-day pricing for only
  about 90 provider-model entries across 25 to 30 providers. Every other model
  never pauses.
- Cache survival is an estimate. A new session or an unknown model uses a
  conservative prior. The learned curve needs 50 samples per gap bin. A cold
  first step still writes its prompt for the next request, so a low cache rate
  alone does not mark the prefix cold.
- Peak Pause never sends a keepalive request. A long peak window can still make
  a warm cache expire; the gate then treats it as cold.
- The skip notice is TUI/desktop only. Mobile shows the title only when a pause
  actually starts.
- A condition Peak Pause cannot evaluate, such as a Chinese statutory holiday,
  is never treated as peak. That fails open: no pause on a day the provider may
  be cheaper.
- Only surcharges pause a model. A discount-only entry does not pause the model
  outside its discount window.
- A request already streaming is never interrupted.
- Recovery assumes the session still exists. A deleted session drops its stored
  state.
- The pause toast and skip notice are TUI/desktop only. Mobile uses the title
  marker and the `/peak` command.

## Standards

The server part follows the core plugin standards. Deviations:

- `A2` does not apply: this package is not registered in the core
  `internal.ts` list.
- `B2`: the ID is `jasontally.model.peak-pause`, not `opencode.*`, until it
  moves into core. The ID is stable API; the move adds an alias.
- `F1` does not apply: the plugin options (`mode`, `catalogUrl`) come from
  `ctx.options`; there is no config file.
- `L2` does not apply: the core `PluginTestLayer` and `PluginHost.make` fixtures
  are not published.
- The GUI part is experimental Psychoscript JavaScript in `gui/` with a
  `plugin.toml` manifest. It runs outside the core server-plugin contract and
  requires OpenCode 2.6.0 or later.

## Develop

```sh
bun install
bun test
bun run typecheck
```
