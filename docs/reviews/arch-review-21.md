# Architecture review 21

Date: 2026-12-21
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5#low`)
Scope: Server-RPC cutover plan and daily npm version-share automation. No
plugin manifest or code change in this review.

Verdict: **approve**. No blocker, high, or medium finding remains open.

## Changes

- Add `docs/server-rpc-cutover.md` with the cutover plan for Peak Pause and
  Tier Guard.
- No `gui/plugin.toml` or source change. The cutover waits for the npm
  threshold.

## Findings and resolution

| Severity | Location | Finding | Resolution |
| --- | --- | --- | --- |
| high | Compatibility floor | The 2.6.4 floor had no source evidence. | Added v2.6.3 through v2.6.6 contract, enum, runtime, and deserializer links. Corrected the true floor from 2.6.6 to 2.6.4. |
| high | Automation script | It used an undefined `now` global. | Use `input.now`; tested the Code Mode script logic. |
| medium | Automation script | A skipped day could count as consecutive. | Require an exact 1-day gap; tested same-day, skipped-day, adjacent, and HTTP error paths. |
| medium | Threshold research | Policy figures and PEP 387 wording lacked links or precision. | Added Angular, Browserslist, Node.js, and PEP 387 links and corrected the wording. |
| medium | Trigger formula | Denominator text said 2.6.x, but code counts all stable semver. | Text now matches code: all stable `MAJOR.MINOR.PATCH`. |
| medium | Risk wording | "Does not remove functionality" was not accurate. | State that old host support is removed and plugin features remain. |
| medium | Work list | Missing schema check, review sizing, migration notice, rollback, dry-run, and tags. | Added all steps. |
| medium | SDK baseline | 2.6.6 build deps versus 2.6.4 host floor was ambiguous. | Keep 2.6.6 baseline; if no 2.6.4 host, pin both SDK packages to 2.6.4, typecheck, then restore. |
| low | Docs | Several wording and evidence nits. | Accepted; no blocker or high finding. |

## Review sizing

8,575 input tokens for both plan documents and the proposed automation script.
This is below the 70k input limit.
