import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scanTarget } from "./scout.mjs";

export function runTargetTests(targetDir, { timeoutMs = 180000 } = {}) {
  const manifestPath = join(targetDir, "package.json");
  if (!existsSync(manifestPath)) {
    return { ran: false, passed: true, output: "no test script" };
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return { ran: false, passed: true, output: "no test script" };
  }
  const hasTestScript = manifest.scripts && typeof manifest.scripts.test === "string";
  if (!hasTestScript) {
    return { ran: false, passed: true, output: "no test script" };
  }
  const result = spawnSync("npm", ["test", "--silent"], {
    cwd: targetDir,
    encoding: "utf8",
    timeout: timeoutMs,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.slice(-3000);
  return { ran: true, passed: result.status === 0, output };
}

export function verifyFix({ finding, targetDir, diff, qualityGate = null }) {
  const scannedFindings = scanTarget(targetDir);
  const findingGone = !scannedFindings.some(
    (candidate) => candidate.rule === finding.rule && candidate.file === finding.file && candidate.line === finding.line
  );
  const tests = runTargetTests(targetDir);
  const changedFiles = Array.isArray(diff?.changedFiles) ? diff.changedFiles : [];
  const smallDiff = changedFiles.length <= 3;
  const gateOk = qualityGate === null || qualityGate === "OK";
  const passed = findingGone && tests.passed && smallDiff && gateOk;
  const reasons = [];
  if (!findingGone) {
    reasons.push(`finding still present: ${finding.rule} ${finding.file}:${finding.line}`);
  }
  if (!tests.passed) {
    reasons.push(`target tests failed: ${tests.output}`);
  }
  if (!smallDiff) {
    reasons.push(`diff too large: ${changedFiles.length} changed files (max 3)`);
  }
  if (!gateOk) {
    reasons.push(`quality gate not OK: ${qualityGate}`);
  }
  return { passed, findingGone, tests, smallDiff, gateOk, reasons };
}

export function rollback(targetDir) {
  const result = spawnSync("git", ["-C", targetDir, "checkout", "--", "."], {
    encoding: "utf8",
  });
  return { rolledBack: result.status === 0 };
}