# Gatekeeper Night Shift 🌙

**Omega runs the shift. Tirion does the fixing. SonarQube decides what merges.**

Every team has a SonarQube backlog nobody clears: `var` declarations, loose
equality, stray `console.log`s. Gatekeeper Night Shift is a small crew of
[Omega](https://github.com/future-agi/omega) agents that clears the *safe*
tech debt in a real repo overnight, hands every code change to
[Tirion](https://www.sonarsource.com) (Sonar's coding agent) headless,
verifies each fix, and leaves a morning report that admits what went wrong.
Nothing merges itself.

Built for the WeMakeDevs **Night Shift** hackathon (17–23 Dec 2026).

## The crew

| Agent | Job |
|---|---|
| **Scout** | Reads SonarQube Cloud issues + quality gate when configured; always runs a local scan so it works offline and can verify fixes without waiting for cloud analysis. |
| **Triage** | Hard policy, not vibes: only allow-listed mechanical rules (`S3504` var, `S1440` loose equality, `S106` console.log) may be auto-fixed. Security, complexity and behaviour-changing findings are parked for a human with reasons. An LLM never overrides this. |
| **Fixer** | Hands each approved finding, one at a time, to Tirion headless (`tirion --prompt … --mode build`) as an Omega `CommandSubagentRunner` worker in a sandbox rooted at the target repo. Tirion is the only component allowed to edit code. If Tirion or its model is unavailable, the finding is recorded **blocked** — never faked. |
| **Verifier** | Re-scans, runs the target's tests, checks diff size and that the finding actually disappeared, and reads the SonarQube quality gate when configured. |
| **Gatekeeper** | Verified fixes become patches for a human to approve. Failed or interrupted candidates are retained and parked, never rolled back or deleted. Nothing merges itself. |
| **Reporter** | An Omega agent step writes the morning report from ledger facts only: fixed, blocked, parked, what went wrong, next human actions. |

## Why you'd leave it running

- **Checkpointed**: Omega workflow checkpoints after every superstep; kill it
  mid-fix and it resumes without redoing finished steps (`npm run pull-the-plug`).
- **Idempotent**: every fix carries an idempotency key in an append-only
  JSONL ledger; a resumed cycle never re-fixes verified work.
- **Honest**: blocked and rolled-back work is reported, not hidden. The
  morning report's "What went wrong" section is the point.
- **Bounded**: nightly fix budget, ≤3-file diffs, allow-listed rules only.

## Quick start

```sh
npm install
npm test                 # ledger, scout, triage, report, end-to-end cycle
npm run demo:seed        # create a messy demo target under runs/ (gitignored)
npm run demo             # one cycle against the demo target (real Tirion fix)
npm run pull-the-plug    # SIGKILL mid-fix, resume from checkpoint
npm run night-shift      # the unattended 6.5-hour run with heartbeats
npm run report           # print the morning report
```

Point it at your own repo:

```sh
node src/cli.mjs night-shift --target /path/to/repo --hours 6.5 --interval-min 20
```

## SonarQube Cloud

Project: [sonarcloud.io/project/overview?id=rupak-eng_gatekeeper-night-shift](https://sonarcloud.io/project/overview?id=rupak-eng_gatekeeper-night-shift)

Set `SONAR_TOKEN`, `SONAR_PROJECT_KEY` (and optionally `SONAR_BASE_URL`) and
Scout reads live issues + the quality gate; Verifier refuses fixes while the
gate is red. This repo ships `sonar-project.properties` and a GitHub Actions
workflow (`.github/workflows/sonar.yml`) using `SonarSource/sonarqube-scan-action`
with a `SONAR_TOKEN` secret.

## Tirion setup

Install Tirion, configure a model provider, and make sure `tirion` is on PATH
or set `TIRION_BIN`. The Fixer passes through only `HOME`, `PATH`,
`TIRION_HOME` and provider env vars to the sandbox. Note: on free-tier model
quotas (we built this against Groq), Tirion sessions can hit per-minute and
per-day token caps; the crew records those findings as blocked and retries
next cycle instead of pretending.

## Omega usage

- `defineWorkflow` + `AgentWorkflowRunner` with `toolStep`/`agentStep`
  (cookbook 39, crash-safe workflow): checkpoint after every superstep.
- `CommandSubagentRunner` + `LocalSandbox` + `createShellSubagentProfile`
  (cookbook 52) supervise the Tirion CLI worker.
- `EchoModelProvider` by default, so the whole crew runs offline/keyless;
  set `OMEGA_MODEL` + `OMEGA_API_KEY` for a live reporter model.
- Packages: `@future-agi/omega-core`, `@future-agi/omega-sdk`,
  `@future-agi/omega-memory` (pinned 1.7.0).

## Morning report

Each run directory holds `run.jsonl` (the ledger), `checkpoint.json`,
`patches/<finding>.patch` for verified fixes, and `morning-report.md` /
`.html`: verdict, counts, fixed-and-verified, blocked, needs-a-human, and
what went wrong.

## Running it unattended (durable launch)

The crew checkpoints and the ledger persists the shift deadline, so a
restarted process resumes the remaining time and never re-fixes verified
work. But the process still needs a supervisor that survives idle periods:
a plain background shell job can be reaped while it sleeps between cycles
(that is exactly what killed our first long run repeatedly — see the
morning report). Realistic options, in order of preference:

1. **systemd user service** (Linux): a `gatekeeper-night-shift.service`
   unit with `ExecStart=/usr/bin/node src/cli.mjs night-shift --target /path/to/repo --hours 6.5 --interval-min 20`,
   `Restart=on-failure`, `RestartSec=30`, enabled with
   `systemctl --user enable --now gatekeeper-night-shift` (plus
   `loginctl enable-linger` so it survives logout).
2. **tmux/screen session** on a machine that stays awake, with the same
   command; reattach to watch progress.
3. **A watchdog cron** that relaunches the same command every few minutes
   if no process is running — safe because deadline and idempotency live
   in the ledger, so a relaunch resumes rather than restarts the shift.

We have not yet proven a full 6.5-hour run under any of these on this
machine; treat survival as untested until a ledger with per-minute
heartbeats across the whole window exists.

## Honest limitations

- Local scan is heuristic (regex-level); SonarQube Cloud is the source of
  truth when configured. When SonarQube is not configured the quality gate
  is **not checked** and the morning report says so; "verified" then means
  local rescan + tests only.
- Only three mechanical rules are auto-fixed, by design. Everything else is
  parked for a human — including files over 6,000 characters and
  missing/unreadable files, which are never rewritten blind.
- **Per-attempt isolation:** the fixer and tests run only in a
  detached git worktree candidate under the run directory. The original
  target is never mutated by the agent and verified fixes are never
  auto-applied to it. Targets that are not clean git work trees (dirty,
  untracked, no HEAD) are parked fail-closed rather than copied over.
  Attempt identity and candidate location are persisted in the ledger
  before mutation. **Every candidate is retained for human review** —
  successful, failed, blocked, parked and interrupted alike. Nothing
  automatically deletes or force-removes a candidate worktree, so
  partial fixer output, untracked files and later human edits survive.
  There is no automatic rollback, reset or deletion anywhere: on
  failure, interruption or verification rejection the candidate is
  parked and retained exactly as left, with its identity and status in
  the ledger. Patch artifacts are generated from the full candidate state
  (`git add -A` + `git diff --cached --binary` inside the candidate), so
  untracked and binary changes are included; if patch capture fails the
  finding is parked and the candidate retained rather than omitting
  changes silently.
- **Manual candidate cleanup** (human only, after review): inspect with
  `git -C <target> worktree list` and the ledger's `candidateDir`
  entries; apply or discard the patch; then remove each reviewed
  candidate with `git -C <target> worktree remove <candidateDir>`
  (add `--force` only after confirming nothing in it is needed), and
  `git -C <target> worktree prune` for stale registrations.
- **Omega role hand-offs:** when a live model is configured
  (`OMEGA_MODEL` + `OMEGA_API_KEY`), explicit Omega `agentStep` roles —
  triage-reviewer, verifier-reviewer, reporter — receive bounded actual
  evidence (findings/triage, verdict/gate state, report summary; capped
  fields and 6,000 chars) through `AgentWorkflowRunner`. Model output
  must match a strict `{summary, concerns[]}` schema and is advisory
  only: deterministic policy/verification independently enforces every
  safety decision, and failed/invalid hand-offs park work fail-closed.
  Hand-offs are ledger-keyed by evidence hash, so resume does not repeat
  completed hand-offs or fixes. Without a live model the crew runs in
  clearly labelled **offline mode** (ledger `agent.mode: offline`);
  Echo is never described as a live agent. Spy-provider tests prove
  exactly what evidence reaches each role. Capture consistency is
  byte-level: tracked/untracked/ignored candidate bytes are hashed
  before/after patch capture, so same-status concurrent edits park
  rather than producing a falsely consistent patch.
- Worktrees are **not a security sandbox**: candidates share the
  target's `.git` object store, and a process with shell access could
  reach the original via absolute paths. Isolation protects against
  accidental mutation and rollback data loss, not against a malicious
  fixer.
- "Verified" means local rescan + target tests inside the candidate. It
  is not a Sonar-gated or merged fix: the gate is claimed only for a
  fresh Sonar analysis tied to the exact candidate commit, otherwise the
  report says NOT CHECKED.
- Fixes are patches, not PRs yet; a human reviews and applies/merges.
- Free-tier model quotas can block fixes; the report says so when it happens.

## Tools used

- **Tirion** (Sonar) — main builder: every `src/` module except `cli.mjs`
  was written by headless Tirion sessions from the specs in
  `docs/tirion-prompts/` (Groq-hosted `qwen/qwen3.8-27b`, later
  `openai/gpt-oss-20b` after the free-tier daily cap), and Tirion is the
  runtime Fixer. The 21 Dec readiness fixes: Tirion wrote `bin.mjs` from
  spec 11. Its attempts at `ledger.mjs`, `verify.mjs` and `report.mjs`
  (specs 12–14, then smaller specs 15–17) repeatedly truncated under
  Groq free-tier ITPM 413 errors, so those three modules were implemented
  directly by Muse from the saved specs — Tirion did not write them.
  The larger modules (`scout.mjs`, `tirion-worker.mjs`, `workflow.mjs`,
  `cli.mjs`) also exceed the free-tier per-minute input cap as full-file
  Tirion prompts; those edits, the regression tests and this README were
  done by Muse. The per-attempt isolation module (`src/isolation.mjs`)
  and its workflow integration were also implemented directly by Muse
  on 21 Dec after review found rollback could erase concurrent edits.
- **Omega** (Future AGI) — agent workflow, checkpointing, CLI subagent runner.
- **SonarQube Cloud** — issue source and quality gate. A gate result is
  only claimed for an analysis tied to the commit it scanned; local
  changes after that analysis are reported as gate NOT CHECKED.
- **Muse by Meta** — planning, build specs, review, `cli.mjs`/tests/README
  after the model quota ran out, the 21 Dec readiness modules listed
  above, and GitHub operations.

## Licence

MIT
