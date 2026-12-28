# opencode-auto-continue

opencode v2 plugin: automatically continue sessions after context compaction, so a
compacted session picks its work back up instead of stopping mid-task.

## Status: v2 implementation (v1.0.0)

Clean-room implementation of the ratified auto-continue behavior contract
(RATIFICATIONS.md R18) on the opencode v2 plugin API.

## Behavior specification

When `enabled` (default **off**), the plugin watches the server event stream. When a
session goes idle following a compaction, it polls the session at a fixed interval
and submits the configured `keyword` prompt so the model picks its work back up.

### Decision state machine

Per session, tracked from the event stream (`event.type` / `event.properties.sessionID`):

```
DISARMED ──(session.compaction.started)──▶ ARMED
ARMED    ──(session.compaction.failed)──▶ DISARMED        (log: compaction failed)
ARMED    ──(session.idle)───────────────▶ PENDING         (first poll after `interval`)
PENDING  ──(poll: readiness checks hold)─▶ SUBMITTED      (prompt sent exactly once → DISARMED)
PENDING  ──(poll: new user input)───────▶ DISARMED        (log: abort — input arrived)
PENDING  ──(poll: session busy/retry)────▶ DISARMED        (log: abort — session resumed)
PENDING  ──(poll: read failure)─────────▶ DISARMED        (log: warn — never retried blindly)
PENDING  ──(poll: not ready, ticks<max)─▶ PENDING         (next poll after `interval`)
PENDING  ──(poll: not ready, ticks=max)─▶ DISARMED        (log: GIVE UP — maxChecks exhausted)
any      ──(session.deleted)────────────▶ state dropped
```

### Readiness checks (one per poll, in order)

1. **Status** — tracked from `session.status` events; `busy`/`retry` aborts (the
   session resumed without this plugin).
2. **Transcript** — read via the session context API; a read failure aborts the
   decision cycle (logged, never retried).
3. **No new user input** — the latest transcript entry must not be a user message;
   input arrived after the model stopped means the continuation is not ours to send.
4. **Model stopped** — the latest transcript entry is an assistant message that has
   a `finish` value and no `error`. An unfinished last assistant message is a
   transient not-ready state: the poll loop keeps checking (up to `maxChecks`)
   and then gives up.

When all checks hold, the plugin submits the `keyword` prompt for that session —
**exactly once per compaction cycle**. A new compaction re-arms the cycle.

### Interval polling is the ratified wait mechanism

Each poll is preceded by one `interval` wait. Those waits are the spacing between
readiness checks of session state — they are the ratified design, not a
synchronization sleep. No other time-based waits exist in this plugin.

Every decision (arm, disarm, skip, poll result, submit, abort, give up) is logged
with the session ID and reason.

## Configuration

Plugin options are read from `ctx.options` (the object form in the `plugins` array
of `opencode.jsonc`). Unknown option keys and invalid values fail fast, with one
fail-safe exception: the interval floor (AzDO #2854). A configured `interval`
below 1000ms (including 0, negative values, or non-numeric garbage) clamps to
1000ms; values at or above 1000ms pass through unchanged.

| Option | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Master switch. The plugin is a logged no-op when off. |
| `keyword` | `"continue"` | Prompt text submitted as the continuation. |
| `interval` | `10000` | Milliseconds between readiness polls. Clamped to a 1000ms floor. |
| `maxChecks` | `5` | Poll budget per compaction cycle before giving up. |

```jsonc
{
  "plugins": [
    {
      "package": "@matthew-dresden/opencode-auto-continue",
      "options": { "enabled": true, "keyword": "continue", "interval": 10000, "maxChecks": 5 }
    }
  ]
}
```

## V2 API surface

Implemented against the [opencode v2 plugin API](https://opencode.ai/v2/docs/build/plugins):

- `Plugin.define({ id, setup(ctx) })` entrypoint shape; this package exports the
  definition structurally (`id`, `setup`, `server`) with no runtime dependency.
- `ctx.options` — plugin options.
- `ctx.event.subscribe({ signal })` — the server event stream (async iterable);
  consumed types: `session.compaction.started`, `session.compaction.ended`,
  `session.compaction.failed`, `session.idle`, `session.status`, `session.deleted`.
- `ctx.session.context({ sessionID })` — transcript reads for the readiness checks.
- `ctx.session.prompt({ sessionID, text })` — continuation prompt submission.
- Cleanup function returned from `setup` aborts the subscription signal and clears
  pending pollers.

## V1 asymmetry (deliberate)

The default export carries both V2 and V1 entry-point names: V2 hosts call
`setup(ctx)`, V1 hosts call `server()`. **`server()` throws a not-supported error.**
This package is a clean-room implementation for the v2 plugin API; the V1 half was
never shipped (no V1 consumers ever existed), and fabricating a V1 implementation
is out of contract (R18). There is nothing to migrate from — V1 hosts must not
load this package.

## Guard policy

All event-callback paths are guarded (SPIKE-2.2 amendment 9): non-essential
failures (logging, transcript reads, bookkeeping) are logged and the event stream
keeps running. Prompt-submission failures are loud: logged at error level with the
full cause, the decision cycle closes, and the stream continues — a failure is
never silently swallowed, and never rethrown into the subscription drain loop
(where a throw fails the live session).

## Pipeline

- `.github/workflows/ci.yml` — PR checks: conventional PR title, syntax lint
  (`node --check`), build artifact check (`npm pack --dry-run`), behavioral tests
  (`node --test`), license/NOTICE compliance, tarball allowlist and secret-leak
  gates, package.json version immutability.
- `.github/workflows/actionlint.yml` — `actionlint` lints every workflow file with
  a pinned, digest-verified actionlint release. It runs on every pull request with
  no path filter, so its check always reports.
- `.github/workflows/main-validation.yml` — on push to main: full validation
  (`skip-check` flags a release commit; `validate` reruns the gates on every
  other push).
- `.github/workflows/release.yml` — the release flow: a SHA-pinned caller of
  the shared release kit's reusable workflow
  (`matthew-dresden/opencode-release-kit`, AzDO #2962). Every push of
  conventional commits to main opens or refreshes the `chore(release): vX.Y.Z`
  pull request (the bumped package.json and the generated changelog ride the
  release branch); the release PR's merge tags `vX.Y.Z` (immutable) and
  publishes the GitHub release with notes generated from the merged pull
  requests. The caller passes the existing `GH_APP_ID`/`GH_APP_PRIVATE_KEY`
  repo secrets as the named `app-id`/`app-private-key` workflow-call secrets
  (never `secrets: inherit`); `tests/release-caller.test.mjs` pins the
  kit-pin/kit-ref equality. The canary-gated publish job moved here from
  tag-release.yml (only the job reference and the action pinning changed) and
  stays structurally dead: it requires a manual
  `workflow_dispatch` AND the `REGISTRY_READY` repository variable, which is
  intentionally unset.
- `.github/workflows/automerge.yml` — enables squash auto-merge on pull
  requests only after `scripts/automerge-gate.mjs` finds the declared
  writer's verdict marker (`VERDICT-PANEL: APPROVED`) attesting the pull
  request's current head sha; a stale-head or absent verdict is one typed
  refusal line and disarms an armed auto-merge. Branch protection rules
  gate the actual merge.

## Repository controls

- **CODEOWNERS** (`.github/CODEOWNERS`): `@matthew-dresden` owns every path (`*`) and has explicit rules for these guarded paths: `.github/`, `package.json`, `ci/`, `scripts/`, `.gitleaks.toml`, `githooks/`, and `scripts/security/`. CODEOWNERS routes review requests to the owner (GitHub does not request a review from a pull request's own author); the security kit is described in [`scripts/security/README.md`](./scripts/security/README.md). It blocks a merge only when "Require review from Code Owners" is enabled in branch protection, a setting configured outside this repository's files. A test (`tests/repo-controls.test.mjs`) fails if an explicit rule names a path that no longer exists.
- **Pull request template** (`.github/PULL_REQUEST_TEMPLATE.md`): the verdict gate. A PR stays draft until the code, test, doc, security, and changes-manifest judge verdicts all cover the current head. Any new commit voids prior verdicts. This is process policy: a merge needs a registered verdict-marker approval from an authorized actor plus green required checks, never green CI alone. The marker registry is declared by the repository owner, not by this repository.
- **Automerge gate** (`.github/workflows/automerge.yml` with `scripts/automerge-gate.mjs`): the arming-point check for that verdict-gate policy. The Automerge workflow enables a pull request's auto-merge only after the gate finds the declared writer's latest marker comment carrying the marker string (`VERDICT-PANEL: APPROVED`) and the pull request's current head sha; a stale-head or absent verdict is one typed refusal line and disarms an armed auto-merge, and an undeclared writer fails closed. The declared writer is the `RELEASE_JUDGE_BOT_LOGIN` repository variable, declared by the repository owner outside this repository's files. Check-greenness at merge time stays with branch protection's required checks.
- **Dependabot Auto-merge** (`.github/workflows/dependabot-auto-merge.yml`): the Dependabot plane rides the `pull_request` trigger behind the author no-op gate (the pull request's author must be `dependabot[bot]` - an unforgeable identity that covers every genuine Dependabot pull request including a human's extra push to the branch; a head-branch-name clause would be forgeable by naming any branch `dependabot/**` - and drafts are refused). It performs no checkout and only calls the gh API on the workflow's own `GITHUB_TOKEN`: it mints no App token, and its `permissions` block raises the read-only token a Dependabot-triggered `pull_request` run gets by default. When a Dependabot pull request lands, the workflow's closed path emits the `release-merge` `repository_dispatch` that wakes the release dispatch listener (AzDO #3249) - the recursion rule's documented exception, gated to the automation mergers (GitHub's auto-merge system merges with no user at all; a human's manual merge never emits).
- **Status checks this repository's workflows report on pull requests**: `pr-title`, `lint`, `build`, `test`, `license-check`, `tarball-check`, and `version-immutability` (from `.github/workflows/ci.yml`; `version-immutability` is skipped for release-bot PRs), `gitleaks full-history scan` (from `.github/workflows/security.yml`), `actionlint` (from `.github/workflows/actionlint.yml`, which runs on every pull request with no path filter so it always reports), and `enable-automerge` and `dependabot-auto-merge` (from `.github/workflows/automerge.yml` and `.github/workflows/dependabot-auto-merge.yml`; each is skipped unless its author and draft conditions match), and `emit-release-dispatch` (from `.github/workflows/dependabot-auto-merge.yml`; it runs only on a closed, merged Dependabot pull request, so it is skipped on every open pull request), and `verdict-gate` (from `.github/workflows/verdict-gate.yml`, the release kit's dual-gate merge check, fail-closed until the owner declares the verdict writer and the judge panel posts a verdict attesting the current head). This list covers only checks defined in this repository's workflows; some are skipped by design (draft pull requests, Dependabot or release-bot authors), so not every check runs on every pull request. This list does not say which of them are required. Which checks are required, and whether a verdict approval is technically enforced, is configured in the repository's branch protection settings, not by this repository's files. The gate's `required-checks` input is kept aligned with the contexts main's branch protection requires as observed on 2026-12-21, except the three the gate cannot attest by construction - `verdict-gate` (its own run is in flight), `version-immutability` (skipped by design on release-bot PRs) and `CodeQL` (which concluded `neutral` on 19 of the 48 release pull requests that carry a CodeQL check run across the seven fleet repositories; the gate action refuses every conclusion but success while branch protection counts `neutral` as passing) - and it includes the CodeQL default-setup `Analyze (...)` contexts, which no workflow file emits; a protection change needs a matching change to the input.

## Clean-room statement

This is an independent implementation. It is inspired by
[hjzccc/opencode-auto-continue](https://github.com/hjzccc/opencode-auto-continue),
but no code, files, or structure were copied or derived from it. The upstream
repository is unlicensed, which permits no reuse. See [NOTICE](NOTICE).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
