import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, summarize, findingId } from "../src/ledger.mjs";
import { scanTarget, mergeFindings } from "../src/scout.mjs";
import { triageFindings, fixPrompt } from "../src/triage.mjs";
import { morningReport } from "../src/report.mjs";
import { runCycle } from "../src/workflow.mjs";
import { spawnSync } from "node:child_process";

const tmp = () => mkdtempSync(join(tmpdir(), "gatekeeper-"));

test("ledger appends, idempotency, checkpoint, summarize", () => {
  const ledger = new Ledger(join(tmp(), "run"));
  ledger.append({ type: "cycle.start" });
  ledger.append({ type: "fix.verified", findingId: "abc", idempotencyKey: "fix:abc" });
  assert.equal(ledger.events().length, 2);
  assert.equal(ledger.has("fix:abc"), true);
  assert.equal(ledger.has("fix:nope"), false);
  ledger.saveCheckpoint({ workflowRunId: "r1", checkpoint: { phase: "running", superstep: 2 } });
  assert.equal(ledger.loadCheckpoint().checkpoint.superstep, 2);
  const summary = summarize(ledger.events());
  assert.equal(summary.cycles, 1);
  assert.equal(summary.fixed, 1);
  assert.equal(findingId({ rule: "r", file: "f", line: 1, message: "m" }).length, 16);
});

test("scout finds debt; merge prefers sonarqube", () => {
  const dir = tmp();
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "a.mjs"), [
    "var x = 1;",
    "export const eq = (a) => a == 1;",
    "console.log(x);",
    "// TODO later",
    "export const run = (code) => eval(code);",
  ].join("\n"));
  const findings = scanTarget(dir);
  const rules = new Set(findings.map((f) => f.rule));
  for (const rule of ["javascript:S3504", "javascript:S1440", "javascript:S106", "javascript:S1135", "javascript:S1523"]) {
    assert.ok(rules.has(rule), `missing ${rule}`);
  }
  assert.ok(findings.every((f) => f.id && typeof f.safe === "boolean"));
  const local = findings.find((f) => f.rule === "javascript:S3504");
  const merged = mergeFindings(findings, [{ ...local, source: "sonarqube" }]);
  assert.equal(merged.filter((f) => f.rule === local.rule && f.line === local.line).length, 1);
  assert.equal(merged.find((f) => f.line === local.line).source, "sonarqube");
});

test("triage allow-list, parked reasons, budget, prompt", () => {
  const mk = (id, rule, safe) => ({ id, rule, safe, file: "src/a.mjs", line: 1, severity: "MINOR", effortMinutes: 2, message: "m" });
  const findings = [
    mk("1", "javascript:S3504", true),
    mk("2", "javascript:S1523", false),
    mk("3", "javascript:S1440", true),
    mk("4", "javascript:S106", true),
  ];
  const { approved, parked } = triageFindings(findings, { maxFixes: 2, alreadyDone: new Set(["4"]) });
  assert.deepEqual(approved.map((f) => f.id).sort(), ["1", "3"]);
  assert.ok(parked.find((f) => f.id === "2").reason.includes("allow-listed"));
  assert.ok(parked.find((f) => f.id === "4").reason.includes("already fixed"));
  const budgeted = triageFindings(findings, { maxFixes: 1 });
  assert.ok(budgeted.parked.some((f) => f.reason.includes("budget")));
  const prompt = fixPrompt(findings[0]);
  assert.ok(prompt.includes("javascript:S3504") && prompt.includes("src/a.mjs"));
});

test("morning report admits blocked work, nothing merged", () => {
  const report = morningReport([
    { type: "cycle.start", ts: "2026-12-20T00:00:00Z" },
    { type: "fix.blocked", ts: "2026-12-20T01:00:00Z", reason: "tirion unavailable", finding: { file: "a.js", line: 1 }, file: "a.js", line: 1 },
  ]);
  assert.ok(report.includes("Blocked: 1"));
  assert.ok(report.includes("tirion unavailable"));
  assert.ok(report.includes("Nothing was merged"));
});

test("runCycle end-to-end with scripted fake fixer is idempotent", async () => {
  const target = tmp();
  const runDir = join(tmp(), "run");
  mkdirSync(join(target, "src"), { recursive: true });
  writeFileSync(join(target, "package.json"), JSON.stringify(
    { name: "t", type: "module", scripts: { test: "node -e \"process.exit(0)\"" } }));
  const file = join(target, "src", "a.mjs");
  writeFileSync(file, "var x = 1;\nexport const getX = () => x;\n");
  let calls = 0;
  // Test double only: the real path hands the fix to Tirion headless.
  const fakeFixer = async ({ targetDir: candidate }) => {
    calls++;
    const candidateFile = join(candidate, "src", "a.mjs");
    writeFileSync(candidateFile, readFileSync(candidateFile, "utf8").replace("var x", "const x"));
    return { status: "completed", exitCode: 0, stdout: "", stderr: "", reason: null,
      diff: { patch: "fake patch", changedFiles: ["src/a.mjs"] } };
  };
  spawnSync("git", ["-C", target, "init", "-q"]);
  spawnSync("git", ["-C", target, "add", "-A"]);
  spawnSync("git", ["-C", target, "-c", "user.email=t@t.invalid", "-c", "user.name=t", "commit", "-qm", "init"]);
  const first = await runCycle({ targetDir: target, runDir, fixer: fakeFixer });
  assert.match(readFileSync(file, "utf8"), /var x/, "original target unchanged by agent");
  assert.equal(first.summary.fixed, 1);
  assert.ok(existsSync(join(runDir, "morning-report.md")));
  const second = await runCycle({ targetDir: target, runDir, fixer: fakeFixer });
  assert.equal(second.summary.fixed, 1, "second cycle must not fix again");
  assert.equal(calls, 1);
});
