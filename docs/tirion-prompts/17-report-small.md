Write src/report.mjs, Node ESM, compact (<90 lines). write_file once, stop. No placeholders.
Import summarize from ./ledger.mjs. Export morningReport(events,{title="Gatekeeper Night Shift — morning report",qualityGate}={}) and morningReportHtml(events,options={}).

Dedupe fixed/blocked/parked event lists by findingId, latest wins. Counts from summarize.
Markdown lines: `# title`, blank, Shift: `startedAt` → `endedAt`, blank, **Verdict:** (fixed>0&blocked=0 "Clean shift: every approved fix verified."; fixed>0 "Useful shift, with blocked work that needs a human."; blocked>0 "Rough shift: nothing verified, blockers below."; else "Quiet shift: nothing safe to auto-fix."), blank,
`Cycles: N · Findings: N unique · Fixed: N · Blocked: N unique (M attempts) · Parked for a human: N · Rolled back: N`,
gate line: qualityGate undefined -> derive from latest event type "gate.status" field qualityGate else null. OK -> "Quality gate: OK (checked via SonarQube Cloud)."; other non-null -> "Quality gate: <v> (checked via SonarQube Cloud) — fixes are refused while it is not OK."; null -> "Quality gate: NOT CHECKED (SonarQube Cloud not configured) — verified means local rescan + tests only.",
sections ## Fixed and verified (- rule — `file:line`), ## Blocked (- file:line: reason), ## Needs a human (max 10, then …and N more), ## What went wrong (blocked+rolled_back lines, else "Nothing. Suspicious, but the ledger says so."), ---, "Nothing was merged by the crew. Verified fixes are patches/PRs for a human to approve."
Empty lists show _None._ Escape | in markdown text.
morningReportHtml: escape morningReport output (&<>), newlines to <br>, wrap in minimal dark styled HTML page with escaped title.
