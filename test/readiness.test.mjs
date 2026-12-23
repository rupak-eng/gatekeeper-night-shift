// Regression tests for the readiness fixes. Isolated temp fixtures only:
// no credentials, no real target, fake fixer / fake Tirion binary.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync,
  symlinkSync, appendFileSync, existsSync, lstatSync, rmSync, utimesSync, statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { Ledger, summarize } from "../src/ledger.mjs";
import { scanTarget } from "../src/scout.mjs";
import { runTirionFix } from "../src/tirion-worker.mjs";
import { verifyFix, snapshotWorktree, rollback } from "../src/verify.mjs";
import { candidateChanges, materializeVerification } from "../src/isolation.mjs";
import { EchoModelProvider } from "@future-agi/omega-core";
import { createHash } from "node:crypto";
import { morningReport } from "../src/report.mjs";
import { resolveBin } from "../src/bin.mjs";
import { runCycle } from "../src/workflow.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gatekeeper-ready-"));
const git = (dir, args) =>
  spawnSync(resolveBin("git"), ["-C", dir, ...args], { encoding: "utf8" });

function makeTarget(files) {
  const dir = tmp();
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(
    { name: "t", type: "module", scripts: { test: "node -e \"process.exit(0)\"" } }));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.email=t@t.invalid", "-c", "user.name=t", "commit", "-qm", "init"]);
  return dir;
}

function fakeTirion(dir) {
  const bin = join(dir, "fake-tirion.sh");
  const argsFile = join(dir, "argv.json");
  writeFileSync(bin,
    `#!/bin/sh\npython3 -c "import json,sys; json.dump(sys.argv[1:], open('${argsFile}','w'))" "$@"\n`);
  chmodSync(bin, 0o755);
  return { bin, argsFile };
}

const finding = {
  id: "x", rule: "javascript:S3504", file: "src/a.mjs", line: 1,
  message: "var declaration",
};

test("resolveBin returns absolute executable paths, rejects bad override", () => {
  assert.ok(resolveBin("git").startsWith("/"));
  assert.ok(existsSync(resolveBin("git")));
  assert.throws(() => resolveBin("git", { GIT_BIN: "relative/git" }), /GIT_BIN/);
  assert.throws(() => resolveBin("git", { GIT_BIN: "/nope/git" }), /GIT_BIN/);
});

test("large file is parked, never a blind write", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/a.mjs"), "var x = 1;\n" + "// pad\n".repeat(1000));
  const { bin, argsFile } = fakeTirion(dir);
  const result = await runTirionFix({ finding, targetDir: dir, tirionBin: bin });
  assert.equal(result.status, "parked");
  assert.match(result.reason, /parked for a human/);
  assert.equal(existsSync(argsFile), false, "Tirion must not be invoked");
});

test("missing/unreadable file is parked, never a blind write", async () => {
  for (const setup of [
    () => {},
    (dir) => mkdirSync(join(dir, "src/a.mjs"), { recursive: true }),
  ]) {
    const dir = tmp();
    mkdirSync(join(dir, "src"));
    setup(dir);
    const { bin, argsFile } = fakeTirion(dir);
    const result = await runTirionFix({ finding, targetDir: dir, tirionBin: bin });
    assert.equal(result.status, "parked");
    assert.equal(existsSync(argsFile), false);
  }
});

test("scout skips unreadable entries and keeps scanning", () => {
  const dir = tmp();
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/ok.mjs"), "var x = 1;\n");
  symlinkSync(join(dir, "src/nope.mjs"), join(dir, "src/broken.mjs"));
  const skips = [];
  const findings = scanTarget(dir, { onSkip: (s) => skips.push(s) });
  assert.ok(findings.some((f) => f.rule === "javascript:S3504"));
  assert.equal(skips.length, 1);
  assert.equal(skips[0].file, "src/broken.mjs");
});

test("torn final ledger record is skipped, corrupt middle still throws", () => {
  const dir = tmp();
  const ledger = new Ledger(dir);
  ledger.append({ type: "cycle.start" });
  ledger.append({ type: "fix.verified", findingId: "a", idempotencyKey: "fix:a" });
  appendFileSync(join(dir, "run.jsonl"), '{"type":"fix.verified","findingId":"ab');
  assert.equal(ledger.events().length, 2);
  assert.equal(ledger.has("fix:a"), true);

  const dir2 = tmp();
  const bad = new Ledger(dir2);
  appendFileSync(join(dir2, "run.jsonl"), "not json\n");
  bad.append({ type: "cycle.start" });
  assert.throws(() => bad.events());
});

test("summarize and report deduplicate by finding", () => {
  const events = [
    { type: "finding", findingId: "a", ts: "t1" },
    { type: "finding", findingId: "a", ts: "t2" },
    { type: "fix.blocked", findingId: "a", file: "src/a.mjs", line: 1, reason: "cap", ts: "t3" },
    { type: "fix.blocked", findingId: "a", file: "src/a.mjs", line: 1, reason: "cap", ts: "t4" },
    { type: "finding.parked", findingId: "b", file: "src/a.mjs", line: 2, reason: "unsafe", ts: "t5" },
  ];
  const s = summarize(events);
  assert.equal(s.findings, 1);
  assert.equal(s.blocked, 1);
  assert.equal(s.blockedAttempts, 2);
  const report = morningReport(events);
  assert.equal(report.split("src/a.mjs:1: cap").length - 1, 2,
    "blocked once in Blocked, once in What went wrong");
  assert.match(report, /Quality gate: NOT CHECKED/);
  assert.match(morningReport(events, { qualityGate: "OK" }), /Quality gate: OK/);
});

test("verifyFix reports gateChecked honestly, gate semantics unchanged", () => {
  const dir = makeTarget({ "src/a.mjs": "const x = 1;\nexport const getX = () => x;\n" });
  const diff = { patch: "", changedFiles: ["src/a.mjs"] };
  const unchecked = verifyFix({ finding, targetDir: dir, diff, qualityGate: null });
  assert.equal(unchecked.gateChecked, false);
  assert.equal(unchecked.passed, true);
  const red = verifyFix({ finding, targetDir: dir, diff, qualityGate: "ERROR" });
  assert.equal(red.gateChecked, false, "scout-time gate is stale, not post-change");
  assert.equal(red.gateStale, true);
  assert.equal(red.passed, false);
});

test("dirty target parks fail-closed; dirty work and original preserved", async () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\nexport const eq = (a) => a == 1;\nexport const getX = () => x;\n",
    "src/notes.mjs": "export const note = 'committed';\n",
  });
  const runDir = join(tmp(), "run");
  writeFileSync(join(dir, "src/notes.mjs"), "export const note = 'my uncommitted work';\n");
  let calls = 0;
  const result = await runCycle({
    targetDir: dir, runDir,
    fixer: async () => { calls += 1; throw new Error("must not run on dirty target"); },
  });
  assert.equal(calls, 0);
  assert.equal(result.summary.fixed, 0);
  assert.match(readFileSync(join(dir, "src/a.mjs"), "utf8"), /var x = 1;/);
  assert.match(readFileSync(join(dir, "src/a.mjs"), "utf8"), /a == 1/);
  assert.equal(
    readFileSync(join(dir, "src/notes.mjs"), "utf8"),
    "export const note = 'my uncommitted work';\n",
  );
  const ledger = new Ledger(runDir);
  assert.ok(ledger.events().some(
    (e) => e.type === "finding.parked" && /dirty or untracked/.test(e.reason)));
});

test("snapshot/rollback removes files created by a failed fix only", () => {
  const dir = makeTarget({ "src/a.mjs": "const x = 1;\n" });
  const snapshot = snapshotWorktree(dir, ["src/a.mjs"]);
  writeFileSync(join(dir, "src/a.mjs"), "const x = 2;\n");
  writeFileSync(join(dir, "src/new.mjs"), "export const n = 1;\n");
  const result = rollback(dir, snapshot, ["src/a.mjs", "src/new.mjs"]);
  assert.equal(result.rolledBack, true);
  assert.equal(readFileSync(join(dir, "src/a.mjs"), "utf8"), "const x = 1;\n");
  assert.equal(existsSync(join(dir, "src/new.mjs")), false);
});

test("pull-the-plug resume does not redo verified work", async () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\nexport const eq = (a) => a == 1;\nexport const getX = () => x;\n",
  });
  const runDir = join(tmp(), "run");
  const file = join(dir, "src/a.mjs");
  const callsFile = join(tmp(), "calls.log");
  const mkFixer = () => async ({ finding: f, targetDir: candidate }) => {
    appendFileSync(callsFile, f.rule + "\n");
    const file = join(candidate, "src/a.mjs");
    let content = readFileSync(file, "utf8");
    content = f.rule === "javascript:S1440"
      ? content.replace("a == 1", "a === 1")
      : content.replace("var x", "const x");
    writeFileSync(file, content);
    return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
  };
  const first = await runCycle({ targetDir: dir, runDir, fixer: mkFixer(), maxFixes: 1 });
  assert.equal(first.summary.fixed, 1);

  const workflowUrl = new URL("../src/workflow.mjs", import.meta.url).href;
  const childScript = join(tmp(), "child.mjs");
  writeFileSync(childScript,
    `import { runCycle } from ${JSON.stringify(workflowUrl)};\n` +
    `await runCycle({ targetDir: ${JSON.stringify(dir)}, runDir: ${JSON.stringify(runDir)}, ` +
    `hangAtFix: true, fixer: async () => { throw new Error("must not run"); } });\n`);
  const child = spawn(process.execPath, [childScript], { stdio: "ignore" });
  const ledger = new Ledger(runDir);
  const deadline = Date.now() + 30000;
  while (!ledger.events().some((e) => e.type === "fix.hanging")) {
    if (Date.now() > deadline) throw new Error("child never hung");
    await new Promise((r) => setTimeout(r, 200));
  }
  const checkpoint = ledger.loadCheckpoint();
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  assert.deepEqual(checkpoint.checkpoint.nextNodeIds, ["fix_and_verify"]);

  const resumed = await runCycle({ targetDir: dir, runDir, fixer: mkFixer() });
  assert.equal(resumed.status, "succeeded");
  assert.equal(resumed.summary.fixed, 2);
  const again = await runCycle({ targetDir: dir, runDir, fixer: mkFixer() });
  assert.equal(again.summary.fixed, 2);
  assert.deepEqual(
    readFileSync(callsFile, "utf8").trim().split("\n"),
    ["javascript:S1440", "javascript:S3504"],
    "each finding fixed exactly once across kill/resume",
  );
});

test("missing test script is not a passed verification", () => {
  const dir = tmp();
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/a.mjs"), "const x = 1;\nexport const getX = () => x;\n");
  const verdict = verifyFix({
    finding, targetDir: dir,
    diff: { patch: "", changedFiles: ["src/a.mjs"] }, qualityGate: null,
  });
  assert.equal(verdict.tests.ran, false);
  assert.equal(verdict.passed, false);
  assert.match(verdict.reasons.join(" "), /no test script/);
});

test("shifted finding is not falsely declared gone", () => {
  const dir = makeTarget({
    "src/a.mjs": "export function f(a) {\n  console.log(a);\n  return a;\n}\n",
  });
  // Finding was console.log at line 3 before a line above was removed;
  // it now sits at line 2. Count is unchanged, so it is still present.
  const shifted = {
    id: "s", rule: "javascript:S106", file: "src/a.mjs", line: 3,
    message: "console.log call left in code",
  };
  const verdict = verifyFix({
    finding: shifted, targetDir: dir,
    diff: { patch: "", changedFiles: ["src/a.mjs"] },
    qualityGate: null, beforeCount: 1,
  });
  assert.equal(verdict.findingGone, false);
  assert.equal(verdict.passed, false);
});

test("crash during mutating fix: partial work preserved, parked, not retried", async () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n",
  });
  const runDir = join(tmp(), "run");
  const file = join(dir, "src/a.mjs");
  const workflowUrl = new URL("../src/workflow.mjs", import.meta.url).href;
  const childScript = join(tmp(), "child.mjs");
  // Child fixer partially mutates the CANDIDATE, then hangs; SIGKILL.
  writeFileSync(childScript,
    `import { writeFileSync } from "node:fs";\n` +
    `import { join } from "node:path";\n` +
    `import { runCycle } from ${JSON.stringify(workflowUrl)};\n` +
    `const fixer = async ({ targetDir }) => {\n` +
    `  writeFileSync(join(targetDir, "src/a.mjs"), "const x = 1; // partial\\nexport const getX = () => x;\\n");\n` +
    `  await new Promise(() => setInterval(() => {}, 1000));\n` +
    `};\n` +
    `await runCycle({ targetDir: ${JSON.stringify(dir)}, runDir: ${JSON.stringify(runDir)}, fixer });\n`);
  const child = spawn(process.execPath, [childScript], { stdio: "ignore" });
  const ledger = new Ledger(runDir);
  const deadline = Date.now() + 30000;
  while (!ledger.events().some((e) => e.type === "fix.in_progress")) {
    if (Date.now() > deadline) throw new Error("child never reached fix");
    await new Promise((r) => setTimeout(r, 200));
  }
  await new Promise((r) => setTimeout(r, 500)); // let the mutation land
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  assert.match(readFileSync(file, "utf8"), /var x/, "original untouched by crashed fixer");
  const inProgress = ledger.events().find((e) => e.type === "fix.in_progress");
  assert.ok(inProgress.candidateDir, "candidate location persisted before mutation");
  assert.match(
    readFileSync(join(inProgress.candidateDir, "src/a.mjs"), "utf8"), /partial/,
    "interrupted candidate preserved for review");

  let retryCalls = 0;
  const resumed = await runCycle({
    targetDir: dir, runDir,
    fixer: async () => { retryCalls += 1; throw new Error("must not retry"); },
  });
  assert.equal(retryCalls, 0, "interrupted fix must not be silently retried");
  assert.match(readFileSync(file, "utf8"), /var x/, "original still untouched after resume");
  assert.match(
    readFileSync(join(inProgress.candidateDir, "src/a.mjs"), "utf8"), /partial/,
    "candidate still preserved after resume");
  const parked = ledger.events().filter((e) => e.type === "finding.parked");
  assert.ok(parked.some((e) => /interrupted during fix/.test(e.reason)));
  assert.equal(resumed.summary.fixed, 0);
});

test("old terminal attempt does not hide a later interrupted attempt", async () => {
  for (const withIds of [true, false]) {
    const dir = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
    const runDir = join(tmp(), "run");
    const ledger = new Ledger(runDir);
    const id = scanTarget(dir).find((f) => f.rule === "javascript:S3504").id;
    const base = { findingId: id, rule: "javascript:S3504", file: "src/a.mjs", line: 1 };
    // Attempt 1 blocked, attempt 2 interrupted (no terminal).
    ledger.append({ type: "fix.in_progress", ...base, ...(withIds ? { attemptId: "a1" } : {}) });
    ledger.append({ type: "fix.blocked", ...base, reason: "cap", ...(withIds ? { attemptId: "a1" } : {}) });
    ledger.append({ type: "fix.in_progress", ...base, ...(withIds ? { attemptId: "a2" } : {}) });
    let calls = 0;
    await runCycle({ targetDir: dir, runDir, fixer: async () => { calls += 1; throw new Error("must not retry"); } });
    assert.equal(calls, 0, `interrupted attempt parked (withIds=${withIds})`);
    assert.ok(ledger.events().some(
      (e) => e.type === "finding.parked" && /interrupted/.test(e.reason)));
  }
});

test("normally parked attempt resolves; next cycle may retry honestly", async () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
  const runDir = join(tmp(), "run");
  const ledger = new Ledger(runDir);
  const id = scanTarget(dir).find((f) => f.rule === "javascript:S3504").id;
  const base = { findingId: id, rule: "javascript:S3504", file: "src/a.mjs", line: 1 };
  ledger.append({ type: "fix.in_progress", ...base, attemptId: "a1" });
  ledger.append({ type: "finding.parked", ...base, attemptId: "a1", reason: "file too large" });
  let calls = 0;
  const file = join(dir, "src/a.mjs");
  const result = await runCycle({
    targetDir: dir, runDir,
    fixer: async ({ targetDir: candidate }) => {
      calls += 1;
      const candidateFile = join(candidate, "src/a.mjs");
      writeFileSync(candidateFile, readFileSync(candidateFile, "utf8").replace("var x", "const x"));
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.summary.fixed, 1);
});

test("stale gate OK is not a post-change check; stale ERROR refuses conservatively", () => {
  const dir = makeTarget({ "src/a.mjs": "const x = 1;\nexport const getX = () => x;\n" });
  const diff = { patch: "", changedFiles: ["src/a.mjs"] };
  const staleOk = verifyFix({ finding, targetDir: dir, diff, qualityGate: "OK" });
  assert.equal(staleOk.gateChecked, false);
  assert.equal(staleOk.gateStale, true);
  const staleErr = verifyFix({ finding, targetDir: dir, diff, qualityGate: "ERROR" });
  assert.equal(staleErr.gateChecked, false);
  assert.equal(staleErr.passed, false);
  assert.match(staleErr.reasons.join(" "), /stale quality gate ERROR/);
  const fresh = verifyFix({
    finding, targetDir: dir, diff, qualityGate: "ERROR",
    gateEvidence: { status: "OK", analysedCommit: "abc", candidateCommit: "abc" },
  });
  assert.equal(fresh.gateChecked, true);
  assert.equal(fresh.passed, true);
  const mismatched = verifyFix({
    finding, targetDir: dir, diff, qualityGate: null,
    gateEvidence: { status: "OK", analysedCommit: "abc", candidateCommit: "def" },
  });
  assert.equal(mismatched.gateChecked, false);
});

test("snapshot/rollback: binary bytes and executable mode round-trip", () => {
  const dir = makeTarget({ "src/a.mjs": "const x = 1;\n" });
  const binPath = join(dir, "src/blob.bin");
  const bytes = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x41, 0x00, 0xc3, 0x28]);
  writeFileSync(binPath, bytes);
  chmodSync(binPath, 0o751);
  const snapshot = snapshotWorktree(dir, ["src/blob.bin"]);
  writeFileSync(binPath, Buffer.from([1, 2, 3]));
  chmodSync(binPath, 0o644);
  const post = snapshotWorktree(dir, ["src/blob.bin"]);
  const result = rollback(dir, snapshot, ["src/blob.bin"], post);
  assert.equal(result.rolledBack, true);
  assert.ok(readFileSync(binPath).equals(bytes));
  assert.equal(lstatSync(binPath).mode & 0o777, 0o751);
});

test("snapshot/rollback: unreadable/other and outside paths preserved, not deleted", () => {
  const dir = makeTarget({ "src/a.mjs": "const x = 1;\n" });
  mkdirSync(join(dir, "src/adir"));
  const snapshot = snapshotWorktree(dir, ["src/adir", "../outside.mjs"]);
  const result = rollback(dir, snapshot, ["src/adir", "../outside.mjs"]);
  assert.equal(result.rolledBack, false);
  assert.equal(result.conflicts.length, 2);
  assert.ok(existsSync(join(dir, "src/adir")), "directory preserved");
});

test("snapshot/rollback: symlink preserved and restored as symlink", () => {
  const dir = makeTarget({ "src/a.mjs": "const x = 1;\n", "src/real.mjs": "export const r = 1;\n" });
  symlinkSync(join(dir, "src/real.mjs"), join(dir, "src/link.mjs"));
  const snapshot = snapshotWorktree(dir, ["src/link.mjs"]);
  rmSync(join(dir, "src/link.mjs"));
  writeFileSync(join(dir, "src/link.mjs"), "export const r = 2;\n");
  const post = snapshotWorktree(dir, ["src/link.mjs"]);
  const result = rollback(dir, snapshot, ["src/link.mjs"], post);
  assert.equal(result.rolledBack, true);
  assert.ok(lstatSync(join(dir, "src/link.mjs")).isSymbolicLink());
  assert.equal(readFileSync(join(dir, "src/link.mjs"), "utf8"), "export const r = 1;\n");
});

test("rollback: concurrent edit after fix is preserved as conflict", () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\n" });
  const file = join(dir, "src/a.mjs");
  const snapshot = snapshotWorktree(dir, ["src/a.mjs"]);
  writeFileSync(file, "const x = 1;\n"); // the fix
  const post = snapshotWorktree(dir, ["src/a.mjs"]);
  writeFileSync(file, "const x = 1; // concurrent human edit\n");
  const result = rollback(dir, snapshot, ["src/a.mjs"], post);
  assert.equal(result.rolledBack, false);
  assert.match(result.conflicts[0].reason, /concurrent/);
  assert.match(readFileSync(file, "utf8"), /concurrent human edit/);
});

test("isolation: human edit in original during fixer survives failed fix", async () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
  const runDir = join(tmp(), "run");
  const original = join(dir, "src/a.mjs");
  const result = await runCycle({
    targetDir: dir, runDir,
    fixer: async ({ targetDir: candidate }) => {
      // Human edits the ORIGINAL while the fixer runs, before any
      // post-fix snapshot; fixer makes a bad change in the candidate.
      writeFileSync(original, "var x = 1; // human edit during fixer\nexport const getX = () => x;\n");
      const candidateFile = join(candidate, "src/a.mjs");
      writeFileSync(candidateFile, "var y = 1;\nexport const getX = () => y;\n");
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(result.summary.rolledBack, 0);
  assert.match(readFileSync(original, "utf8"), /human edit during fixer/,
    "failed verification must not erase human edit in original");
});

test("isolation: verified fix is a patch only, original unchanged, gate unchecked", async () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n",
    "src/blob.bin": "placeholder\n",
  });
  const runDir = join(tmp(), "run");
  const result = await runCycle({
    targetDir: dir, runDir,
    fixer: async ({ targetDir: candidate }) => {
      const candidateFile = join(candidate, "src/a.mjs");
      writeFileSync(candidateFile, readFileSync(candidateFile, "utf8").replace("var x", "const x"));
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(result.summary.fixed, 1);
  assert.match(readFileSync(join(dir, "src/a.mjs"), "utf8"), /var x/,
    "verified fix never auto-applied to original");
  const ledger = new Ledger(runDir);
  const verified = ledger.events().find((e) => e.type === "fix.verified");
  assert.equal(verified.appliedToOriginal, false);
  assert.equal(verified.gateChecked, false);
  const report = readFileSync(join(runDir, "morning-report.md"), "utf8");
  assert.match(report, /not applied, not merged/);
  assert.match(report, /NOT CHECKED/);
});

test("isolation: untracked work parks; blocked and parked fixes leave original unchanged", async () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
  writeFileSync(join(dir, "untracked.txt"), "mine\n");
  let calls = 0;
  const parkedRun = await runCycle({
    targetDir: dir, runDir: join(tmp(), "run"),
    fixer: async () => { calls += 1; throw new Error("must not run"); },
  });
  assert.equal(calls, 0);
  assert.equal(parkedRun.summary.fixed, 0);
  assert.equal(readFileSync(join(dir, "untracked.txt"), "utf8"), "mine\n");

  const clean = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
  const blockedRun = await runCycle({
    targetDir: clean, runDir: join(tmp(), "run"),
    fixer: async () => ({ status: "blocked", reason: "cap", diff: null }),
  });
  assert.equal(blockedRun.summary.blocked, 1);
  assert.match(readFileSync(join(clean, "src/a.mjs"), "utf8"), /var x/);
});

test("isolation: symlink in target survives candidate cycle untouched", async () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n",
    "src/real.mjs": "export const r = 1;\n",
  });
  symlinkSync("real.mjs", join(dir, "src/link.mjs"));
  spawnSync("git", ["-C", dir, "add", "-A"]);
  spawnSync("git", ["-C", dir, "-c", "user.email=t@t.invalid", "-c", "user.name=t", "commit", "-qm", "link"]);
  const result = await runCycle({
    targetDir: dir, runDir: join(tmp(), "run"),
    fixer: async ({ targetDir: candidate }) => {
      const candidateFile = join(candidate, "src/a.mjs");
      writeFileSync(candidateFile, readFileSync(candidateFile, "utf8").replace("var x", "const x"));
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(result.summary.fixed, 1);
  assert.ok(lstatSync(join(dir, "src/link.mjs")).isSymbolicLink());
  assert.equal(readFileSync(join(dir, "src/real.mjs"), "utf8"), "export const r = 1;\n");
  assert.match(readFileSync(join(dir, "src/a.mjs"), "utf8"), /var x/);
});

test("retention: untracked fixer output survives blocked and passing attempts", async () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
  const runDir = join(tmp(), "run");
  const blocked = await runCycle({
    targetDir: dir, runDir,
    fixer: async ({ targetDir: candidate }) => {
      writeFileSync(join(candidate, "partial-output.txt"), "partial bytes \n");
      return { status: "blocked", reason: "cap", diff: null };
    },
  });
  assert.equal(blocked.summary.blocked, 1);
  const ledger = new Ledger(runDir);
  const blockedEvent = ledger.events().find((e) => e.type === "fix.blocked");
  assert.equal(blockedEvent.candidateRetained, true);
  assert.equal(
    readFileSync(join(blockedEvent.candidateDir, "partial-output.txt"), "utf8"),
    "partial bytes \n",
  );

  const dir2 = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
  const runDir2 = join(tmp(), "run");
  const passed = await runCycle({
    targetDir: dir2, runDir: runDir2,
    fixer: async ({ targetDir: candidate }) => {
      const candidateFile = join(candidate, "src/a.mjs");
      writeFileSync(candidateFile, readFileSync(candidateFile, "utf8").replace("var x", "const x"));
      writeFileSync(join(candidate, "new-untracked.txt"), "untracked fixer output\n");
      return { status: "completed", reason: null, diff: { patch: "incomplete", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(passed.summary.fixed, 1);
  const ledger2 = new Ledger(runDir2);
  const verified = ledger2.events().find((e) => e.type === "fix.verified");
  assert.ok(verified.changedFiles.includes("new-untracked.txt"),
    "patch artifact must not silently omit untracked changes");
  const patch = readFileSync(
    join(runDir2, "patches", `${verified.findingId}.patch`), "utf8");
  assert.match(patch, /untracked fixer output/);
  assert.equal(
    readFileSync(join(verified.candidateDir, "new-untracked.txt"), "utf8"),
    "untracked fixer output\n",
    "candidate retained after success",
  );
  // Human edit to the retained candidate: no cleanup step may erase it.
  writeFileSync(join(verified.candidateDir, "human-note.txt"), "reviewed by human\n");
  assert.equal(
    readFileSync(join(verified.candidateDir, "human-note.txt"), "utf8"),
    "reviewed by human\n",
  );
  assert.match(readFileSync(join(dir2, "src/a.mjs"), "utf8"), /var x/,
    "original still unchanged");
});

test("no rollback: failed verification retains candidate bytes exactly", async () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n",
    ".gitignore": "ignored.log\n",
  });
  const runDir = join(tmp(), "run");
  const binary = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x41, 0x00]);
  const result = await runCycle({
    targetDir: dir, runDir,
    fixer: async ({ targetDir: candidate }) => {
      // Tracked partial edit (finding remains -> verification fails),
      // untracked, ignored and binary output, plus a concurrent human
      // edit inside the candidate during the fixer.
      writeFileSync(join(candidate, "src/a.mjs"),
        "var y = 1; // partial fixer output\nexport const getX = () => y;\n");
      writeFileSync(join(candidate, "untracked.txt"), "untracked bytes\n");
      writeFileSync(join(candidate, "ignored.log"), "ignored bytes\n");
      writeFileSync(join(candidate, "blob.bin"), binary);
      writeFileSync(join(candidate, "human.txt"), "concurrent human edit\n");
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(result.summary.fixed, 0);
  assert.equal(result.summary.rolledBack, 0);
  const ledger = new Ledger(runDir);
  const parked = ledger.events().find(
    (e) => e.type === "finding.parked" && /no rollback performed/.test(e.reason));
  assert.ok(parked, "verification rejection parks with candidate identity");
  assert.equal(parked.candidateRetained, true);
  const c = parked.candidateDir;
  assert.equal(readFileSync(join(c, "src/a.mjs"), "utf8"),
    "var y = 1; // partial fixer output\nexport const getX = () => y;\n");
  assert.equal(readFileSync(join(c, "untracked.txt"), "utf8"), "untracked bytes\n");
  assert.equal(readFileSync(join(c, "ignored.log"), "utf8"), "ignored bytes\n");
  assert.ok(readFileSync(join(c, "blob.bin")).equals(binary));
  assert.equal(readFileSync(join(c, "human.txt"), "utf8"), "concurrent human edit\n");
  assert.match(readFileSync(join(dir, "src/a.mjs"), "utf8"), /var x/,
    "original never mutated");
});

test("no rollback: interruption retains tracked/untracked/ignored/binary bytes", async () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n",
    ".gitignore": "ignored.log\n",
  });
  const runDir = join(tmp(), "run");
  const workflowUrl = new URL("../src/workflow.mjs", import.meta.url).href;
  const childScript = join(tmp(), "child.mjs");
  writeFileSync(childScript,
    `import { writeFileSync } from "node:fs";\n` +
    `import { join } from "node:path";\n` +
    `import { runCycle } from ${JSON.stringify(workflowUrl)};\n` +
    `const fixer = async ({ targetDir }) => {\n` +
    `  writeFileSync(join(targetDir, "src/a.mjs"), "var y = 1; // partial\\n");\n` +
    `  writeFileSync(join(targetDir, "untracked.txt"), "untracked bytes\\n");\n` +
    `  writeFileSync(join(targetDir, "ignored.log"), "ignored bytes\\n");\n` +
    `  writeFileSync(join(targetDir, "blob.bin"), Buffer.from([0, 255, 254, 128, 65, 0]));\n` +
    `  await new Promise(() => setInterval(() => {}, 1000));\n` +
    `};\n` +
    `await runCycle({ targetDir: ${JSON.stringify(dir)}, runDir: ${JSON.stringify(runDir)}, fixer });\n`);
  const child = spawn(process.execPath, [childScript], { stdio: "ignore" });
  const ledger = new Ledger(runDir);
  const deadline = Date.now() + 30000;
  while (!ledger.events().some((e) => e.type === "fix.in_progress")) {
    if (Date.now() > deadline) throw new Error("child never reached fix");
    await new Promise((r) => setTimeout(r, 200));
  }
  await new Promise((r) => setTimeout(r, 500));
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  const inProgress = ledger.events().find((e) => e.type === "fix.in_progress");
  const c = inProgress.candidateDir;
  assert.equal(readFileSync(join(c, "src/a.mjs"), "utf8"), "var y = 1; // partial\n");
  assert.equal(readFileSync(join(c, "untracked.txt"), "utf8"), "untracked bytes\n");
  assert.equal(readFileSync(join(c, "ignored.log"), "utf8"), "ignored bytes\n");
  assert.ok(readFileSync(join(c, "blob.bin"))
    .equals(Buffer.from([0, 255, 254, 128, 65, 0])));
  assert.match(readFileSync(join(dir, "src/a.mjs"), "utf8"), /var x/);

  let retryCalls = 0;
  await runCycle({
    targetDir: dir, runDir,
    fixer: async () => { retryCalls += 1; throw new Error("must not retry"); },
  });
  assert.equal(retryCalls, 0);
  assert.equal(readFileSync(join(c, "untracked.txt"), "utf8"), "untracked bytes\n",
    "candidate bytes survive resume exactly");
});

test("candidateChanges preserves real index, staged/unstaged/new/ignored state", () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\n",
    ".gitignore": "ignored.log\n",
  });
  const file = join(dir, "src/a.mjs");
  writeFileSync(file, "var x = 2; // staged\n");
  spawnSync("git", ["-C", dir, "add", "src/a.mjs"]);
  writeFileSync(file, "var x = 3; // staged then unstaged edit\n");
  writeFileSync(join(dir, "new.txt"), "new untracked\n");
  writeFileSync(join(dir, "ignored.log"), "ignored bytes\n");
  const statusBefore = spawnSync("git", ["-C", dir, "status", "--porcelain=v1"],
    { encoding: "utf8" }).stdout;
  const indexBefore = createHash("sha256")
    .update(readFileSync(join(dir, ".git/index"))).digest("hex");

  const changes = candidateChanges(dir);
  assert.equal(changes.error, null);
  assert.match(changes.patch, /staged then unstaged edit/);
  assert.match(changes.patch, /new untracked/);
  assert.ok(!changes.patch.includes("ignored bytes"),
    "ignored files stay in candidate, not patch");

  const statusAfter = spawnSync("git", ["-C", dir, "status", "--porcelain=v1"],
    { encoding: "utf8" }).stdout;
  const indexAfter = createHash("sha256")
    .update(readFileSync(join(dir, ".git/index"))).digest("hex");
  assert.equal(statusAfter, statusBefore, "staged/unstaged state preserved");
  assert.equal(indexAfter, indexBefore, "real index bytes preserved");
  assert.equal(readFileSync(file, "utf8"), "var x = 3; // staged then unstaged edit\n");
  assert.equal(readFileSync(join(dir, "ignored.log"), "utf8"), "ignored bytes\n");
});

test("failed verification preserves candidate index and staged state", async () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n",
    ".gitignore": "ignored.log\n",
  });
  const runDir = join(tmp(), "run");
  const indexRecord = join(tmp(), "index-digest.txt");
  const result = await runCycle({
    targetDir: dir, runDir,
    fixer: async ({ targetDir: candidate }) => {
      const candidateFile = join(candidate, "src/a.mjs");
      writeFileSync(candidateFile, "var y = 1; // staged partial\nexport const getX = () => y;\n");
      spawnSync("git", ["-C", candidate, "add", "src/a.mjs"]);
      writeFileSync(candidateFile, "var y = 2; // unstaged after staging\nexport const getX = () => y;\n");
      writeFileSync(join(candidate, "ignored.log"), "ignored bytes\n");
      const gitDir = spawnSync("git", ["-C", candidate, "rev-parse", "--git-dir"],
        { encoding: "utf8" }).stdout.trim();
      const digest = createHash("sha256")
        .update(readFileSync(join(gitDir, "index"))).digest("hex");
      writeFileSync(indexRecord, digest);
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(result.summary.fixed, 0);
  const ledger = new Ledger(runDir);
  const parked = ledger.events().find(
    (e) => e.type === "finding.parked" && /no rollback/.test(e.reason));
  assert.ok(parked, JSON.stringify(ledger.events().map((e) => [e.type, e.reason])));
  const c = parked.candidateDir;
  const gitDir = spawnSync("git", ["-C", c, "rev-parse", "--git-dir"],
    { encoding: "utf8" }).stdout.trim();
  const digestAfter = createHash("sha256")
    .update(readFileSync(join(gitDir, "index"))).digest("hex");
  assert.equal(digestAfter, readFileSync(indexRecord, "utf8"),
    "capture and failure path left the real index untouched");
  const status = spawnSync("git", ["-C", c, "status", "--porcelain=v1"],
    { encoding: "utf8" }).stdout;
  assert.match(status, /MM src\/a\.mjs/, "staged + unstaged state preserved");
  assert.equal(readFileSync(join(c, "ignored.log"), "utf8"), "ignored bytes\n");
  assert.match(readFileSync(join(dir, "src/a.mjs"), "utf8"), /var x/);
});

class SpyProvider extends EchoModelProvider {
  constructor(handler) {
    super();
    this.id = "spy-model";
    this.requests = [];
    this.handler = handler;
  }
  async generate(request) {
    this.requests.push(JSON.parse(JSON.stringify(request.messages)));
    const text = request.messages.map((m) => JSON.stringify(m)).join("\n");
    return { content: this.handler(text, this.requests.length) };
  }
}
const validRoleJson = () => JSON.stringify({ summary: "reviewed", concerns: [] });

test("omega roles: bounded evidence reaches each role, decisions deterministic", async () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
  const runDir = join(tmp(), "run");
  const spy = new SpyProvider(validRoleJson);
  const result = await runCycle({
    targetDir: dir, runDir, model: spy,
    fixer: async ({ targetDir: candidate }) => {
      const f = join(candidate, "src/a.mjs");
      writeFileSync(f, readFileSync(f, "utf8").replace("var x", "const x"));
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(result.summary.fixed, 1);
  const allText = spy.requests.map((r) => JSON.stringify(r)).join("\n");
  assert.match(allText, /triage-reviewer|Review scout\/triage evidence/);
  assert.match(allText, /javascript:S3504/, "actual scout evidence reaches triage role");
  assert.match(allText, /verifier-reviewer|Review verification evidence/);
  assert.match(allText, /gateChecked/, "actual verification evidence reaches verifier role");
  assert.match(allText, /reporter|Summarise the morning report/);
  assert.ok(!allText.includes("partial bytes"), "no unrelated file contents leaked");
  const ledger = new Ledger(runDir);
  const handoffs = ledger.events().filter((e) => e.type === "agent.handoff");
  assert.deepEqual(handoffs.map((e) => e.role).sort(),
    ["reporter", "triage-reviewer", "verifier-reviewer"]);
  assert.ok(ledger.events().some(
    (e) => e.type === "agent.mode" && e.mode === "live-model"));

  // Resume/second cycle: completed side effects and hand-offs not repeated.
  const callsBefore = spy.requests.length;
  const again = await runCycle({
    targetDir: dir, runDir, model: spy,
    fixer: async () => { throw new Error("must not re-fix"); },
  });
  assert.equal(again.summary.fixed, 1);
  assert.ok(spy.requests.length <= callsBefore + 1,
    "only reporter may re-run with new evidence; triage/verifier not repeated for done work");
});

test("omega roles: invalid model output parks safely, offline labelled", async () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
  const runDir = join(tmp(), "run");
  const spy = new SpyProvider(() => "not json at all");
  let fixerCalls = 0;
  const result = await runCycle({
    targetDir: dir, runDir, model: spy,
    fixer: async () => { fixerCalls += 1; throw new Error("must not run"); },
  });
  assert.equal(fixerCalls, 0);
  assert.equal(result.summary.fixed, 0);
  const ledger = new Ledger(runDir);
  assert.ok(ledger.events().some(
    (e) => e.type === "finding.parked" && /hand-off failed/.test(e.reason)));
  assert.match(readFileSync(join(dir, "src/a.mjs"), "utf8"), /var x/);

  const offlineDir = makeTarget({ "src/a.mjs": "var x = 1;\nexport const getX = () => x;\n" });
  const offlineRun = join(tmp(), "run");
  await runCycle({
    targetDir: offlineDir, runDir: offlineRun, model: null,
    fixer: async ({ targetDir: candidate }) => {
      const f = join(candidate, "src/a.mjs");
      writeFileSync(f, readFileSync(f, "utf8").replace("var x", "const x"));
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  const offlineLedger = new Ledger(offlineRun);
  assert.ok(offlineLedger.events().some(
    (e) => e.type === "agent.mode" && e.mode === "offline"));
  assert.equal(
    offlineLedger.events().filter((e) => e.type === "agent.handoff").length, 0,
    "offline mode claims no live agent hand-off");
});

test("capture consistency: same-status concurrent edit detected, candidate preserved", () => {
  const dir = makeTarget({
    "src/a.mjs": "var x = 1;\n",
    ".gitignore": "ignored.log\n",
  });
  const file = join(dir, "src/a.mjs");
  writeFileSync(file, "var x = 2; // dirty same status\n");
  writeFileSync(join(dir, "ignored.log"), "ignored v1\n");
  const indexBefore = createHash("sha256")
    .update(readFileSync(join(dir, ".git/index"))).digest("hex");
  const changes = candidateChanges(dir, {
    onCapture: () => {
      // Same porcelain status (still modified), different bytes.
      writeFileSync(file, "var x = 3; // concurrent same-status edit\n");
      writeFileSync(join(dir, "ignored.log"), "ignored v2\n");
    },
  });
  assert.equal(changes.patch, null);
  assert.match(changes.error, /bytes changed during capture/);
  assert.equal(readFileSync(file, "utf8"), "var x = 3; // concurrent same-status edit\n",
    "concurrent edit preserved, not overwritten");
  assert.equal(readFileSync(join(dir, "ignored.log"), "utf8"), "ignored v2\n");
  const indexAfter = createHash("sha256")
    .update(readFileSync(join(dir, ".git/index"))).digest("hex");
  assert.equal(indexAfter, indexBefore, "real index preserved");
});

test("capture: edit-and-revert during add fails closed, patch never contains transient B", () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\n" });
  const file = join(dir, "src/a.mjs");
  writeFileSync(file, "var x = 2; // stable A\n");
  const changes = candidateChanges(dir, {
    onCapture: () => writeFileSync(file, "var x = 3; // transient B\n"),
    onAfterAdd: () => writeFileSync(file, "var x = 2; // stable A\n"),
  });
  assert.equal(changes.patch, null,
    "both digests say A but captured tree held B: must fail closed");
  assert.match(changes.error, /transient edit during capture/);
  assert.equal(readFileSync(file, "utf8"), "var x = 2; // stable A\n",
    "candidate bytes preserved");
});

test("capture: racy-clean status does not refresh real index bytes", () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\n" });
  const file = join(dir, "src/a.mjs");
  // Same-size content change with mtime reset to the index mtime:
  // classic racy-clean state where plain git status rewrites the index.
  writeFileSync(file, "var x = 2;\n");
  const indexPath = join(dir, ".git/index");
  const indexStat = statSync(indexPath);
  utimesSync(file, indexStat.atime, indexStat.mtime);
  const indexBefore = createHash("sha256")
    .update(readFileSync(indexPath)).digest("hex");
  const changes = candidateChanges(dir);
  const indexAfter = createHash("sha256")
    .update(readFileSync(indexPath)).digest("hex");
  assert.equal(indexAfter, indexBefore,
    "--no-optional-locks status must not refresh the real index");
  assert.ok(changes.error === null || /failing closed|preserved/.test(changes.error));
  assert.equal(readFileSync(file, "utf8"), "var x = 2;\n");
});

test("materialized verification: candidate edit after capture does not affect tree", () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\n" });
  const file = join(dir, "src/a.mjs");
  writeFileSync(file, "const x = 1;\n");
  const changes = candidateChanges(dir);
  assert.equal(changes.error, null);
  assert.ok(changes.treeOid);
  writeFileSync(file, "const x = 999; // concurrent candidate edit after capture\n");
  const runDir = join(tmp(), "run");
  const verifyDir = materializeVerification({
    targetDir: dir, runDir, attemptId: "attempt-1", treeOid: changes.treeOid,
  });
  assert.equal(readFileSync(join(verifyDir, "src/a.mjs"), "utf8"), "const x = 1;\n",
    "verification tree is the captured tree, not the live candidate");
  assert.match(changes.patch, /const x = 1/);
  assert.ok(!changes.patch.includes("999"));
});

test("materialized verification: test mutating its tree parks, outputs preserved", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "t", type: "module",
    scripts: { test: "node -e \"require('fs').writeFileSync('generated.log','test output');require('fs').appendFileSync('src/a.mjs','// mutated by test\\n')\"" },
  }));
  writeFileSync(join(dir, ".gitignore"), "generated.log\n");
  writeFileSync(join(dir, "src/a.mjs"), "var x = 1;\nexport const getX = () => x;\n");
  git(dir, ["init", "-q"]); git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.email=t@t.invalid", "-c", "user.name=t", "commit", "-qm", "init"]);
  const runDir = join(tmp(), "run");
  const result = await runCycle({
    targetDir: dir, runDir, model: null,
    fixer: async ({ targetDir: candidate }) => {
      const f = join(candidate, "src/a.mjs");
      writeFileSync(f, readFileSync(f, "utf8").replace("var x", "const x"));
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(result.summary.fixed, 0, "mutating tests must not yield verified");
  const ledger = new Ledger(runDir);
  const parked = ledger.events().find(
    (e) => e.type === "finding.parked" && /mutated during scan\/tests/.test(e.reason));
  assert.ok(parked, JSON.stringify(ledger.events().map((e) => [e.type, e.reason])));
  assert.equal(
    readFileSync(join(parked.verificationDir, "generated.log"), "utf8"),
    "test output", "verification outputs preserved");
  assert.match(readFileSync(join(dir, "src/a.mjs"), "utf8"), /var x/);
});

test("materialized verification: missing dependencies park, never install", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "t", type: "module",
    scripts: { test: "node -e \"process.exit(0)\"" },
    dependencies: { "left-pad": "1.0.0" },
  }));
  writeFileSync(join(dir, "src/a.mjs"), "var x = 1;\nexport const getX = () => x;\n");
  git(dir, ["init", "-q"]); git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.email=t@t.invalid", "-c", "user.name=t", "commit", "-qm", "init"]);
  const runDir = join(tmp(), "run");
  const result = await runCycle({
    targetDir: dir, runDir, model: null,
    fixer: async ({ targetDir: candidate }) => {
      const f = join(candidate, "src/a.mjs");
      writeFileSync(f, readFileSync(f, "utf8").replace("var x", "const x"));
      return { status: "completed", reason: null, diff: { patch: "p", changedFiles: ["src/a.mjs"] } };
    },
  });
  assert.equal(result.summary.fixed, 0);
  const ledger = new Ledger(runDir);
  assert.ok(ledger.events().some(
    (e) => e.type === "finding.parked" && /node_modules is absent/.test(e.reason)));
});

test("capture: filename containing newline is parsed, not skipped", () => {
  const dir = makeTarget({ "src/a.mjs": "var x = 1;\n" });
  const odd = join(dir, "src/odd\nname.mjs");
  writeFileSync(odd, "export const odd = 1;\n");
  writeFileSync(join(dir, "src/a.mjs"), "const x = 1;\n");
  const changes = candidateChanges(dir);
  assert.equal(changes.error, null, changes.error ?? "");
  assert.match(changes.patch, /odd/);
  assert.ok(changes.changedFiles.some((f) => f.includes("odd")),
    "odd path present in changed files, not silently skipped");
});

test("materialize: CRLF attribute does not convert raw captured bytes", () => {
  const dir = makeTarget({
    "src/a.mjs": "const x = 1;\n",
    ".gitattributes": "*.mjs text eol=crlf\n",
  });
  writeFileSync(join(dir, "src/a.mjs"), "const x = 2;\n");
  const changes = candidateChanges(dir);
  assert.equal(changes.error, null, changes.error ?? "");
  const verifyDir = materializeVerification({
    targetDir: dir, runDir: join(tmp(), "run"),
    attemptId: "attempt-crlf", treeOid: changes.treeOid,
  });
  const bytes = readFileSync(join(verifyDir, "src/a.mjs"));
  assert.equal(bytes.toString("utf8"), "const x = 2;\n",
    "raw LF bytes materialized, no CRLF checkout conversion");
  assert.ok(!bytes.includes(0x0d));
});

test("materialize: configured smudge filter is never run", () => {
  const dir = makeTarget({
    "src/a.mjs": "const x = 1;\n",
    ".gitattributes": "*.mjs filter=evil\n",
  });
  const marker = join(dir, "filter-ran.marker");
  git(dir, ["config", "filter.evil.smudge",
    `sh -c 'touch ${marker}; cat'`]);
  git(dir, ["config", "filter.evil.clean", "cat"]);
  writeFileSync(join(dir, "src/a.mjs"), "const x = 2;\n");
  const changes = candidateChanges(dir);
  assert.equal(changes.error, null, changes.error ?? "");
  const verifyDir = materializeVerification({
    targetDir: dir, runDir: join(tmp(), "run"),
    attemptId: "attempt-smudge", treeOid: changes.treeOid,
  });
  assert.equal(existsSync(marker), false, "smudge filter must not execute");
  assert.equal(readFileSync(join(verifyDir, "src/a.mjs"), "utf8"), "const x = 2;\n");
});

test("cli: parseFlags, seed and report are importable and work", async () => {
  const { parseFlags, seed, report } = await import("../src/cli.mjs");
  assert.deepEqual(parseFlags(["--target", "x", "--force"]),
    { target: "x", force: true });
  const target = join(tmp(), "demo");
  seed(target, false);
  assert.ok(existsSync(join(target, "package.json")));
  seed(target, true); // force reseed works
  const runDir = join(tmp(), "run");
  const ledger = new Ledger(runDir);
  ledger.append({ type: "cycle.start" });
  report({ "run-dir": runDir });
  assert.ok(existsSync(join(runDir, "morning-report.html")));
});
