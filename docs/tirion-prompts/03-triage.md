Create exactly one file: src/triage.mjs. Do not create or edit any other file.

Node.js >=22 ESM, no imports. Clean, commented, SonarQube-friendly code.

Purpose: hard policy deciding what the night crew may auto-fix. An LLM never overrides this.

Exports:
- `AUTO_FIX_RULES`: Set with "javascript:S3504", "javascript:S1440", "javascript:S106".
- `triageFindings(findings, { maxFixes = 5, alreadyDone = new Set() } = {})` returns { approved, parked }.
  - A finding is approved only if: its rule is in AUTO_FIX_RULES, finding.safe === true, its id is not in alreadyDone, and approved length < maxFixes. Approved entries are the finding plus { decision: "approved", reason: "allow-listed mechanical rule" }.
  - Everything else is parked: finding plus { decision: "parked", reason } where reason is one of: "already fixed in an earlier cycle" (id in alreadyDone), "rule is not allow-listed for auto-fix", "marked unsafe by scout", "nightly fix budget reached".
  - Sort approved by severity CRITICAL>MAJOR>MINOR>INFO, then effortMinutes ascending. Parked keep input order.
- `fixPrompt(finding)`: returns a precise prompt string for Tirion: fix exactly this one SonarQube issue (rule, file, line, message), edit only that file, make the smallest change, do not change behaviour, do not add dependencies, keep tests passing, then stop.

Keep it under 110 lines.
