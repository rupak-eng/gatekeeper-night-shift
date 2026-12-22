// verify.mjs — verify a fix and roll back only that fix's change.
// Implemented directly from docs/tirion-prompts/16-verify-small.md after
// repeated Tirion/Groq ITPM 413 failures truncated its writes (21 Dec 2026).
// Rollback never uses a blanket checkout: pre-existing dirty work and
// earlier verified fixes are preserved from a pre-fix snapshot.
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { scanTarget } from "./scout.mjs";
import { resolveBin } from "./bin.mjs";

export function runTargetTests(targetDir, { timeoutMs = 180000 } = {}) {
  const manifestPath = join(targetDir, "package.json");
  let manifest = null;
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      manifest = null;
    }
  }
  if (!manifest?.scripts || typeof manifest.scripts.test !== "string") {
    // Missing tests are not passed tests: the fix cannot be verified.
    return { ran: false, passed: false, output: "no test script" };
  }
  // Prefer the npm that launched us (npm_execpath, run via this node);
  // otherwise an absolute npm from trusted directories. Never bare PATH.
  const npmExec = process.env.npm_execpath;
  const [command, prefix] = npmExec && npmExec.startsWith("/")
    ? [process.execPath, [npmExec]]
    : [resolveBin("npm"), []];
  const result = spawnSync(command, [...prefix, "test", "--silent"], {
    cwd: targetDir,
    encoding: "utf8",
    timeout: timeoutMs,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.slice(-3000);
  return { ran: true, passed: result.status === 0, output };
}

export function countRuleInFile(targetDir, finding) {
  return scanTarget(targetDir).filter(
    (c) => c.rule === finding.rule && c.file === finding.file,
  ).length;
}

export function verifyFix({ finding, targetDir, diff, qualityGate = null, beforeCount = null, gateEvidence = null }) {
  const scanned = scanTarget(targetDir);
  const sameRuleFile = scanned.filter(
    (c) => c.rule === finding.rule && c.file === finding.file,
  );
  // Count-based when the pre-fix count is known: a finding that merely
  // shifted lines is still present, not gone.
  const findingGone = beforeCount !== null
    ? sameRuleFile.length < beforeCount
    : !sameRuleFile.some((c) => c.line === finding.line);
  const tests = runTargetTests(targetDir);
  const changedFiles = Array.isArray(diff?.changedFiles) ? diff.changedFiles : [];
  const smallDiff = changedFiles.length <= 3;
  // A scout-time qualityGate is stale for these local changes: it can
  // conservatively refuse (ERROR) but is never a post-change gate check.
  // gateChecked is true only for a fresh Sonar analysis explicitly tied
  // to the exact candidate commit.
  const gateChecked = Boolean(
    gateEvidence?.analysedCommit &&
    gateEvidence?.candidateCommit &&
    gateEvidence.analysedCommit === gateEvidence.candidateCommit,
  );
  const gateStatus = gateChecked ? gateEvidence.status : qualityGate;
  const gateOk = gateStatus === null || gateStatus === undefined || gateStatus === "OK";
  const passed = findingGone && tests.passed && smallDiff && gateOk;
  const reasons = [];
  if (!findingGone) {
    reasons.push(`finding still present: ${finding.rule} ${finding.file}:${finding.line}`);
  }
  if (!tests.ran) {
    reasons.push("target has no test script; fix cannot be verified");
  } else if (!tests.passed) {
    reasons.push(`target tests failed: ${tests.output}`);
  }
  if (!smallDiff) {
    reasons.push(`diff too large: ${changedFiles.length} changed files (max 3)`);
  }
  if (!gateOk) {
    reasons.push(gateChecked
      ? `quality gate not OK for candidate commit: ${gateStatus}`
      : `stale quality gate ${gateStatus} at scout time (not a post-change analysis); refusing conservatively`);
  }
  return {
    passed, findingGone, tests, smallDiff, gateOk,
    gateChecked, gateStale: !gateChecked && gateStatus != null, reasons,
  };
}

function insideRoot(root, path) {
  const absolute = resolve(root, path);
  const rel = relative(root, absolute);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith("/") ? absolute : null;
}

function captureEntry(absolute) {
  let stat;
  try {
    stat = lstatSync(absolute);
  } catch (error) {
    // Only a genuine ENOENT is absence; any other failure is uncertainty.
    return error.code === "ENOENT"
      ? { kind: "missing" }
      : { kind: "unreadable", error: error.code ?? error.message };
  }
  if (stat.isSymbolicLink()) {
    try {
      return { kind: "symlink", target: readlinkSync(absolute) };
    } catch (error) {
      return { kind: "unreadable", error: error.code ?? error.message };
    }
  }
  if (!stat.isFile()) return { kind: "other" };
  try {
    // Buffer, never UTF-8: binary content must round-trip byte-exact.
    return { kind: "file", content: readFileSync(absolute), mode: stat.mode & 0o7777 };
  } catch (error) {
    return { kind: "unreadable", error: error.code ?? error.message };
  }
}

function sameEntry(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "file") return a.content.equals(b.content) && a.mode === b.mode;
  if (a.kind === "symlink") return a.target === b.target;
  return a.kind === "missing";
}

export function snapshotWorktree(targetDir, extraFiles = []) {
  const root = resolve(targetDir);
  const git = resolveBin("git");
  const status = spawnSync(
    git,
    ["-C", root, "status", "--porcelain=v1", "-z"],
    { encoding: "utf8" },
  ).stdout ?? "";
  const dirty = [];
  const fields = status.split("\0").filter((f) => f.length > 0);
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    const code = entry.slice(0, 2);
    dirty.push(entry.slice(3));
    if (code.includes("R") || code.includes("C")) i += 1; // orig path field
  }
  const files = new Map();
  const outside = [];
  for (const path of new Set([...dirty, ...extraFiles])) {
    const absolute = insideRoot(root, path);
    if (!absolute) {
      outside.push(path);
      files.set(path, { kind: "outside" });
      continue;
    }
    files.set(path, captureEntry(absolute));
  }
  return { files, dirtyBefore: new Set(dirty), outside };
}

// Restore only paths whose current state still matches the post-fix state
// (when supplied). Anything uncertain — unreadable, outside-root, symlink
// surprises, concurrent edits — is preserved untouched and reported as a
// conflict for human review instead of being overwritten or deleted.
export function rollback(targetDir, snapshot, changedFiles = [], postSnapshot = null) {
  if (!snapshot) return { rolledBack: false, reason: "no snapshot", conflicts: [] };
  const root = resolve(targetDir);
  const git = resolveBin("git");
  const conflicts = [];
  for (const path of new Set([...snapshot.files.keys(), ...changedFiles])) {
    const absolute = insideRoot(root, path);
    const before = snapshot.files.get(path);
    if (!absolute || before?.kind === "outside") {
      conflicts.push({ path, reason: "outside target root; preserved" });
      continue;
    }
    if (before?.kind === "unreadable" || before?.kind === "other") {
      conflicts.push({ path, reason: `pre-fix state ${before.kind}; preserved, not deleted` });
      continue;
    }
    const current = captureEntry(absolute);
    if (current.kind === "unreadable" || current.kind === "other") {
      conflicts.push({ path, reason: `current state ${current.kind}; preserved` });
      continue;
    }
    if (postSnapshot?.files.has(path)) {
      const post = postSnapshot.files.get(path);
      if (!sameEntry(current, post)) {
        conflicts.push({ path, reason: "changed since the fix (concurrent edit?); preserved" });
        continue;
      }
    }
    if (before) {
      if (sameEntry(current, before)) continue; // nothing to restore
      if (before.kind === "missing") {
        rmSync(absolute, { force: true });
      } else if (before.kind === "symlink") {
        rmSync(absolute, { force: true });
        mkdirSync(dirname(absolute), { recursive: true });
        symlinkSync(before.target, absolute);
      } else if (before.kind === "file") {
        if (current.kind === "symlink") rmSync(absolute, { force: true });
        mkdirSync(dirname(absolute), { recursive: true });
        writeFileSync(absolute, before.content);
        chmodSync(absolute, before.mode);
      }
    } else {
      // Changed during the fix and clean before it: restore that single
      // tracked path only, or delete it if the fix created it.
      const tracked = spawnSync(
        git,
        ["-C", root, "ls-files", "--error-unmatch", "--", path],
        { encoding: "utf8" },
      ).status === 0;
      if (tracked) {
        spawnSync(git, ["-C", root, "checkout", "--", path], { encoding: "utf8" });
      } else if (current.kind === "file" || current.kind === "symlink") {
        rmSync(absolute, { force: true });
      }
    }
  }
  return conflicts.length > 0
    ? { rolledBack: false, reason: "rollback conflicts preserved for review", conflicts }
    : { rolledBack: true, conflicts };
}
