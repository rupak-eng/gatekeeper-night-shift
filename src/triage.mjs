// triage.mjs — hard policy deciding which SonarQube findings the night
// crew may auto-fix with a per-finding Tirion prompt. This is the single
// source of truth: an LLM never overrides it.

// Mechanical rules that are safe to auto-prompt without a second look.
export const AUTO_FIX_RULES = new Set([
  "javascript:S3504",
  "javascript:S1440",
  "javascript:S106",
]);

// Severity order for approvals: CRITICAL first, then MAJOR, MINOR, INFO.
const SEVERITY_RANK = { CRITICAL: 0, MAJOR: 1, MINOR: 2, INFO: 3 };

// Sort approved by severity (worst first), then effortMinutes ascending,
// with the id as a deterministic tie-break so output never shifts by luck.
function sortApproved(approved) {
  const rank = (f) => SEVERITY_RANK[f.severity] ?? Number.MAX_SAFE_INTEGER;
  return approved.slice().sort((a, b) =>
    rank(a) - rank(b) ||
    (a.effortMinutes ?? Infinity) - (b.effortMinutes ?? Infinity) ||
    String(a.id).localeCompare(String(b.id))
  );
}

// First match wins, so the reasons are reported in priority order.
function parkReason(finding, alreadyDone) {
  if (alreadyDone.has(finding.id)) return "already fixed in an earlier cycle";
  if (!AUTO_FIX_RULES.has(finding.rule)) return "rule is not allow-listed for auto-fix";
  if (finding.safe !== true) return "marked unsafe by scout";
  return "nightly fix budget reached";
}

/**
 * Triage a scout report into auto-fixable and parked buckets.
 *
 * @param {Array<object>} findings scout findings
 * @param {object} [options]
 * @param {number} [options.maxFixes=5] nightly auto-fix budget
 * @param {Set<string>} [options.alreadyDone] ids fixed in earlier cycles
 * @returns {{approved: Array<object>, parked: Array<object>}}
 */
export function triageFindings(findings, { maxFixes = 5, alreadyDone = new Set() } = {}) {
  const approved = [];
  const parked = [];

  for (const finding of findings) {
    if (alreadyDone.has(finding.id) ||
        !AUTO_FIX_RULES.has(finding.rule) ||
        finding.safe !== true) {
      parked.push({ ...finding, decision: "parked", reason: parkReason(finding, alreadyDone) });
    } else if (approved.length >= maxFixes) {
      // Over the budget: park the reason, keep input order.
      parked.push({ ...finding, decision: "parked", reason: "nightly fix budget reached" });
    } else {
      approved.push({
        ...finding,
        decision: "approved",
        reason: "allow-listed mechanical rule",
      });
    }
  }

  return { approved: sortApproved(approved), parked };
}

/**
 * Build the exact prompt for one finding's fix prompt. Scope is tight:
 * one rule, one file, one line, smallest possible change.
 *
 * @param {object} finding
 * @returns {string} prompt text for the per-finding fix run
 */
export function fixPrompt(finding) {
  return [
    `Fix exactly this one SonarQube issue (rule ${finding.rule}) in ${finding.file} at line ${finding.line}:`,
    `"${finding.message}".`,
    `Edit only ${finding.file} at that line, with the smallest change that addresses the message.`,
    "Do not change behavior or add dependencies; keep the full test suite passing.",
    "Then stop.",
  ].join("\n");
}