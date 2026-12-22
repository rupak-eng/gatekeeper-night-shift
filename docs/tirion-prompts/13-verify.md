Rewrite src/verify.mjs (Node ESM). Use write_file once, then stop.

Imports: spawnSync from node:child_process; existsSync, readFileSync, writeFileSync, rmSync from node:fs; join, dirname from node:path; scanTarget from ./scout.mjs; resolveBin from ./bin.mjs.

Preserve:
- runTargetTests(targetDir, {timeoutMs=180000}): no package.json / unparseable / no test script -> {ran:false, passed:true, output:"no test script"}. Else run npm test --silent in targetDir, {ran:true, passed: status===0, output: last 3000 chars}. Use resolveBin("npm") instead of "npm" (PATH warning fix).
- verifyFix({finding, targetDir, diff, qualityGate=null}): rescan; findingGone = no scanned finding with same rule+file+line; tests; smallDiff = changedFiles.length<=3; gateOk = qualityGate===null || qualityGate==="OK" (do NOT change gate semantics); passed = all; reasons array as before. Add field gateChecked: qualityGate !== null to the return.

New — snapshot/rollback that preserves pre-existing and verified work (NO blanket git checkout):
- export function snapshotWorktree(targetDir, extraFiles = []):
  Run git -C targetDir status --porcelain=v1 -z via resolveBin("git"); parse entries (XY + space + path; rename entries have an extra NUL-separated orig path — handle by consuming it). Collect dirty paths. Union with extraFiles. For each path, record content: readFileSync(join(targetDir,path),"utf8") if exists else null (catch errors -> null). Return { files: Map(path->content|null), dirtyBefore: Set(dirty paths) }.
- export function rollback(targetDir, snapshot, changedFiles = []):
  If no snapshot, return {rolledBack:false, reason:"no snapshot"}.
  For each path in new Set([...snapshot.files.keys(), ...changedFiles]):
    - if snapshot.files has path: content null -> rmSync(join(targetDir,path),{force:true}); else writeFileSync back exact content.
    - else (changed during fix, was clean before): if file is tracked (git ls-files --error-unmatch succeeds) run git checkout -- <path> for that single path only; else rmSync force (it was created during the fix).
  Return {rolledBack:true}. Never run checkout on "." or multiple paths at once.
