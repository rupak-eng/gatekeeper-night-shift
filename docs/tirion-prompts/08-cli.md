Use the write_file tool once with the complete file content. Do not call repo_map or any other tool.
Create exactly one file: src/cli.mjs. Do not create or edit any other file.

Node.js >=22 ESM, executable CLI. Clean SonarQube-friendly code.
Imports: fs (existsSync, mkdirSync, writeFileSync, readFileSync), path join/resolve, spawn from node:child_process, fileURLToPath node:url, Ledger/summarize from "./ledger.mjs", runCycle from "./workflow.mjs", morningReport/morningReportHtml from "./report.mjs".

Commands (argv[2]):
- `seed [--target runs/demo-target]`: create a small messy demo app in target (only if not exists or --force): package.json { name demo-target, type module, scripts test "node --test" }, src/pricing.mjs with intentional debt: `var TAX_RATE = 0.18;`, a function using `==`, a console.log, an unused const, a TODO comment, exported functions addTax(amount) and isFree(amount) with correct behaviour; test/pricing.test.mjs using node:test asserting addTax(100) === 118 and isFree(0) === true, isFree(5) === false. Then git init + add + commit in target if git available (spawnSync, ignore failures, set user.email/name via -c flags). Print where seeded. NOTE: the debt is intentional demo data generated at runtime, not shipped source.
- `run [--target DIR] [--run-dir DIR] [--max-fixes N] [--hang-at-fix]`: one cycle via runCycle with sonar config from env SONAR_TOKEN, SONAR_PROJECT_KEY, SONAR_BASE_URL. Default runDir runs/<YYYY-MM-DD>. Print summary JSON.
- `night-shift [--target DIR] [--hours 6.5] [--interval-min 20] [--max-fixes N]`: loop until hours elapsed: each cycle runCycle, then heartbeat events every 60s appended to ledger ({type:"heartbeat", elapsedMinutes}) while sleeping interval-min between cycles. Print each cycle summary with timestamp. This is the 6+ hour unattended run.
- `pull-the-plug [--target runs/demo-target] [--run-dir runs/pull-the-plug]`: spawn child `node src/cli.mjs run --target ... --run-dir ... --hang-at-fix` (same file via fileURLToPath), wait until ledger events contain fix.hanging or 60s, kill child SIGKILL, print checkpoint completed/next from ledger.loadCheckpoint(), then runCycle in this process (resume, no hang) and print final summary + "pull-the-plug: resumed without redoing finished steps". Use a scripted fixer? No: use real runCycle defaults; document that with no Tirion model the fix is blocked honestly but resume still proves checkpointing.
- `report [--run-dir DIR]`: print morningReport(ledger.events()) and write morning-report.html beside it.
- `help` / no args: usage text.

Parse flags simply (--key value and boolean --hang-at-fix/--force). Top-level try/catch prints error message and exitCode 1. No console.log rule does not apply to CLI output; use process.stdout.write via a small `out()` helper to stay Sonar-clean.

Keep under 200 lines, compact helpers.
