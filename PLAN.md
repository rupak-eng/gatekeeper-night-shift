# Gatekeeper Night Shift — winning plan

WeMakeDevs Night Shift (17–23 Dec 2026). Submissions close Wed 23 Dec, 11:59 PM IST.

## How this hackathon is actually won

Qualifying is table stakes: public repo started during the hackathon, SonarQube
Cloud quality gate passing on `main`, agents on Omega running unattended for
6+ hours with a timestamped log, a pull-the-plug (crash + resume) test, a
≤3-minute demo video showing Tirion + Omega + the plug test, and the feedback
form. Using only one tool cannot win any prize.

Scoring (100): Tirion/SonarQube use 25 · Omega use 25 · how well the two tools
work together 20 · would a real team leave it running 20 · demo video 10.
Tie-break is the "work together" score. The organisers spell out the ladder:
Good = built with Tirion, runs on Omega. Better = Omega agents read SonarQube
results and act on them. **Best = Omega agents hand every code change to
Tirion, and nothing merges until SonarQube passes it.**

So we build exactly the "Best" rung, plus the Best Morning Report bonus
(AirPods) as a first-class output, and prepare the social-post bonus drafts.

## The chore

Tech-debt night crew for a real repo: every night, clear the safe SonarQube
issues nobody gets around to — and prove each fix before a human ever sees it.

## The crew (Omega workflow, checkpointed after every step)

1. **Scout** — reads SonarQube Cloud issues + quality gate for the target
   project when configured; always also runs a local scan so it works offline
   and can verify fixes without waiting for a cloud analysis.
2. **Triage** — ranks findings by severity/effort and applies a hard policy:
   only allow-listed, mechanical rules are auto-fixable; anything touching
   security, complexity, or behaviour is parked for a human with a reason.
   An LLM never overrides the policy.
3. **Fixer** — hands each approved finding, one at a time, to **Tirion
   headless** (`tirion --prompt -`) as an Omega `CommandSubagentRunner`
   worker in a sandbox rooted at the target repo. Tirion is the only thing
   that edits code. If Tirion or its model is unavailable, the finding is
   recorded as blocked — never silently "fixed" by a script.
4. **Verifier** — re-scans, runs the target's tests, checks the diff is
   small and the finding is actually gone, and reads the SonarQube quality
   gate when configured.
5. **Gatekeeper** — verified fixes become a patch/PR-ready branch; failed
   fixes are rolled back in the target worktree. Nothing merges itself.
6. **Reporter** — an Omega agent step writes the morning report from the
   ledger facts only: fixed, blocked, parked, what went wrong, links.

Durability: Omega `defineWorkflow` + `AgentWorkflowRunner`, checkpoint saved
atomically to disk after every superstep (cookbook 39 pattern), an append-only
JSONL ledger with idempotency keys per finding so a resumed run never redoes
finished work, and a `pull-the-plug` command that SIGKILLs a child mid-fix and
resumes it in a new process.

Long run: `night-shift --hours 6.5 --interval-min 20` loops scout→report
cycles with a timestamped heartbeat in `runs/<date>/run.jsonl`.

## Build method (honest tooling record)

Tirion is the main builder: each source file is written by a headless Tirion
session from a spec in `docs/tirion-prompts/`, then reviewed and tested.
Muse (Meta's agent) did the planning, specs, review, test runs and
GitHub operations, and is listed in the README as the other tool used, per
the hackathon rules. Model for Tirion tonight: Groq `qwen/qwen3.8-27b`
(free-tier TPM limits forced compact tool descriptions and one file per
session — that constraint is documented, not hidden).

## Timeline

- Night of 19/20 Dec: plan, repo, Tirion-built core, tests green, first push,
  demo target seeded, real 6.5-hour unattended run started, morning report.
- 20 Dec: SonarQube Cloud import + quality gate green, pull-the-plug recorded
  run, fix anything the night run surfaces.
- 21–22 Dec: demo video (≤3 min: Tirion building, agents working, plug test,
  morning report), feedback form, social posts.
- 23 Dec: submit well before 11:59 PM IST.

## Risks and mitigations

- SonarQube Cloud needs the owner's GitHub OAuth import — prepared
  (`sonar-project.properties`, CI workflow) so it is a 2-minute step.
- Tirion model rate limits — one finding per session, retries with backoff,
  blocked findings stay queued instead of failing the shift.
- A fix that breaks tests — verifier rolls it back; the report says so.
- Judges re-run pull-the-plug themselves — it is a single command with no
  keys required (echo model + scripted fixer fixture for the test path,
  clearly labelled; the real path uses Tirion).
