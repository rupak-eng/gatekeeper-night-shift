Use the write_file tool once with the complete file content. Do not call repo_map or any other tool.
Create exactly one file: README.md. Do not create or edit any other file.

Write a sharp hackathon README for "Gatekeeper Night Shift" (WeMakeDevs Night Shift, built with Tirion, runs on Omega).

Tagline: Omega runs the shift. Tirion does the fixing. SonarQube decides what merges.

Sections:
- The chore: tech-debt night crew; safe SonarQube issues cleared overnight, every fix proven before a human sees it.
- How it works: crew table Scout / Triage / Fixer (Tirion headless as Omega CommandSubagentRunner worker) / Verifier / Gatekeeper / Reporter; checkpoint after every Omega superstep; append-only ledger with idempotency keys; nothing merges itself.
- Why it is trustworthy: allow-list policy an LLM cannot override, Tirion is the only code editor, blocked fixes are reported not faked, failed verification rolls back, morning report admits failures.
- Quick start: Node >=22.18, npm install, npm run demo:seed, npm run demo, npm run pull-the-plug, npm run night-shift -- --hours 6.5 --interval-min 20, npm test. Note demo target debt is generated at runtime under runs/ (gitignored).
- SonarQube: sonar-project.properties, SONAR_TOKEN/SONAR_PROJECT_KEY env, quality gate read by Scout/Verifier, CI workflow.
- Tirion setup: install command from tirioncode, pick a model, headless --prompt usage, compact tool descriptions note for small free-tier rate limits, scripts/build-with-tirion.sh and docs/tirion-prompts/ specs used to build this repo.
- Omega: @future-agi/omega-core workflow + subagent runner, cookbook 39 checkpoint pattern and 52 CLI subagent pattern, echo model offline default, OMEGA_MODEL/OMEGA_API_KEY for a live reporter.
- Morning report: runs/<date>/morning-report.md + .html, what it contains.
- Honest limitations: local scan is a small rule set (SonarQube is the source of truth when configured), only 3 rules auto-fix, Tirion model quality/rate limits gate throughput, PR creation is patch-first for human approval.
- Tools used (hackathon disclosure): Tirion (main builder + fixer, Groq qwen/qwen3.8-27b model), Omega, SonarQube Cloud, and Muse by Meta for planning/specs/review/GitHub operations.
- Licence: MIT.

Keep under 220 lines, no fabricated metrics, no badges with fake numbers.
