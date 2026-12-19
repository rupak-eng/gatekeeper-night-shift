Create exactly one file: src/verify.mjs. Do not create or edit any other file.

Node.js >=22 ESM. Imports: spawnSync node:child_process, existsSync/readFileSync node:fs, join node:path, scanTarget from "./scout.mjs". Clean SonarQube-friendly code.

Exports:
- `runTargetTests(targetDir, { timeoutMs = 180000 } = {})`: if targetDir/package.json missing or has no test script return { ran: false, passed: true, output: "no test script" }. Else spawnSync "npm" ["test","--silent"] cwd targetDir, encoding utf8, timeout. Return { ran: true, passed: status === 0, output: last 3000 chars of stdout+stderr }.
- `verifyFix({ finding, targetDir, diff, qualityGate = null })`: rescan with scanTarget; findingGone = no finding with same rule+file+line; tests = runTargetTests; smallDiff = diff.changedFiles.length <= 3; gateOk = qualityGate === null || qualityGate === "OK". passed = findingGone && tests.passed && smallDiff && gateOk. Return { passed, findingGone, tests, smallDiff, gateOk, reasons: array of human strings for each failed check }.
- `rollback(targetDir)`: spawnSync git -C targetDir checkout -- . ; return { rolledBack: status === 0 }.

Keep under 120 lines.

Then in the same session do NOT create other files.
