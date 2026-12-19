// Morning report: ledger facts only, blocked work admitted up front.
import { summarize } from "./ledger.mjs";

function mdEscape(text) {
  return String(text ?? "").replaceAll("|", "\\|");
}
function esc(text) {
  return String(text ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
function locOf(event) {
  const f = event.finding ?? {};
  return f.file ? `${f.file}:${f.line}` : (event.file ? `${event.file}:${event.line}` : "unknown");
}
function ruleOf(event) {
  return event.finding?.rule ?? event.rule ?? "issue";
}
function reasonOf(event) {
  return event.reason ?? "no reason recorded";
}
function verdict(fixed, blocked) {
  if (fixed > 0 && blocked === 0) return "Clean shift: every approved fix verified.";
  if (fixed > 0) return "Useful shift, with blocked work that needs a human.";
  if (blocked > 0) return "Rough shift: nothing verified, blockers below.";
  return "Quiet shift: nothing safe to auto-fix.";
}
function countsBlock(s) {
  return `Cycles: ${s.cycles} · Findings: ${s.findings} · Fixed: ${s.fixed} · Blocked: ${s.blocked} · Parked for a human: ${s.parked} · Rolled back: ${s.rolledBack}`;
}

export function morningReport(events, { title = "Gatekeeper Night Shift — morning report" } = {}) {
  const base = summarize(events);
  const s = {
    ...base,
    verified: base.fixed,
    verifiedEvents: events.filter((e) => e.type === "fix.verified"),
    blockedEvents: events.filter((e) => e.type === "fix.blocked"),
    parkedEvents: events.filter((e) => e.type === "finding.parked"),
    rollbackEvents: events.filter((e) => e.type === "fix.rolled_back"),
  };
  const L = [];
  L.push(`# ${mdEscape(title)}`);
  L.push("");
  L.push(`Shift: \`${s.startedAt}\` → \`${s.endedAt}\``);
  L.push("");
  L.push(`**Verdict:** ${verdict(s.fixed, s.blocked)}`);
  L.push("");
  L.push(countsBlock(s));
  L.push("");
  L.push("## Fixed and verified");
  if (s.verified > 0) {
    for (const e of s.verifiedEvents) L.push(`- ${mdEscape(ruleOf(e))} — \`${locOf(e)}\``);
  } else L.push("_None._");
  L.push("");
  L.push("## Blocked");
  if (s.blocked > 0) {
    for (const e of s.blockedEvents) L.push(`- ${mdEscape(locOf(e))}: ${mdEscape(reasonOf(e))}`);
  } else L.push("_None._");
  L.push("");
  L.push("## Needs a human");
  if (s.parked > 0) {
    s.parkedEvents.slice(0, 10).forEach((e) => L.push(`- ${mdEscape(locOf(e))}: ${mdEscape(reasonOf(e))}`));
    if (s.parkedEvents.length > 10) L.push(`- …and ${s.parkedEvents.length - 10} more`);
  } else L.push("_None._");
  L.push("");
  L.push("## What went wrong");
  const wrong = [];
  for (const e of s.blockedEvents) wrong.push(`- blocked ${mdEscape(locOf(e))}: ${mdEscape(reasonOf(e))}`);
  for (const e of s.rollbackEvents) wrong.push(`- rolled back ${mdEscape(locOf(e))}: ${mdEscape(reasonOf(e))}`);
  L.push(wrong.length ? wrong.join("\n") : "Nothing. Suspicious, but the ledger says so.");
  L.push("");
  L.push("---");
  L.push("");
  L.push("Nothing was merged by the crew. Verified fixes are patches/PRs for a human to approve.");
  L.push("");
  return L.join("\n");
}

export function morningReportHtml(events, options = {}) {
  const md = morningReport(events, options);
  return renderHtml(md, options.title ?? "Gatekeeper Night Shift — morning report");
}

function renderHtml(md, title) {
  const body = md
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\n", "<br>\n");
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