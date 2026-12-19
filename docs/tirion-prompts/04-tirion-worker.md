Create exactly one file: src/tirion-worker.mjs. Use the write_file tool once with the complete file content. Do not create or edit any other file.

Node.js >=22 ESM, under 130 lines, clean commented code, no var, no ==, no console.log.
Imports: spawnSync from node:child_process; CommandSubagentRunner, LocalSandbox, createShellSubagentProfile from "@future-agi/omega-core"; fixPrompt from "./triage.mjs".

Export gitDiff(targetDir): run git -C targetDir diff and diff --name-only via spawnSync encoding utf8. Return { patch, changedFiles } where changedFiles is non-empty lines of name-only output. On any failure return { patch: "", changedFiles: [] }.

Export async runTirionFix({ finding, targetDir, tirionBin = process.env.TIRION_BIN || "tirion", timeoutMs = 600000 }):
- env: copy only HOME, PATH, TIRION_HOME, GROQ_API_KEY, GROQ_BASE_URL from process.env when present.
- profile = createShellSubagentProfile({ id: "tirion-fixer", name: "Tirion fixer", command: tirionBin, args: ["--prompt", fixPrompt(finding), "--mode", "build", "--allow-tool", "write*"], env, timeoutMs })
- sandbox = new LocalSandbox({ mode: "local", root: targetDir, inheritEnv: false })
- try: result = await new CommandSubagentRunner().run({ task: "Fix one issue", profile, sandbox, parent: { agentId: "gatekeeper-lead" } })
- diff = gitDiff(targetDir); exitCode = result.exitCode ?? result.output?.exitCode ?? null; stdout = String(result.stdout ?? result.output?.stdout ?? "").slice(0, 4000); stderr similarly slice 2000.
- If diff.changedFiles.length > 0 return { status: "completed", reason: null, exitCode, stdout, stderr, diff }.
- Else return { status: "blocked", reason: "tirion made no change", exitCode, stdout, stderr, diff }.
- catch error: return { status: "blocked", reason: error.message, exitCode: null, stdout: "", stderr: "", diff: gitDiff(targetDir) }.

Tirion is the only code editor; never fake a fix.
