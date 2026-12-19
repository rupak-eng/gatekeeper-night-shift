Create exactly one file: src/workflow.mjs. Do not create or edit any other file.

Node.js >=22 ESM. Clean SonarQube-friendly code, functions short.
Imports:
- { AgentWorkflowRunner, ChatCompletionsCompatibleProvider, EchoModelProvider, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, inputStep, outputStep, tool, toolStep } from "@future-agi/omega-core"
- { Ledger, summarize } from "./ledger.mjs"
- { scanTarget, fetchSonarIssues, mergeFindings } from "./scout.mjs"
- { triageFindings } from "./triage.mjs"
- { runTirionFix, gitDiff } from "./tirion-worker.mjs"
- { verifyFix, rollback } from "./verify.mjs"
- { morningReport } from "./report.mjs"
- writeFileSync, mkdirSync from node:fs; join from node:path

Purpose: one night-shift cycle as an Omega workflow. Crew: Scout -> Triage -> Fixer (Tirion) -> Verifier/Gatekeeper -> Reporter agent. Checkpoint after every superstep so a killed process resumes without redoing finished steps.

Exports:
- `createModel(env = process.env)`: if env.OMEGA_MODEL and env.OMEGA_API_KEY, return new ChatCompletionsCompatibleProvider({ id: "night-crew-model", baseUrl: env.OMEGA_BASE_URL || "https://api.groq.com/openai/v1", apiKey: env.OMEGA_API_KEY, model: env.OMEGA_MODEL }). Otherwise return new EchoModelProvider(). (Check the provider options shape defensively: also pass model as `model`.)
- `reporterSpec(model)`: { id: "reporter", name: "Morning reporter", instructions: "Write a short, honest morning report from the facts given. Admit failures. Use every number exactly.", model: model.id, tools: [] }
- `async runCycle({ targetDir, runDir, maxFixes = 5, fixer = runTirionFix, hangAtFix = false, sonar = {}, model = createModel() })`:
  - ledger = new Ledger(runDir); ledger.append({ type: "cycle.start", targetDir })
  - alreadyDone = Set of idempotencyKeys from ledger events with type fix.verified (key format `fix:${findingId}`; store findingId on events too)
  - Define Omega tools with tool({ name, description, inputSchema, execute }):
    - scout: inputSchema { targetDir: "string" }; execute: local = scanTarget(targetDir); remote = await fetchSonarIssues(sonar); findings = mergeFindings(local, remote.issues); ledger.append one { type: "finding", ... } per finding (only id/rule/file/line/severity/source); return { findings, qualityGate: remote.qualityGate, sonarConfigured: remote.configured }
    - triage: inputSchema { findings: "array" } — if schema types are strict use { count: "number" } and close over a shared state object instead. Prefer closing over shared `state = {}` for all step data; tool arguments can be minimal { cycle: "string" }. execute: state.triage = triageFindings(state.findings, { maxFixes, alreadyDone }); append finding.parked events; return counts.
    - fix_and_verify: execute: for each approved finding: if ledger.has(`fix:${id}`) skip (idempotent resume); if hangAtFix, append {type:"fix.hanging"} then await new Promise that never resolves but keeps event loop alive with setInterval. result = await fixer({ finding, targetDir }); if result.status !== "completed": append fix.blocked with reason; continue. verdict = verifyFix({ finding, targetDir, diff: result.diff, qualityGate: state.qualityGate }); if verdict.passed: append { type: "fix.verified", findingId: id, idempotencyKey: `fix:${id}`, rule, file, line, changedFiles }; save patch to runDir/patches/<id>.patch (mkdir recursive, write result.diff.patch). else rollback(targetDir), append fix.rolled_back with reasons. Return counts.
    - write_report: execute: report = morningReport(ledger.events()); write runDir/morning-report.md; return { reportPath, summary: summarize(ledger.events()) }
  - Workflow: defineWorkflow({ id: "gatekeeper-night-shift", name: "Gatekeeper Night Shift", steps: [ inputStep(), toolStep("scout","scout",{arguments:{cycle:"{{input.cycle}}"}, retry:{maxAttempts:2, backoffMs:100}}), toolStep("triage","triage",{arguments:{cycle:"{{input.cycle}}"}}), toolStep("fix_and_verify","fix_and_verify",{arguments:{cycle:"{{input.cycle}}"}}), toolStep("write_report","write_report",{arguments:{cycle:"{{input.cycle}}"}}), agentStep("reporter", reporterSpec(model), { input: "Morning report facts: {{nodes.write_report.content.summary}} Write the handover." }), outputStep("final", { inputFrom: "nodes.reporter.content" }) ] }).workflow
    Note: if template of an object fails, use a string summary stored in state and input: `Morning report facts: fixed=${...}` computed after? No — keep template simple: input: "Write the morning handover for this night shift cycle." and rely on report file. Choose the simple string to avoid template type errors.
  - Runner: tools registry register all; runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) }); onEvent checkpoint saver: if event.kind === "workflow.checkpointed", ledger.saveCheckpoint({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }) and ledger.append({ type: "checkpoint", phase, superstep, next: nextNodeIds }).
  - If a checkpoint exists in runDir and its phase is not "finished", resume: runner.resume(workflow, { input: checkpoint.state.input }, { checkpoint }) else runner.run(workflow, { input: { cycle: new Date().toISOString() } }).
  - Append cycle.end with summary. Return { status: run.status, summary: summarize(ledger.events()), reportPath, ledger }.
- Export `checkpointSaver(ledger)` as above for tests.

Keep under 260 lines. State shared via closure is intentional and commented.
