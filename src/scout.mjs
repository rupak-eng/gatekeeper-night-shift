// Scout module: finds tech-debt findings in a target repository
// through a local heuristic scan and via the SonarQube Cloud API.

import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { findingId } from "./ledger.mjs";

// Rules the scout checks. `safe` marks mechanically reversible changes.
export const RULES = [
  { rule: "javascript:S3504", severity: "MINOR", effortMinutes: 2, safe: true, description: "var declaration; prefer let or const" },
  { rule: "javascript:S1440", severity: "MAJOR", effortMinutes: 5, safe: true, description: "== or != used; prefer === or !==" },
  { rule: "javascript:S106", severity: "MINOR", effortMinutes: 2, safe: true, description: "console.log call left in code" },
  { rule: "javascript:S1481", severity: "MINOR", effortMinutes: 5, safe: false, description: "unused local variable" },
  { rule: "javascript:S1135", severity: "INFO", effortMinutes: 10, safe: false, description: "TODO or FIXME comment" },
  { rule: "javascript:S1523", severity: "CRITICAL", effortMinutes: 30, safe: false, description: "eval or new Function dynamic code" },
  { rule: "javascript:S3776", severity: "MAJOR", effortMinutes: 45, safe: false, description: "high branch count in one file" }
];

// Directories never descended into during the local walk.
const SKIP_DIRS = new Set(["node_modules", ".git", "runs", "coverage"]);
const CODE_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
// Severity ranking used when ordering merged findings.
const SEVERITY_ORDER = { CRITICAL: 0, MAJOR: 1, MINOR: 2, INFO: 3 };

// Per-line rule checks; each pattern is keyed by SonarQube rule id.
const LINE_PATTERNS = {
  "javascript:S3504": /^\s*var\s/,
  "javascript:S1440": /[^=!<>]==[^=]|!=[^=]/,
  "javascript:S106": /console\.log\(/,
  "javascript:S1523": /\beval\s*\(|new\s+Function\s*\(/,
  "javascript:S1135": /\b(TODO|FIXME)\b/
};

// Recursively collect code files, skipping noisy directories.
function collectFiles(dir, root, onSkip) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    // Unreadable directory: record and keep scanning the rest.
    onSkip?.({ file: relative(root, dir) || ".", reason: `unreadable directory: ${error.code ?? error.message}` });
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        out.push(...collectFiles(resolve(dir, entry.name), root, onSkip));
      }
    } else if (CODE_EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf(".")))) {
      out.push(relative(root, resolve(dir, entry.name)).split("\\").join("/"));
    }
  }
  return out;
}

// Parse simple effort strings like "45min" or "1h" into minutes.
function parseEffort(value) {
  const match = /^(\d+)\s*(min|h)$/i.exec(value ?? "");
  if (!match) {
    return 10;
  }
  const amount = Number(match[1]) || 1;
  return /h$/i.test(value) ? amount * 60 : amount;
}

// Local regex scan of one file; S1481 needs whole-file context, S3776 is per file.
function scanFile(filePath, content) {
  const lines = content.split("\n");
  const findings = [];
  const push = (rule, line, message) => {
    const meta = RULES.find((r) => r.rule === rule);
    findings.push({
      id: findingId({ rule, file: filePath, line, message }),
      rule,
      severity: meta.severity,
      effortMinutes: meta.effortMinutes,
      safe: meta.safe,
      file: filePath,
      line,
      message,
      source: "local-scan"
    });
  };
  const identCounts = new Map();
  lines.forEach((text, index) => {
    for (const [rule, pattern] of Object.entries(LINE_PATTERNS)) {
      if (pattern.test(text)) {
        push(rule, index + 1, RULES.find((r) => r.rule === rule).description);
      }
    }
    const declare = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/.exec(text);
    if (declare) {
      const name = declare[1];
      identCounts.set(name, (identCounts.get(name) ?? 0) + 1);
    }
  });
  for (const [name, count] of identCounts) {
    if (count === 1) {
      const word = new RegExp(`\\b${name}\\b`).test(content);
      if (word) {
        const used = new RegExp(`\\b${name}\\b`).test(content.replace(declarePattern(name), ""));
        if (!used && !namedExport(content, name)) {
          const line = lines.findIndex((t) => new RegExp(`\\b(?:const|let)\\s+${name}\\s*=`).test(t)) + 1;
          push("javascript:S1481", line, `unused local variable: ${name}`);
        }
      }
    }
  }
  const branchCount = (content.match(/\b(if|for|while|case)\b|\|\||&&/g) ?? []).length;
  if (branchCount > 12) {
    push("javascript:S3776", 1, `${branchCount} branch points: high complexity`);
  }
  return findings;
}

// Build the regex that matches the single declaration line of a name.
function declarePattern(name) {
  return new RegExp(`^\\s*(?:const|let)\\s+${name}\\s*=.*$`, "m");
}

// Whether the file exports a given identifier (binding or named export).
function namedExport(content, name) {
  const asBinding = new RegExp(`^\\s*export\\s+(?:const|let|var|function|class)\\s+${name}\\b`, "m");
  const inBraces = new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`, "m");
  return asBinding.test(content) || inBraces.test(content);
}

// Entry point for the local scan of a target directory.
export function scanTarget(targetDir, { onSkip } = {}) {
  const root = resolve(targetDir);
  const files = collectFiles(root, root, onSkip);
  const findings = [];
  for (const file of files) {
    let content;
    try {
      content = readFileSync(resolve(root, file), "utf8");
    } catch (error) {
      // Unreadable/broken entry: record and keep scanning the rest.
      onSkip?.({ file, reason: `unreadable file: ${error.code ?? error.message}` });
      continue;
    }
    findings.push(...scanFile(file, content));
  }
  return findings;
}

// Map one SonarQube issue payload to the shared finding shape.
function mapIssue(issue) {
  const rule = issue.rule ?? "javascript:unknown";
  const meta = RULES.find((r) => r.rule === rule);
  const component = issue.component ?? "";
  const file = component.slice(component.lastIndexOf(":") + 1);
  return {
    id: findingId({ rule, file, line: issue.line ?? 1, message: issue.message ?? "" }),
    rule,
    severity: issue.severity ?? "MINOR",
    effortMinutes: meta ? meta.effortMinutes : parseEffort(issue.effort),
    safe: meta ? meta.safe : false,
    file,
    line: issue.line ?? 1,
    message: issue.message,
    source: "sonarqube"
  };
}

// Fetch open issues plus the project quality gate status from Sonar Cloud.
export async function fetchSonarIssues({ baseUrl = "https://sonarcloud.io", token, projectKey, fetchImpl = fetch } = {}) {
  if (!token || !projectKey) {
    return { configured: false, issues: [], qualityGate: null };
  }
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  const [issuesRes, gateRes] = await Promise.all([
    fetchImpl(`${baseUrl}/api/issues/search?componentKeys=${projectKey}&resolved=false&ps=100`, auth),
    fetchImpl(`${baseUrl}/api/qualitygates/project_status?projectKey=${projectKey}`, auth)
  ]);
  if (!issuesRes.ok) {
    throw new Error(`SonarQube issues request failed: ${issuesRes.status}`);
  }
  if (!gateRes.ok) {
    throw new Error(`SonarQube quality gate request failed: ${gateRes.status}`);
  }
  const { issues = [] } = await issuesRes.json();
  const gate = await gateRes.json();
  return {
    configured: true,
    issues: issues.map(mapIssue),
    qualityGate: gate.projectStatus?.status ?? null
  };
}

// Merge local and SonarQube findings, deduping (
// Merge local and SonarQube findings; SonarQube wins on rule+file+line.
export function mergeFindings(local, remote) {
  const byKey = new Map();
  for (const finding of [...local, ...remote]) {
    const key = `${finding.rule}|${finding.file}|${finding.line}`;
    const existing = byKey.get(key);
    if (!existing || finding.source === "sonarqube") {
      byKey.set(key, finding);
    }
  }
  return [...byKey.values()].sort((a, b) =>
    (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
    a.file.localeCompare(b.file) || a.line - b.line);
}
