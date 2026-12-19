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
| **Gatekeeper** | Verified fixes become patches for a human to approve. Failed fixes are rolled back. Nothing merges itself. |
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

## Honest limitations

- Local scan is heuristic (regex-level); SonarQube Cloud is the source of
  truth when configured.
- Only three mechanical rules are auto-fixed, by design. Everything else is
  parked for a human.
- Fixes are patches, not PRs yet; a human still merges.
- Free-tier model quotas can block fixes; the report says so when it happens.

## Tools used

- **Tirion** (Sonar) — main builder: every `src/` module except `cli.mjs`
  was written by headless Tirion sessions from the specs in
  `docs/tirion-prompts/` (Groq-hosted `qwen/qwen3.8-27b`, later
  `openai/gpt-oss-20b` after the free-tier daily cap), and Tirion is the
  runtime Fixer. Small integration fixes during review are in the commit
  history.
- **Omega** (Future AGI) — agent workflow, checkpointing, CLI subagent runner.
- **SonarQube Cloud** — issue source and quality gate.
- **Muse by Meta** — planning, build specs, review, `cli.mjs`/tests/README
  after the model quota ran out, and GitHub operations.

## Licence

MIT
