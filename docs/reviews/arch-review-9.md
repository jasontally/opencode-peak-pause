# Architecture review 9

Date: 2026-12-12
Reviewer: Claude Haiku 5.5 (`opencode-go/claude-haiku-5-5@low`)
Scope: README badges and GitHub repository metadata. Documentation only.
Verdict: **approve with findings**. No blocker or high finding.

`claude-tokens` on both READMEs returned 3324 input tokens, below the 70k limit.

## Findings

| Severity | File:line | Finding | Fix |
| --- | --- | --- | --- |
| low | `README.md:3` | The license badge linked to `./LICENSE`, which resolves on GitHub but not on the npm package page. | Uses the absolute GitHub blob URL. |

## Verified

- `npm/v`, `npm/dm`, and `npm/l` are valid shields.io endpoints; all returned HTTP 200.
- The `dm` label says `downloads/month`, so it does not imply users.
- Package names and `0.2.2` match `package.json` and the published npm version.
- `LICENSE` exists and both packages declare MIT.
- No other README content changed.
- GitHub homepage is the npm package page; topics are `opencode`,
  `opencode-plugin`, and `peak-pricing`.

The npm README shows the badges only on the next publish, because the README is
part of the tarball. The GitHub README updates immediately.
