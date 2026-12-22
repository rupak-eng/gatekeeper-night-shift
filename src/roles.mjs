// Genuine Omega model-backed role hand-offs. Each role is an explicit
// Omega agentStep run through AgentWorkflowRunner with bounded, actual
// evidence. Model output is advisory only: every safety/verification
// decision is independently enforced by deterministic code, and invalid
// or failed hand-offs park work rather than being trusted.
import {
  AgentWorkflowRunner, OmegaRuntime, ProviderRegistry,
  agentStep, defineWorkflow, inputStep, outputStep,
} from "@future-agi/omega-core";
import { createHash } from "node:crypto";

export const ROLES = {
  "triage-reviewer": "Review scout/triage evidence. You cannot approve fixes; deterministic policy already decided. Reply ONLY with JSON {\"summary\": string, \"concerns\": string[]}.",
  "verifier-reviewer": "Review verification evidence. You cannot pass or fail a fix; deterministic verification already decided. Reply ONLY with JSON {\"summary\": string, \"concerns\": string[]}.",
  reporter: "Summarise the morning report evidence honestly, admitting failures. Reply ONLY with JSON {\"summary\": string, \"concerns\": string[]}.",
};

const MAX_EVIDENCE_CHARS = 6000;

export function boundedEvidence(evidence) {
  const json = JSON.stringify(evidence);
  if (json.length <= MAX_EVIDENCE_CHARS) return evidence;
  return { truncated: true, preview: json.slice(0, MAX_EVIDENCE_CHARS) };
}

export function validateRoleOutput(text) {
  if (typeof text !== "string" || text.length === 0 || text.length > 4000) {
    return { ok: false, reason: "empty or oversized model output" };
  }
  let parsed;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    return { ok: false, reason: "model output is not valid JSON" };
  }
  if (typeof parsed?.summary !== "string" || parsed.summary.length > 500 ||
      !Array.isArray(parsed.concerns) || parsed.concerns.length > 5 ||
      parsed.concerns.some((c) => typeof c !== "string" || c.length > 200)) {
    return { ok: false, reason: "model output does not match {summary, concerns[]} bounds" };
  }
  return { ok: true, value: parsed };
}

export async function runRoleHandoff({ model, role, evidence, ledger }) {
  if (!model || model.id === "echo") {
    return { ok: false, offline: true, reason: "offline mode: no live model configured (Echo is not a live agent)" };
  }
  const bounded = boundedEvidence(evidence);
  const evidenceHash = createHash("sha256")
    .update(JSON.stringify({ role, bounded })).digest("hex").slice(0, 16);
  const prior = ledger?.events().find(
    (e) => e.type === "agent.handoff" && e.role === role && e.evidenceHash === evidenceHash,
  );
  if (prior) return { ok: true, resumed: true, value: prior.value };
  const spec = {
    id: role,
    name: role,
    instructions: ROLES[role],
    model: model.id,
    tools: [],
  };
  const workflow = defineWorkflow({
    id: `gatekeeper-${role}`,
    name: `Gatekeeper ${role}`,
    steps: [
      inputStep(),
      agentStep(role, spec, {
        input: `Evidence (bounded JSON): ${JSON.stringify(bounded)}`,
      }),
      outputStep("final", { inputFrom: `nodes.${role}.content` }),
    ],
  }).workflow;
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(model),
  });
  const runner = new AgentWorkflowRunner({ runtime, agents: [spec] });
  let run;
  try {
    run = await runner.run(workflow, { input: { role } });
  } catch (error) {
    ledger?.append({ type: "agent.handoff_failed", role, evidenceHash, reason: error.message });
    return { ok: false, reason: `model hand-off failed: ${error.message}` };
  }
  const text = run.output ?? run.state?.nodes?.[role]?.content ?? "";
  const validated = validateRoleOutput(typeof text === "string" ? text : JSON.stringify(text));
  if (run.status !== "succeeded" || !validated.ok) {
    const reason = validated.ok ? `workflow status ${run.status}` : validated.reason;
    ledger?.append({ type: "agent.handoff_failed", role, evidenceHash, reason });
    return { ok: false, reason };
  }
  ledger?.append({
    type: "agent.handoff", role, evidenceHash, model: model.id, value: validated.value,
  });
  return { ok: true, value: validated.value };
}
