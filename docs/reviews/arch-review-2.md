# Architecture review 2

Date: 2026-11-27
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5#low`)
Scope: Effect rewrite with `model.request` hold, KV recovery, RPC, TUI, and GUI.
Verdict: **block** at review time. No blocker or high finding ships open.

## High

| # | File:line | Finding | Fix |
| --- | --- | --- | --- |
| H1 | `src/index.ts:255,463` | `releaseAll` captured an empty key list at setup, so global disable released nothing. | `releaseAll` now uses `Effect.suspend` and builds the key list at run time. Test: `test/plugin.test.ts` "global disable releases a parked request". |
| H2 | `src/index.ts:300-321,491-521` | Fibers were not tracked per session. A deleted or interrupted session could still wake and write state or send a continuation. | Holds and recoveries run in a `FiberMap` keyed by session. `session.deleted` and user interruption call `FiberMap.remove`, which interrupts and awaits the fiber before storage is cleared. Tests cover deletion and the abort exit. |
| H3 | `src/catalog.ts:142-156` | The timeout covered headers only; a stalled body blocked recovery and the refresh loop. | One `timeoutOrElse` now wraps the request, status check, and bounded body read. Test: "times out a stalled response body". The recovery scan no longer awaits the initial refresh. |
| H4 | `test/` | No tests for the hold lifecycle, cleanup, RPC, or UIs. | Added `test/plugin.test.ts` with a fake host, `TestClock`, parked-request release, deletion interruption, and the RPC id/status. UI behavior remains type-checked and built, not unit-tested. |

## Medium

| # | File:line | Finding | Fix |
| --- | --- | --- | --- |
| M1 | `src/index.ts:316,424` | A duplicate hold overwrote the waiter; `finish` deleted the wrong one. | A hold joins an existing waiter. `finish` checks waiter identity before writing or deleting. |
| M2 | `src/policy.ts:35,52` | The comment said a fresh prompt never starts a peak request, but the code drains it. | The comment now states the approved rule: a turn with a doomed cache reaches idle, then the next prompt parks. |
| M3 | `src/policy.ts:62` | An expired cache parked without an explanation. | Comment and README state: with no cache left, park immediately. |
| M4 | `src/index.ts:541` | A transient `session.get` failure deleted stored state. | `Effect.result` plus `isMissingSession`; only a typed or textual not-found removes state. Other errors keep it and log. |
| M5 | `src/index.ts:559`; `src/tui.tsx`; `src/gui.tsx` | A restored `armed` pause had no model, so the UI showed the wrong deadline. | `SessionState.model` is persisted with `drain` and `armed` and restored by the scan. |
| M6 | `src/index.ts:154,576` | Armed pauses did not clear when the window ended. | `expireArmed` runs at startup and every refresh tick. |
| M7 | UI | Every removed pause showed "off-peak reached", including manual resume and global disable. | Removed the inferred resume toast. The toggle result toast and the status strip are the feedback. |
| M8 | UI/RPC | Outputs were cast with `as unknown as`. | `SnapshotSchema` and `ToggleResultSchema` are Effect schemas; `parseSnapshot` and `parseToggleResult` decode. |
| M9 | `src/gui.tsx` | `ctx.add` cleanups were discarded. | Both cleanups are kept and returned with the event unsubscribe. |
| M10 | all | The ID was repeated and the B2 deviation was undocumented. | `src/id.ts` holds `PLUGIN_ID`; README lists the B2 deviation. |
| M11 | `src/plan.ts` | Dead file from the v0.1 design. | Deleted. |
| M12 | `src/store.ts` | `protection: "off"` was never set. | Removed. Per-session resume is an override; global enable is separate. |
| M13 | `src/index.ts:472` | RPC was registered before settings loaded. | Settings and the catalog cache load before registration. |
| M14 | `docs/reviews/` | No record for the rewrite. | This file. |

## Low

- `snapshot` uses `Clock`; `emit` skips an unchanged snapshot.
- Cache TTL is cached per provider/model until the catalog refreshes.
- A model with no rule stops recovery instead of polling for eight days.
- Corrupt stored state now logs a warning before defaulting.
- A dead refresh loop is documented; there is no restart supervisor.
- `B3` on small helpers is partial: the main setup uses a named `Effect.fn`.
- `K2` remains a documented deviation: no compare-and-set for pause state.
- The GUI bundle is rebuilt in this change.

## Follow-up

A third review covers the fixed code before release.
