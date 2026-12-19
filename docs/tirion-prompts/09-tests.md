Use the write_file tool once with the complete file content. Do not call repo_map or any other tool.
Create exactly one file: test/night-shift.test.mjs. Do not create or edit any other file.

Node.js >=22 ESM, node:test + node:assert/strict, fs/os/path for temp dirs.
Imports: Ledger, summarize, findingId from "../src/ledger.mjs"; scanTarget, mergeFindings from "../src/scout.mjs"; triageFindings, fixPrompt from "../src/triage.mjs"; morningReport from "../src/report.mjs"; runCycle from "../src/workflow.mjs".

Tests:
1. ledger appends, reads back, has() idempotency, checkpoint save/load round-trip, summarize counts.
2. scout finds var/==/console.log/TODO/eval in a temp target file, findings have ids and safe flags; mergeFindings dedupes preferring sonarqube source.
3. triage approves only allow-listed safe rules, parks eval and already-done, respects maxFixes budget reason; fixPrompt mentions rule and file.
4. morningReport admits blocked fixes and says nothing was merged.
5. runCycle end-to-end with a scripted fake fixer (clearly a test double): temp target with `var x = 1; export const getX = () => x;` plus package.json with test script "node -e \"process.exit(0)\""; fake fixer rewrites var to const in the file and returns { status:"completed", exitCode:0, stdout:"", stderr:"", reason:null, diff:{ stat:"", patch:"fake patch", changedFiles:["src/a.mjs"] } }; assert summary.fixed === 1, report file exists, second runCycle does not fix again (fixed stays 1 — idempotent).

Keep under 220 lines. Use mkdtempSync(join(tmpdir(), "gatekeeper-")).
