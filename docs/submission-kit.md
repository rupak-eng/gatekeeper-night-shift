# Submission kit (drafts — publish only with Rupak's go-ahead)

Deadline: Wed 23 Dec 2026, 11:59 PM IST. Submit on the WeMakeDevs project page:
public repo, SonarQube Cloud project link (quality gate passing on main),
6+ hour run log, ≤3-minute demo video, Tirion + Omega feedback form, and
X + LinkedIn post links for the social bonus.

## Demo video script (≤3:00)

- 0:00–0:20 — The chore. "Every team has SonarQube issues nobody clears.
  Gatekeeper Night Shift clears the safe ones while you sleep — and proves
  every fix before you see it."
- 0:20–0:50 — Built with Tirion. Show a headless Tirion session writing a
  module from `docs/tirion-prompts/`, then the repo and SonarQube gate green.
- 0:50–1:50 — Agents at work. Seed the demo target, run one cycle: Scout
  finds issues, Triage parks the unsafe ones, Fixer hands one finding to
  Tirion, Verifier re-scans + runs tests, patch saved. Show the ledger.
- 1:50–2:30 — Pull the plug. `npm run pull-the-plug`: SIGKILL mid-fix,
  restart, resume from checkpoint, finished steps not repeated.
- 2:30–3:00 — Morning report. Open `morning-report.html`: fixed, blocked,
  needs-a-human, what went wrong. "Nothing merged itself. That's the point."

## Feedback form draft (Tirion + Omega)

Tirion — worked: headless `--prompt` mode is genuinely scriptable; compact
tool descriptions made a small free-tier model usable; write_file guardrails
(expected_sha256) prevented blind overwrites. Broke: first sessions failed
on provider TPM limits with no hint which setting shrinks the prompt;
truncated writes looked like success. Missing: a documented "small model"
preset (compact catalog + minimal tools) and clearer rate-limit guidance.

Omega — worked: checkpointed workflow (cookbook 39) and CLI subagent runner
(cookbook 52) composed exactly as documented; echo model makes the whole
crew testable offline. Broke: package surface is huge; finding the five
exports we needed took digging. Missing: a one-page "night shift" starter
that wires workflow + subagent + checkpoint together.

Fill in real numbers from the night run before submitting; do not submit
claims the ledger cannot back.

## Social post drafts (do not post without approval)

X: "My agents took the night shift 🌙 Omega scouts SonarQube tech debt,
Tirion fixes the safe issues, nothing merges until the quality gate passes.
Woke up to a morning report that admits what went wrong. Built for
@WeMakeDevs Night Shift with @SonarSource + @FutureAGI_ — repo in thread."

LinkedIn: longer version — the chore, the crew (Scout/Triage/Fixer/Verifier/
Gatekeeper/Reporter), pull-the-plug resume, honest morning report, repo link,
tag Sonar, Future AGI, WeMakeDevs.

Note: X publishing is paused on Rupak's account (spam label, Nov 2026) and
LinkedIn networking is paused — both posts need his explicit go-ahead and
may need to be posted by him personally.
