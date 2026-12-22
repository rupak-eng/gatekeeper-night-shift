// report.mjs — morning report from ledger facts only.
// Implemented directly from docs/tirion-prompts/17-report-small.md after
// repeated Tirion/Groq ITPM 413 failures truncated its writes (21 Dec 2026).
// Counts are deduplicated by finding; an unchecked quality gate is stated.
import { summarize } from "./ledger.mjs";

const mdEscape = (text) => String(text ?? "").replaceAll("|", "\\|");
const esc = (text) => String(text ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const locOf = (e) => (e.file ? `${e.file}:${e.line}` : "unknown");
const reasonOf = (e) => e.reason ?? "no reason recorded";

function dedupeLatest(events, type) {
  const byId = new Map();
  const anonymous = [];
  for (const event of events) {
    if (event.type !== type) continue;
    if (event.findingId) byId.set(event.findingId, event);
    else anonymous.push(event);
  }
  return [...byId.values(), ...anonymous];
}

function verdict(fixed, blocked) {
  if (fixed > 0 && blocked === 0) return "Clean shift: every approved fix verified locally in an isolated candidate (not applied to the original, not merged).";
  if (fixed > 0) return "Useful shift, with blocked work that needs a human.";
  if (blocked > 0) return "Rough shift: nothing verified, blockers below.";
  return "Quiet shift: nothing safe to auto-fix.";
}

function gateLine(events, qualityGate) {
  let gate = qualityGate;
  if (gate === undefined) {
    const latest = [...events].reverse().find((e) => e.type === "gate.status");
    gate = latest?.qualityGate ?? null;
  }
  if (gate === "OK") {
    return "Quality gate: OK on SonarQube Cloud at scout time. That analysis predates these local changes; it is not a gate result for them.";
  }
  if (gate !== null && gate !== undefined) {
    return `Quality gate: ${gate} on SonarQube Cloud at scout time — fixes are refused while it is not OK.`;
  }
  return "Quality gate: NOT CHECKED (no fresh SonarQube Cloud analysis tied to these changes) — verified means local rescan + tests only.";
}

export function morningReport(events, {
  title = "Gatekeeper Night Shift — morning report",
  qualityGate,
} = {}) {
  const s = summarize(events);
  const fixed = dedupeLatest(events, "fix.verified");
  const blocked = dedupeLatest(events, "fix.blocked");
  const parked = dedupeLatest(events, "finding.parked");
  const rolledBack = dedupeLatest(events, "fix.rolled_back");
  const L = [];
  L.push(`# ${mdEscape(title)}`, "");
  L.push(`Shift: \`${s.startedAt}\` → \`${s.endedAt}\``, "");
  L.push(`**Verdict:** ${verdict(s.fixed, s.blocked)}`, "");
  L.push(
    `Cycles: ${s.cycles} · Findings: ${s.findings} unique · Fixed: ${s.fixed} · ` +
    `Blocked: ${s.blocked} unique (${s.blockedAttempts} attempts) · ` +
    `Parked for a human: ${s.parked} · Rolled back: ${s.rolledBack}`,
  );
  L.push(gateLine(events, qualityGate), "");
  L.push("## Verified in isolated candidate (local checks only; not applied, not merged)");
  if (fixed.length > 0) {
    for (const e of fixed) L.push(`- ${mdEscape(e.rule ?? "issue")} — \`${locOf(e)}\``);
  } else L.push("_None._");
  L.push("", "## Blocked");
  if (blocked.length > 0) {
    for (const e of blocked) L.push(`- ${mdEscape(locOf(e))}: ${mdEscape(reasonOf(e))}`);
  } else L.push("_None._");
  L.push("", "## Needs a human");
  if (parked.length > 0) {
    for (const e of parked.slice(0, 10)) {
      L.push(`- ${mdEscape(locOf(e))}: ${mdEscape(reasonOf(e))}`);
    }
    if (parked.length > 10) L.push(`- …and ${parked.length - 10} more`);
  } else L.push("_None._");
  L.push("", "## What went wrong");
  const wrong = [
    ...blocked.map((e) => `- blocked ${mdEscape(locOf(e))}: ${mdEscape(reasonOf(e))}`),
    ...rolledBack.map((e) => `- rolled back ${mdEscape(locOf(e))}: ${mdEscape(reasonOf(e))}`),
  ];
  L.push(wrong.length > 0 ? wrong.join("\n") : "Nothing. Suspicious, but the ledger says so.");
  L.push("", "---", "");
  L.push("Nothing was merged or applied to the original target by the crew. Verified fixes are patches for a human to review and apply; an unchecked Sonar gate means no gated claim is made.");
  L.push("");
  return L.join("\n");
}

export function morningReportHtml(events, options = {}) {
  const title = options.title ?? "Gatekeeper Night Shift — morning report";
  const body = esc(morningReport(events, options)).replaceAll("\n", "<br>\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { background: #0d1117; color: #c9d1d9; font: 15px/1.6 -apple-system, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 2rem 1rem; }
  .wrap { max-width: 760px; margin: 0 auto; }
  pre { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 1rem; overflow-x: auto; white-space: pre-wrap; word-wrap: break-word; }
</style>
</head>
<body>
<div class="wrap">
<pre>${body}</pre>
</div>
</body>
</html>
`;
}
