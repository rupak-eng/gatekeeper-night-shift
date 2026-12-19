Create exactly one file: src/tirion-worker.mjs. Do not create or edit any other file.

Node.js >=22 ESM. Imports: spawnSync from node:child_process; CommandSubagentRunner, LocalSandbox, createShellSubagentProfile from "@future-agi/omega-core"; fixPrompt from "./triage.mjs".
Clean, commented, SonarQube-friendly code (no var, no ==, no console.log).

Purpose: hand one approved finding to Tirion headless as an Omega subagent worker. Tirion is the only thing that edits code. Never fake a fix: if Tirion is missing or fails, report blocked.

Exports:
- `gitDiff(targetDir)`: spawnSync git -C targetDir diff --stat and diff; return { stat, patch, changedFiles } where changedFiles is array from `git diff --name-only`. If not a git repo return empty strings/array.
- `async runTirionFix({ finding, targetDir, tirionBin = process.env.TIRION_BIN || "tirion", env = {}, timeoutMs = 600000 })`:
  - Build profile with createShellSubagentProfile({ id: "tirion-fixer", name: "Tirion fixer", command: tirionBin, args: ["--prompt", "-", "--mode", "build", "--allow-tool", "write*", "--allow-tool", "read*"], env: { ...pickEnv(), ...env }, timeoutMs }) where pickEnv copies only TIRION_HOME, GROQ_API_KEY, GROQ_BASE_URL, OPENAI_API_KEY, ANTHROPIC_API_KEY, HOME, PATH from process.env if present.
  - sandbox = new LocalSandbox({ mode: "local", root: targetDir, inheritEnv: false })
  - result = await new CommandSubagentRunner().run({ task: fixPrompt(finding), profile, sandbox, parent: { agentId: "gatekeeper-lead" } })
  - Inspect result defensively (result.status, result.exitCode, result.stdout, result.stderr may be nested under result.output). Return { status: "completed" | "blocked", exitCode, stdout (trimmed, max 4000 chars), stderr (trimmed, max 2000 chars), diff: gitDiff(targetDir) }.
  - status "completed" only if exit code is 0 or status indicates success AND diff.changedFiles.length > 0. If Tirion ran but changed nothing: status "blocked", reason "tirion made no change". On thrown error: status "blocked", reason = error message.
  - Include `reason` field always (null when completed).

Keep it under 170 lines. Wrap the Omega call in try/catch.
