# Server-RPC cutover plan

Status: Tier Guard completed in 0.4.0 on 2026-12-21. Peak Pause waits for the
OpenCode version share.
Applies to: `opencode-peak-pause` (pending). Tier Guard 0.4.0 uses the same
manifest cutover.

## Goal

For Peak Pause, replace `capabilities = ["server-write"]` and
`contract = "1.21"` in `gui/plugin.toml` with:

```toml
contract = "1.22"
capabilities = ["server-rpc"]
```

Tier Guard made this change in 0.4.0. This removes the yellow warning dot from
the Desktop trust prompt. The capability label becomes "Call server plugin RPC
methods". Plugin behavior does not change. Both GUI halves call only
`Server.RpcAsync` for mutations and `Server.OnEvent` for events. They do not call `Server.RequestAsync`,
`Server.PairAsync`, `Composer.SendAttachment`, or session-mutating
`Commands.Run` IDs.

The change removes host support for OpenCode 2.6.0 through 2.6.3. It keeps all
plugin functionality on OpenCode 2.6.4 and later. Tier Guard 0.4.0 is the
reference implementation and passed the checks below on 2.6.4 and 2.6.6.

## Compatibility floor

The minimum host for this change is **OpenCode 2.6.4**. The evidence is:

- `v2.6.4` `contract.json` has `"contract": "1.22"`:
  <https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/crates/opencode-plugin-spec/contract.json>
- `v2.6.3` `contract.json` has `"contract": "1.21"`:
  <https://github.com/anomalyco/opencode/blob/v2.6.3/packages/desktop/crates/opencode-plugin-spec/contract.json>
- `v2.6.4` `Capability` enum includes `ServerRpc = "server-rpc"`:
  <https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/crates/opencode-plugin-spec/src/generated/enums.rs>
- `v2.6.3` `Capability` enum has no `ServerRpc`:
  <https://github.com/anomalyco/opencode/blob/v2.6.3/packages/desktop/crates/opencode-plugin-spec/src/generated/enums.rs>
- `v2.6.4` `Server.RpcAsync` accepts `ServerRpc` or `ServerWrite`:
  <https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/apps/desktop/src/plugin_host/services/net/mod.rs>
- `v2.6.5` keeps contract 1.22 and `ServerRpc`:
  <https://github.com/anomalyco/opencode/blob/v2.6.5/packages/desktop/crates/opencode-plugin-spec/contract.json>
  <https://github.com/anomalyco/opencode/blob/v2.6.5/packages/desktop/crates/opencode-plugin-spec/src/generated/enums.rs>
- `v2.6.6` keeps contract 1.22 and `ServerRpc`:
  <https://github.com/anomalyco/opencode/blob/v2.6.6/packages/desktop/crates/opencode-plugin-spec/contract.json>
  <https://github.com/anomalyco/opencode/blob/v2.6.6/packages/desktop/crates/opencode-plugin-spec/src/generated/enums.rs>

The `Capability` enum deserializer rejects unknown strings:
<https://github.com/anomalyco/opencode/blob/v2.6.3/packages/desktop/crates/opencode-plugin-spec/src/macros.rs>.
Therefore 2.6.0
through 2.6.3 reject `server-rpc` as an unknown manifest value. The automation
tracks all stable OpenCode versions `>= 2.6.4`.

## Trigger threshold

Trigger the cutover only when both conditions hold:

1. The trailing 7-day npm download share of stable `@opencode/cli` versions
   `>= 2.6.4` is at least **90.0%** of all stable versions.
2. The condition holds on **2 consecutive daily checks**, with at least
   **100,000 stable downloads** in each window.

Formula:

```text
share = downloads(stable >= 2.6.4) / downloads(all stable MAJOR.MINOR.PATCH)
```

Exclude `dev`, `beta`, and snapshot builds from both numerator and denominator.
The denominator is all stable `MAJOR.MINOR.PATCH` downloads. The `last-week`
window is a rolling 7-day window. Two daily checks share 6 of 7 days. A second
check is confirmation, not new independent evidence.

### Why 90%

No common standard sets one number for breaking changes. Published policies
give these reference points:

- Angular uses Baseline "widely available" browser support. That targets
  approximately 95% of web users and uses a 30-month age window.
  <https://github.com/angular/angular/blob/main/adev/src/content/reference/versions.md#browser-support>
- Browserslist defaults include `> 0.5%` usage plus the last 2 versions and
  Firefox ESR. It also warns that a `> 0.2%` cutoff can distort long-term
  support.
  <https://github.com/browserslist/browserslist#best-practices>
  <https://github.com/browserslist/browserslist#queries>
- Node.js drops release lines on a fixed schedule. Each current release line
  receives 30 months of support, not a usage-percentage cutoff.
  <https://github.com/nodejs/Release#release-schedule>
- Python PEP 387 requires a deprecation warning to remain for at least two
  minor releases of the same major version. Its preferred removal window is
  5 years.
  <https://peps.python.org/pep-0387/>

Use **90%** here because this change only decreases the warning level of an
optional third-party plugin. It removes old host support, but it does not
remove plugin features. The 10% residual is larger than the 5% residual in
browser Baseline support. That larger residual is acceptable because the
benefit is only a less severe trust prompt. Do not wait for 100%. npm counts
include CI, mirrors, lockfiles, and repeated installs, so old versions will
remain in the counts.

### Current baseline

For 2026-12-14 through 2026-12-20:

- Total `@opencode/cli` downloads: 1,066,369.
- Stable downloads: 1,051,212.
- `>= 2.6.4` downloads: 150,967 (2.6.4: 86,024; 2.6.5: 22,908; 2.6.6: 42,035).
- Stable share of `>= 2.6.4`: **14.36%**.
- Stable share of `>= 2.6.6`: **4.00%**.

The version share is small at this date. The automation records daily progress.

### Fallback review

Do not wait without a limit. If the threshold is not reached by
**2027-06-21** (6 months), review the download distribution. Then choose one
of:

- Keep the 2.6.0-2.6.3 compatibility floor.
- Lower the threshold after checking whether CI or lockfile pins cause the
  remaining share.
- Ship a separate legacy release line.

Do not lower the threshold without a new review record.

## Work at trigger time

When the automation reports the threshold for Peak Pause:

1. Update `opencode-peak-pause/gui/plugin.toml` to `contract = "1.22"` and
   `capabilities = ["server-rpc"]`.
2. Bump Peak Pause to the next breaking 0.x version, for example `0.5.0`.
   Update `package.json`, the README version line, and the CHANGELOG entry.
   State the new minimum OpenCode version, 2.6.4, and the least-privilege
   reason.
3. Keep `@opencode/plugin` and `@opencode/schema` at 2.6.6 or later as the
   build and type baseline. Add a compatibility check on a 2.6.4 host. If that
   host is not available, pin both SDK packages to 2.6.4, rerun the type check,
   then restore 2.6.6 after the check.
4. Validate the manifest against the installed `@opencode/plugin`
   `gui-experimental/plugin.schema.json` (2.6.6 or the 2.6.4 fallback pin).
   Confirm that the schema accepts `contract = "1.22"` and
   `capabilities = ["server-rpc"]`.
5. Run the Peak Pause tests and type checks. Run the TUI Drive tests and the
   mobile test.
6. Check Peak Pause in Rune Desktop on 2.6.4 or later. Confirm the trust prompt
   lists "Call server plugin RPC methods" with a colored dot that is not
   yellow. Confirm the Resume button, toggle command, and toast work.
7. Size the change and review input with
   `/home/jtally/.local/bin/claude-tokens`. Keep input at or below 70k tokens.
8. Run the Claude Haiku 5.5 review for Peak Pause. Record the verdict in
   `docs/reviews/arch-review-N.md`. No blocker or high finding ships open.
9. Add a CHANGELOG notice for users on 2.6.0-2.6.3. State that they must stay
   on the last compatible Peak Pause release or upgrade OpenCode to 2.6.4. Add
   an npm deprecation message to the old release if needed. Add a README note.
10. Run `npm publish --dry-run` for Peak Pause. Run `npm login` first if npm
    auth is stale. Stage and publish the package. Create a git tag for the new
    version.
11. Rollback path: unpublish or deprecate only if the release breaks 2.6.4+
    hosts. To restore 2.6.0-2.6.3 support, revert the manifest capability and
    contract, bump the next patch version, and publish again. Do not reuse a
    published version.

## Automation

Automation name: `OpenCode server-rpc cutover check`.
Trigger: daily at 13:00 UTC.
Action: Code Mode script that reads
`https://api.npmjs.org/versions/%40opencode%2Fcli/last-week`.

The script targets Peak Pause only. It stores the last share, target metadata,
and pending crossing date. It sends the Peak Pause cutover prompt to the
creating session after two qualifying runs on adjacent dates. It stops after it
sends the prompt. It does not edit files by itself. It rejects responses over 2 MiB after it reads the body text. It has
no abort timeout, because the Code Mode runtime has no timer support and does
not provide `AbortSignal`. This is acceptable for a daily read of the public
npm endpoint. If the endpoint stalls, move the check to a shell command with a
timeout.
