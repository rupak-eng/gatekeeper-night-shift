Rewrite src/report.mjs (Node ESM). Use write_file once, then stop.

Keep exports morningReport(events, {title, qualityGate} = {}) and morningReportHtml(events, options) with the same overall structure and tone as a ledger-facts-only report: title, Shift line, Verdict, counts line, Fixed and verified, Blocked, Needs a human, What went wrong, footer "Nothing was merged by the crew. Verified fixes are patches/PRs for a human to approve."

Changes:
- Deduplicate: fixed/blocked/parked lists show each findingId once (latest event wins for reason); counts come from summarize() which already dedupes. Counts line: `Cycles: N · Findings: N unique · Fixed: N · Blocked: N unique (M attempts) · Parked for a human: N · Rolled back: N`.
- Quality gate honesty: after the counts line add exactly one of:
  - qualityGate === "OK": `Quality gate: OK (checked via SonarQube Cloud).`
  - qualityGate other non-null: `Quality gate: <value> (checked via SonarQube Cloud) — fixes are refused while it is not OK.`
  - qualityGate null/undefined: `Quality gate: NOT CHECKED (SonarQube Cloud not configured) — verified means local rescan + tests only.`
  If qualityGate option is undefined, derive it from the latest ledger event of type "gate.status" (its qualityGate field), else null.
- Parked list capped at 10 with "…and N more". HTML version escapes everything (existing approach: render markdown, escape, wrap in styled <pre>).
- Verdict logic unchanged: fixed>0&blocked=0 clean; fixed>0 useful; blocked>0 rough; else quiet.
