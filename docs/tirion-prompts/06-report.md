Create exactly one file: src/report.mjs. Do not create or edit any other file.

Node.js >=22 ESM, no imports except summarize from "./ledger.mjs". Clean SonarQube-friendly code. Escape HTML in user-derived strings.

Purpose: the morning report. Short, honest, admits failures. Fun but useful.

Exports:
- `morningReport(events, { title = "Gatekeeper Night Shift — morning report" } = {})` returns a Markdown string:
  - Header, shift window from summarize (startedAt to endedAt), one-line verdict: if fixed>0 and blocked==0 "Clean shift."; if fixed>0 "Progress, with receipts."; else "No fixes landed — here is why."
  - Table or list of counts: cycles, findings seen, fixed+verified, blocked, parked for human, rolled back, heartbeats.
  - "Fixed and verified" section listing fix.verified events (rule, file:line).
  - "Blocked" section listing fix.blocked events with reason.
  - "Needs a human" section listing finding.parked events with reason (max 10, then "…and N more").
  - "What went wrong" section: rolled_back + blocked reasons, or "Nothing. Suspicious, but the ledger says so."
  - Footer: "Nothing was merged by the crew. Verified fixes are patches/PRs for a human to approve."
- `morningReportHtml(events, options)`: same content as a single self-contained HTML page (inline CSS, dark background, readable, no external assets, no scripts).

Keep under 190 lines.
