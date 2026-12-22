Write src/verify.mjs, Node ESM, compact (<110 lines). write_file once, stop. No placeholders.
Imports: spawnSync; existsSync,readFileSync,writeFileSync,rmSync,mkdirSync from node:fs; join,dirname from node:path; scanTarget from ./scout.mjs; resolveBin from ./bin.mjs.

runTargetTests(targetDir,{timeoutMs=180000}): missing/unparseable package.json or no scripts.test -> {ran:false,passed:true,output:"no test script"}. Else spawnSync(resolveBin("npm"),["test","--silent"],{cwd:targetDir,encoding:"utf8",timeout:timeoutMs}); return {ran:true,passed:status===0,output:(stdout+stderr).slice(-3000)}.

verifyFix({finding,targetDir,diff,qualityGate=null}): findingGone = scanTarget has no same rule+file+line; tests=runTargetTests; smallDiff=diff.changedFiles.length<=3; gateOk = qualityGate===null||qualityGate==="OK"; passed=all four; reasons[] explaining each failure; return {passed,findingGone,tests,smallDiff,gateOk,gateChecked:qualityGate!==null,reasons}.

snapshotWorktree(targetDir,extraFiles=[]): git status --porcelain=v1 -z via resolveBin("git"); dirty paths = entries slice(3) (rename: next NUL field is orig path, consume it); files=Map for dirty union extraFiles -> content string or null if missing/unreadable; return {files,dirtyBefore:new Set(dirty)}.

rollback(targetDir,snapshot,changedFiles=[]): no snapshot -> {rolledBack:false,reason:"no snapshot"}. For path in union(snapshot.files keys, changedFiles): if in snapshot: null->rmSync force, else mkdirSync dirname recursive + writeFileSync exact content. Else if git ls-files --error-unmatch -- path succeeds: git checkout -- path (single path only, never "."). Else rmSync force. Return {rolledBack:true}.
