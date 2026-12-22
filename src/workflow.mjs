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
import { verifyFix, countRuleInFile } from "./verify.mjs";
import { morningReport, morningReportHtml } from "./report.mjs";
import { targetState, createCandidate, candidateChanges, materializeVerification, directoryDigest } from "./isolation.mjs";
import { runRoleHandoff } from "./roles.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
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
  // Offline mode: no live model. Echo is never presented as a live agent.
  return null;
}

/** Reporter agent specification */
export function reporterSpec(model) {
  return {
    id: "reporter",
    name: "Morning reporter",
    instructions:
      "Write a short honest morning report. Admit failures.",
    model: model?.id ?? "offline",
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
  ledger.append({
    type: "agent.mode",
    mode: model ? "live-model" : "offline",
    model: model?.id ?? null,
    note: model
      ? "Omega role hand-offs are model-backed; decisions remain deterministic"
      : "offline mode: deterministic crew only, no live agent claimed",
  });

  const alreadyDone = new Set(ledger.events().filter((e) => e.type === "fix.verified").map((e) => e.findingId));
  const state = { findings: [], qualityGate: null, triage: null };
  const reportPath = join(runDir, "morning-report.md");

  const tools = new ToolRegistry();

  const scout = async () => {
    const remote = await fetchSonarIssues(sonar);
    state.findings = mergeFindings(
      scanTarget(targetDir, {
        onSkip: (skip) => ledger.append({ type: "scout.skipped", ...skip }),
      }),
      remote.issues
    );
    state.qualityGate = remote.qualityGate;
    ledger.append({
      type: "gate.status",
      qualityGate: remote.qualityGate,
      configured: remote.configured,
    });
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
      state.findings = mergeFindings(
        scanTarget(targetDir, {
          onSkip: (skip) => ledger.append({ type: "scout.skipped", ...skip }),
        }),
        remote.issues,
      );
      state.qualityGate = remote.qualityGate;
      state.triage = triageFindings(state.findings, { maxFixes, alreadyDone });
    }
    const counts = { fixed: 0, blocked: 0, rolledBack: 0 };
    // A fix that was in progress when the process died may have partially
    // mutated the target. Preserve that partial work and park the finding
    // for human review instead of silently retrying over it.
    const priorEvents = ledger.events();
    // Pair each fix.in_progress with its OWN later terminal event.
    // Terminal events resolve the oldest still-open attempt for that
    // finding (attemptId match preferred); a terminal with no open
    // attempt is legacy history and resolves nothing. An old blocked,
    // rolled-back or parked attempt therefore cannot hide a later
    // interrupted one. Legacy records without attemptIds pair in order,
    // conservatively leaving unmatched starts as interrupted.
    const terminalTypes = ["fix.verified", "fix.blocked", "fix.rolled_back", "finding.parked"];
    const openAttempts = [];
    for (const event of priorEvents) {
      if (event.type === "fix.in_progress") {
        openAttempts.push(event);
      } else if (terminalTypes.includes(event.type)) {
        let index = event.attemptId
          ? openAttempts.findIndex((e) => e.attemptId === event.attemptId)
          : openAttempts.findIndex((e) => e.findingId === event.findingId);
        if (index === -1 && event.attemptId) {
          index = openAttempts.findIndex(
            (e) => e.findingId === event.findingId && !e.attemptId,
          );
        }
        if (index !== -1) openAttempts.splice(index, 1);
      }
    }
    const interruptedEvents = openAttempts;
    const interrupted = new Set(interruptedEvents.map((e) => e.findingId));
    // Park interrupted findings even if the partial mutation removed them
    // from the current scan/triage.
    for (const event of interruptedEvents) {
      if (!state.triage.approved.some((f) => f.id === event.findingId)) {
        ledger.append({
          type: "finding.parked",
          findingId: event.findingId,
          attemptId: event.attemptId,
          rule: event.rule,
          file: event.file,
          line: event.line,
          reason: "interrupted during fix; partial work preserved for human review, not retried",
        });
      }
    }
    if (model && state.triage.approved.length > 0) {
      const handoff = await runRoleHandoff({
        model, role: "triage-reviewer", ledger,
        evidence: {
          findings: state.findings.slice(0, 20).map((f) => ({
            rule: f.rule, file: f.file, line: f.line, severity: f.severity,
          })),
          approved: state.triage.approved.map((f) => f.id),
          parked: state.triage.parked.slice(0, 20).map((f) => ({
            rule: f.rule, reason: f.reason,
          })),
          qualityGate: state.qualityGate,
        },
      });
      if (!handoff.ok) {
        for (const finding of state.triage.approved) {
          if (ledger.has(`fix:${finding.id}`)) continue;
          ledger.append({
            type: "finding.parked",
            findingId: finding.id,
            rule: finding.rule,
            file: finding.file,
            line: finding.line,
            reason: `triage-reviewer hand-off failed (${handoff.reason}); parked fail-closed, model output never trusted for safety decisions`,
          });
        }
        return counts;
      }
    }
    for (const finding of state.triage.approved) {
      if (ledger.has(`fix:${finding.id}`)) continue;
      if (interrupted.has(finding.id)) {
        ledger.append({
          type: "finding.parked",
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          attemptId: interruptedEvents.find((e) => e.findingId === finding.id)?.attemptId,
          reason: "interrupted during fix; partial work preserved for human review, not retried",
        });
        continue;
      }
      if (hangAtFix) {
        ledger.append({ type: "fix.hanging", findingId: finding.id });
        await new Promise(() => setInterval(() => {}, 1000));
      }
      // Per-attempt isolation: fixer and tests run only in a
      // detached worktree candidate. The original target is never
      // mutated by the agent; dirty/unsupported targets park fail-closed.
      const attemptId = randomUUID();
      const state0 = targetState(targetDir);
      if (!state0.supported) {
        ledger.append({
          type: "finding.parked",
          attemptId,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: state0.reason,
        });
        continue;
      }
      let candidateDir;
      try {
        candidateDir = createCandidate({
          targetDir, runDir, attemptId, head: state0.head,
        });
      } catch (error) {
        ledger.append({
          type: "finding.parked",
          attemptId,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: `candidate isolation failed; parked: ${error.message}`,
        });
        continue;
      }
      const beforeCount = countRuleInFile(candidateDir, finding);
      // Persist attempt identity and candidate location BEFORE mutation,
      // so an interrupted candidate is preserved for review, not repeated.
      ledger.append({
        type: "fix.in_progress",
        attemptId,
        candidateDir,
        baseCommit: state0.head,
        findingId: finding.id,
        rule: finding.rule,
        file: finding.file,
        line: finding.line,
      });
      let result;
      try {
        result = await fixer({ finding, targetDir: candidateDir, originalTargetDir: targetDir });
      } catch (error) {
        ledger.append({
          type: "finding.parked",
          attemptId,
          candidateDir,
          candidateRetained: true,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: `fixer threw (${error.message}); candidate retained exactly as left for human review`,
        });
        continue;
      }
      if (result.status === "parked") {
        ledger.append({
          type: "finding.parked",
          attemptId,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: result.reason,
          candidateDir,
          candidateRetained: true,
        });
        continue;
      }
      if (result.status !== "completed") {
        ledger.append({
          type: "fix.blocked",
          attemptId,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: result.reason,
          candidateDir,
          candidateRetained: true
        });
        counts.blocked++;
        continue;
      }
      let changes;
      try {
        changes = candidateChanges(candidateDir);
      } catch (error) {
        changes = { changedFiles: [], patch: null, error: error.message };
      }
      if (changes.error) {
        ledger.append({
          type: "finding.parked",
          attemptId,
          candidateDir,
          candidateRetained: true,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: `candidate changes could not be captured as a patch (${changes.error}); candidate retained for review, nothing omitted silently`,
        });
        continue;
      }
      const fullDiff = { patch: changes.patch, changedFiles: changes.changedFiles };
      // Materialize the captured tree separately; scan/tests run there,
      // never in the retained candidate or original.
      let verifyDir;
      try {
        verifyDir = materializeVerification({
          targetDir, runDir, attemptId, treeOid: changes.treeOid,
        });
      } catch (error) {
        ledger.append({
          type: "finding.parked",
          attemptId,
          candidateDir,
          candidateRetained: true,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: `could not materialize captured tree for verification (${error.message}); parked, candidate retained`,
        });
        continue;
      }
      const manifestPath = join(verifyDir, "package.json");
      let missingDeps = false;
      if (existsSync(manifestPath)) {
        try {
          const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
          const deps = { ...manifest.dependencies, ...manifest.devDependencies };
          missingDeps = Object.keys(deps).length > 0 &&
            !existsSync(join(verifyDir, "node_modules"));
        } catch { missingDeps = false; }
      }
      if (missingDeps) {
        ledger.append({
          type: "finding.parked",
          attemptId,
          candidateDir,
          candidateRetained: true,
          verificationDir: verifyDir,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: "verification tree declares dependencies but node_modules is absent; parked rather than auto-installing",
        });
        continue;
      }
      const verifyDigestBefore = directoryDigest(verifyDir);
      let verdict;
      try {
        verdict = verifyFix({
          finding,
          targetDir: verifyDir,
          diff: fullDiff,
          qualityGate: state.qualityGate,
          beforeCount
        });
      } catch (error) {
        ledger.append({
          type: "finding.parked",
          attemptId,
          candidateDir,
          candidateRetained: true,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: `verification threw (${error.message}); candidate retained exactly as left for human review, no rollback performed`,
        });
        continue;
      }
      const verifyDigestAfter = directoryDigest(verifyDir);
      const rescanCount = countRuleInFile(verifyDir, finding);
      if (verifyDigestAfter !== verifyDigestBefore ||
          (verdict.passed && rescanCount >= beforeCount)) {
        ledger.append({
          type: "finding.parked",
          attemptId,
          candidateDir,
          candidateRetained: true,
          verificationDir: verifyDir,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: "verification workspace mutated during scan/tests or finding reappeared on rescan; parked, workspaces preserved. Before/after checks cannot rule out test-time ABA.",
        });
        continue;
      }
      if (model) {
        const handoff = await runRoleHandoff({
          model, role: "verifier-reviewer", ledger,
          evidence: {
            finding: { rule: finding.rule, file: finding.file, line: finding.line },
            verdict: {
              passed: verdict.passed, findingGone: verdict.findingGone,
              testsRan: verdict.tests.ran, testsPassed: verdict.tests.passed,
              gateChecked: verdict.gateChecked, gateStale: verdict.gateStale,
              reasons: verdict.reasons.slice(0, 5),
            },
            changedFiles: fullDiff.changedFiles.slice(0, 20),
            patchSha256: createHash("sha256").update(fullDiff.patch).digest("hex"),
          },
        });
        if (!handoff.ok) {
          ledger.append({
            type: "finding.parked",
            attemptId,
            candidateDir,
            candidateRetained: true,
            findingId: finding.id,
            rule: finding.rule,
            file: finding.file,
            line: finding.line,
            reason: `verifier-reviewer hand-off failed (${handoff.reason}); candidate retained exactly as left, not verified on model say-so`,
          });
          continue;
        }
      }
      if (verdict.passed) {
        mkdirSync(join(runDir, "patches"), { recursive: true });
        writeFileSync(
          join(runDir, "patches", `${finding.id}.patch`),
          fullDiff.patch
        );
        ledger.append({
          type: "fix.verified",
          attemptId,
          findingId: finding.id,
          idempotencyKey: `fix:${finding.id}`,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          changedFiles: fullDiff.changedFiles,
          patchSha256: createHash("sha256").update(fullDiff.patch).digest("hex"),
          treeOid: changes.treeOid,
          verificationDir: verifyDir,
          candidateDir,
          candidateRetained: true,
          gateChecked: verdict.gateChecked,
          appliedToOriginal: false
        });
        counts.fixed++;
      } else {
        // No automatic rollback/reset/deletion anywhere: on verification
        // rejection the candidate is parked and retained exactly as the
        // fixer left it, for human inspection. Original never mutated.
        ledger.append({
          type: "finding.parked",
          attemptId,
          candidateDir,
          candidateRetained: true,
          findingId: finding.id,
          rule: finding.rule,
          file: finding.file,
          line: finding.line,
          reason: `verification failed (${verdict.reasons.join("; ")}); candidate retained exactly as left for human review, no rollback performed`,
        });
      }
    }
    return counts;
  };

  const write_report = async () => {
    if (model) {
      const summary0 = summarize(ledger.events());
      await runRoleHandoff({
        model, role: "reporter", ledger,
        evidence: {
          summary: {
            findings: summary0.findings, fixed: summary0.fixed,
            blocked: summary0.blocked, parked: summary0.parked,
          },
          qualityGate: state.qualityGate,
          gateNote: "gate NOT CHECKED for local candidate changes unless fresh candidate-commit analysis exists",
        },
      });
    }
    const events = ledger.events();
    writeFileSync(reportPath, morningReport(events, { qualityGate: state.qualityGate }));
    writeFileSync(
      join(runDir, "morning-report.html"),
      morningReportHtml(events, { qualityGate: state.qualityGate })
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
      outputStep("final", { inputFrom: "nodes.write_report.output" })
    ]
  }).workflow;

  tools.register(tool({ name: "scout", description: "Find findings and quality gate status", inputSchema: { cycle: "string" }, execute: scout }));
  tools.register(tool({ name: "triage", description: "Select findings for fixing", inputSchema: { cycle: "string" }, execute: triage }));
  tools.register(tool({ name: "fix_and_verify", description: "Run Tirion fixer and verify changes", inputSchema: { cycle: "string" }, execute: fix_and_verify }));
  tools.register(tool({ name: "write_report", description: "Create morning report", inputSchema: { cycle: "string" }, execute: write_report }));

  const providers = new ProviderRegistry();
  if (model) providers.register(model);
  const runtime = new OmegaRuntime({ tools, providers });
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [],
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
