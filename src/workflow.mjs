// src/workflow.mjs
// Node ESM implementation of the Gatekeeper Night Shift workflow

import {
  AgentWorkflowRunner,
  ChatCompletionsCompatibleProvider,
  EchoModelProvider,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { Ledger, summarize } from "./ledger.mjs";
import {
  scanTarget,
  fetchSonarIssues,
  mergeFindings
} from "./scout.mjs";
import { triageFindings } from "./triage.mjs";
import { runTirionFix } from "./tirion-worker.mjs";
import { verifyFix, rollback } from "./verify.mjs";
import { morningReport, morningReportHtml } from "./report.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Create a model provider based on environment variables */
export function createModel(env = process.env) {
  if (env.OMEGA_MODEL && env.OMEGA_API_KEY) {
    return new ChatCompletionsCompatibleProvider({
      id: "night-crew-model",
      baseUrl: env.OMEGA_BASE_URL || "https://api.groq.com/openai/v1",
      apiKey: env.OMEGA_API_KEY,
      model: env.OMEGA_MODEL
    });
  }
  return new EchoModelProvider();
}

/** Reporter agent specification */
export function reporterSpec(model) {
  return {
    id: "reporter",
    name: "Morning reporter",
    instructions:
      "Write a short honest morning report. Admit failures.",
    model: model.id,
    tools: []
  };
}

/** Event handler that persists checkpoints to a ledger */
export function checkpointSaver(ledger) {
  return (event) => {
    if (event.kind === "workflow.checkpointed") {
      ledger.saveCheckpoint({
        workflowRunId: event.workflowRunId,
        checkpoint: event.checkpoint
      });
      ledger.append({
        type: "checkpoint",
        phase: event.checkpoint.phase,
        superstep: event.checkpoint.superstep,
        next: event.checkpoint.nextNodeIds
      });
    }
  };
}

/** Execute a full workflow cycle */
export async function runCycle({
  targetDir,
  runDir,
  maxFixes = 5,
  fixer = runTirionFix,
  hangAtFix = false,
  sonar = {},
  model = createModel()
}) {
  const ledger = new Ledger(runDir);
  ledger.append({ type: "cycle.start", targetDir });

  const alreadyDone = new Set(ledger.events().filter((e) => e.type === "fix.verified").map((e) => e.findingId));
  const state = { findings: [], qualityGate: null, triage: null };
  const reportPath = join(runDir, "morning-report.md");

  const tools = new ToolRegistry();

  const scout = async () => {
    const remote = await fetchSonarIssues(sonar);
    state.findings = mergeFindings(
      scanTarget(targetDir),
      remote.issues
    );
    state.qualityGate = remote.qualityGate;
    for (const f of state.findings) {
      ledger.append({
        type: "finding",
        findingId: f.id,
        rule: f.rule,
        file: f.file,
        line: f.line,
        severity: f.severity,
        source: f.source
      });
    }
    return { findings: state.findings.length, qualityGate: state.qualityGate };
  };

  const triage = () => {
    state.triage = triageFindings(state.findings, { maxFixes, alreadyDone });
    for (const p of state.triage.parked) {
      ledger.append({
        type: "finding.parked",
        findingId: p.id,
        rule: p.rule,
        file: p.file,
        line: p.line,
        reason: p.reason
      });
    }
    return {
      approved: state.triage.approved.length,
      parked: state.triage.parked.length
    };
  };

  const fix_and_verify = async () => {
    // On resume after a kill, closure state is empty: rebuild it from a
    // fresh scan without redoing verified fixes (idempotency keys guard).
    if (!state.triage) {
      const remote = await fetchSonarIssues(sonar);
      state.findings = mergeFindings(scanTarget(targetDir), remote.issues);
      state.qualityGate = remote.qualityGate;
      state.triage = triageFindings(state.findings, { maxFixes, alreadyDone });
    }
    const counts = { fixed: 0, blocked: 0, rolledBack: 0 };
    for (const finding of state.triage.approved) {
      if (ledger.has(`fix:${finding.id}`)) continue;
      if (hangAtFix) {
        ledger.append({ type: "fix.hanging", findingId: finding.id });
        await new Promise(() => setInterval(() => {}, 1000));
      }
      const result = await fixer({ finding, targetDir });
      if (result.status !== "completed") {
        ledger.append({
          type: "fix.blocked",
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: result.reason
        });
        counts.blocked++;
        continue;
      }
      const verdict = verifyFix({
        finding,
        targetDir,
        diff: result.diff,
        qualityGate: state.qualityGate
      });
      if (verdict.passed) {
        mkdirSync(join(runDir, "patches"), { recursive: true });
        writeFileSync(
          join(runDir, "patches", `${finding.id}.patch`),
          result.diff.patch
        );
        ledger.append({
          type: "fix.verified",
          findingId: finding.id,
          idempotencyKey: `fix:${finding.id}`,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          changedFiles: result.diff.changedFiles
        });
        counts.fixed++;
      } else {
        rollback(targetDir);
        ledger.append({
          type: "fix.rolled_back",
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: verdict.reasons.join("; ")
        });
        counts.rolledBack++;
      }
    }
    return counts;
  };

  const write_report = () => {
    const events = ledger.events();
    writeFileSync(reportPath, morningReport(events));
    writeFileSync(
      join(runDir, "morning-report.html"),
      morningReportHtml(events)
    );
    return { reportPath, summary: summarize(events) };
  };

  const workflow = defineWorkflow({
    id: "gatekeeper-night-shift",
    name: "Gatekeeper Night Shift",
    steps: [
      inputStep(),
      toolStep("scout", "scout", {
        arguments: { cycle: "{{input.cycle}}" },
        retry: { maxAttempts: 2, backoffMs: 100 }
      }),
      toolStep("triage", "triage", {
        arguments: { cycle: "{{input.cycle}}" }
      }),
      toolStep("fix_and_verify", "fix_and_verify", {
        arguments: { cycle: "{{input.cycle}}" }
      }),
      toolStep("write_report", "write_report", {
        arguments: { cycle: "{{input.cycle}}" }
      }),
      agentStep("reporter", reporterSpec(model), {
        input: "Write the morning handover. Admit failures."
      }),
      outputStep("final", { inputFrom: "nodes.reporter.content" })
    ]
  }).workflow;

  tools.register(tool({ name: "scout", description: "Find findings and quality gate status", inputSchema: { cycle: "string" }, execute: scout }));
  tools.register(tool({ name: "triage", description: "Select findings for fixing", inputSchema: { cycle: "string" }, execute: triage }));
  tools.register(tool({ name: "fix_and_verify", description: "Run Tirion fixer and verify changes", inputSchema: { cycle: "string" }, execute: fix_and_verify }));
  tools.register(tool({ name: "write_report", description: "Create morning report", inputSchema: { cycle: "string" }, execute: write_report }));

  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(model)
  });
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [reporterSpec(model)],
    onEvent: checkpointSaver(ledger)
  });

  const saved = ledger.loadCheckpoint();
  let run;
  if (
    saved?.checkpoint?.phase &&
    saved.checkpoint.phase !== "finished" &&
    saved.checkpoint.state?.input
  ) {
    run = await runner.resume(workflow, {
      input: saved.checkpoint.state.input
    }, {
      checkpoint: saved.checkpoint
    });
  } else {
    run = await runner.run(workflow, {
      input: { cycle: new Date().toISOString() }
    });
  }

  const summary = summarize(ledger.events());
  ledger.append({ type: "cycle.end", summary });
  return { status: run.status, summary, reportPath, ledger };
}

export default { createModel, reporterSpec, checkpointSaver, runCycle };
