// tirion-worker.mjs
// Spawns the tirion binary as a subprocess to fix a single triage finding.
// Tirion is the only code editor; this module never fakes a fix.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CommandSubagentRunner,
  LocalSandbox,
  createShellSubagentProfile,
} from "@future-agi/omega-core";
import { fixPrompt } from "./triage.mjs";
import { resolveBin } from "./bin.mjs";

export const MAX_INLINE_CHARS = 6000;

/**
 * Capture the current git working-tree diff and changed-file list.
 *
 * @param {string} targetDir - Repository directory to inspect.
 * @returns {{ patch: string, changedFiles: string[] }}
 */
export function gitDiff(targetDir) {
  try {
    const patch = spawnSync(resolveBin("git"), ["-C", targetDir, "diff"], {
      encoding: "utf8",
    }).stdout;
    const nameOnly = spawnSync(
      resolveBin("git"),
      ["-C", targetDir, "diff", "--name-only"],
      { encoding: "utf8" },
    ).stdout;

    const untracked = spawnSync(
      resolveBin("git"),
      ["-C", targetDir, "ls-files", "--others", "--exclude-standard"],
      { encoding: "utf8" },
    ).stdout;
    const changedFiles = [...new Set(
      `${nameOnly}\n${untracked ?? ""}`
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    )];

    return { patch: patch ?? "", changedFiles };
  } catch {
    return { patch: "", changedFiles: [] };
  }
}

/**
 * Run one tirion fix pass against a finding, then report what changed.
 *
 * @param {object} params
 * @param {object} params.finding - The triage finding to fix.
 * @param {string} params.targetDir - Repository directory to fix.
 * @param {string} [params.tirionBin] - Path to the tirion binary.
 * @param {number} [params.timeoutMs] - Fix subprocess timeout.
 * @returns {Promise<{
 *   status: "completed" | "blocked",
 *   reason: string | null,
 *   exitCode: number | null,
 *   stdout: string,
 *   stderr: string,
 *   diff: { patch: string, changedFiles: string[] }
 * }>}
 */
export async function runTirionFix({
  finding,
  targetDir,
  tirionBin = process.env.TIRION_BIN || `${process.env.HOME}/.local/bin/tirion`,
  timeoutMs = 600000,
}) {
  // Hand only the env keys tirion needs, nothing else.
  const env = {};
  for (const key of ["HOME", "PATH", "TIRION_HOME", "GROQ_API_KEY", "GROQ_BASE_URL"]) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }

  // Inline small files so Tirion needs only write_file: read-tool schemas
  // pushed requests past small-model input caps and every fix was rejected.
  // Anything we cannot inline is parked for a human — never a blind write.
  let context;
  try {
    const content = readFileSync(join(targetDir, finding.file), "utf8");
    if (content.length > MAX_INLINE_CHARS) {
      return {
        status: "parked",
        reason: `file is ${content.length} chars (inline limit ${MAX_INLINE_CHARS}); parked for a human instead of a blind write`,
        exitCode: null, stdout: "", stderr: "", diff: gitDiff(targetDir),
      };
    }
    context = {
      content,
      sha256: createHash("sha256").update(content).digest("hex"),
    };
  } catch (error) {
    return {
      status: "parked",
      reason: `file missing or unreadable (${error.code ?? error.message}); parked for a human instead of a blind write`,
      exitCode: null, stdout: "", stderr: "", diff: gitDiff(targetDir),
    };
  }

  const profile = createShellSubagentProfile({
    id: "tirion-fixer",
    name: "Tirion fixer",
    command: tirionBin,
    args: [
      "--prompt",
      fixPrompt(finding, context),
      "--mode",
      "build",
      "--allow-tool",
      "write_file",
    ],
    env,
    timeoutMs,
  });

  const sandbox = new LocalSandbox({
    mode: "local",
    root: targetDir,
    inheritEnv: false,
  });

  try {
    const runner = new CommandSubagentRunner();
    const result = await runner.run({
      task: "Fix one issue",
      profile,
      sandbox,
      parent: { agentId: "gatekeeper-lead" },
    });

    const diff = gitDiff(targetDir);
    const exitCode = result.exitCode ?? result.output?.exitCode ?? null;
    const stdout = String(result.stdout ?? result.output?.stdout ?? "").slice(0, 4000);
    const stderr = String(result.stderr ?? result.output?.stderr ?? "").slice(0, 2000);

    if (diff.changedFiles.length > 0) {
      return { status: "completed", reason: null, exitCode, stdout, stderr, diff };
    }
    return { status: "blocked", reason: "tirion made no change", exitCode, stdout, stderr, diff };
  } catch (error) {
    return {
      status: "blocked",
      reason: error.message,
      exitCode: null,
      stdout: "",
      stderr: "",
      diff: gitDiff(targetDir),
    };
  }
}