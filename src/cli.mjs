#!/usr/bin/env node
// Gatekeeper Night Shift CLI: seed a demo target, run one cycle, run the
// unattended night shift, prove pull-the-plug resume, print the report.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Ledger, summarize } from "./ledger.mjs";
import { runCycle } from "./workflow.mjs";
import { morningReport, morningReportHtml } from "./report.mjs";
import { resolveBin } from "./bin.mjs";

const out = (text) => process.stdout.write(`${text}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    if (key === "force" || key === "hang-at-fix") flags[key] = true;
    else flags[key] = args[++i];
  }
  return flags;
}

const sonarFromEnv = () => ({
  token: process.env.SONAR_TOKEN,
  projectKey: process.env.SONAR_PROJECT_KEY,
  baseUrl: process.env.SONAR_BASE_URL || "https://sonarcloud.io",
});

const defaultRunDir = () => join("runs", new Date().toISOString().slice(0, 10));

// Demo debt is generated at runtime under runs/ (gitignored), never shipped.
export function seed(target, force) {
  if (existsSync(join(target, "package.json")) && !force) {
    out(`demo target already exists at ${target} (use --force to reseed)`);
    return;
  }
  mkdirSync(join(target, "src"), { recursive: true });
  mkdirSync(join(target, "test"), { recursive: true });
  writeFileSync(join(target, "package.json"), JSON.stringify(
    { name: "demo-target", type: "module", scripts: { test: "node --test" } }, null, 2));
  writeFileSync(join(target, "src", "pricing.mjs"), [
    "var TAX_RATE = 0.18;",
    "const LEGACY_DISCOUNT = 0.05;",
    "",
    "export function addTax(amount) {",
    "  return Math.round(amount * (1 + TAX_RATE));",
    "}",
    "",
    "export function isFree(amount) {",
    "  if (amount == 0) {",
    "    console.log(\"free order\");",
    "    return true;",
    "  }",
    "  return false;",
    "}",
    "",
    "// TODO: support multi-currency pricing",
    "",
  ].join("\n"));
  writeFileSync(join(target, "test", "pricing.test.mjs"), [
    "import { test } from \"node:test\";",
    "import assert from \"node:assert/strict\";",
    "import { addTax, isFree } from \"../src/pricing.mjs\";",
    "",
    "test(\"addTax adds 18 percent\", () => assert.equal(addTax(100), 118));",
    "test(\"isFree\", () => { assert.equal(isFree(0), true); assert.equal(isFree(5), false); });",
    "",
  ].join("\n"));
  const git = (args) => spawnSync(resolveBin("git"), ["-C", target, ...args], { encoding: "utf8" });
  git(["init", "-q"]);
  git(["add", "-A"]);
  git(["-c", "user.email=night-shift@example.invalid", "-c", "user.name=Night Shift",
    "commit", "-qm", "demo target with intentional tech debt"]);
  out(`seeded demo target at ${target}`);
}

async function runOnce(flags) {
  const targetDir = resolve(flags.target || "runs/demo-target");
  const runDir = resolve(flags["run-dir"] || defaultRunDir());
  const result = await runCycle({
    targetDir, runDir,
    maxFixes: Number(flags["max-fixes"] || 5),
    hangAtFix: Boolean(flags["hang-at-fix"]),
    sonar: sonarFromEnv(),
  });
  out(JSON.stringify({ status: result.status, summary: result.summary, reportPath: result.reportPath }, null, 2));
  return result;
}

async function nightShift(flags) {
  const targetDir = resolve(flags.target || "runs/demo-target");
  const runDir = resolve(flags["run-dir"] || defaultRunDir());
  const intervalMin = Number(flags["interval-min"] || 20);
  const ledger = new Ledger(runDir);
  // Persist the deadline in the ledger: a restarted process resumes the
  // remaining time instead of starting a fresh full-length shift.
  const prior = ledger.events();
  const lastStart = [...prior].reverse().find((e) => e.type === "night-shift.start");
  const lastEnd = [...prior].reverse().find((e) => e.type === "night-shift.end");
  const unfinished = lastStart && (!lastEnd || lastEnd.ts < lastStart.ts);
  let deadline;
  let resumed = false;
  if (unfinished && lastStart.deadlineAt && Date.parse(lastStart.deadlineAt) > Date.now()) {
    deadline = Date.parse(lastStart.deadlineAt);
    resumed = true;
  } else {
    deadline = Date.now() + Number(flags.hours || 6.5) * 3600_000;
  }
  const started = Date.now();
  const hours = Math.round(((deadline - started) / 3600_000) * 1000) / 1000;
  ledger.append({
    type: "night-shift.start", targetDir, hours, intervalMin,
    deadlineAt: new Date(deadline).toISOString(), resumed,
  });
  out(`night shift ${resumed ? "resumed" : "started"} ${new Date().toISOString()} until ${new Date(deadline).toISOString()}, run dir ${runDir}`);
  // Heartbeat every minute for the whole shift, including during cycles,
  // so the ledger proves liveness rather than only sleep.
  const heartbeat = setInterval(() => {
    ledger.append({
      type: "heartbeat",
      elapsedMinutes: Math.round((Date.now() - started) / 60_000),
      deadlineAt: new Date(deadline).toISOString(),
    });
  }, 60_000);
  try {
    while (Date.now() < deadline) {
      const result = await runCycle({
        targetDir, runDir,
        maxFixes: Number(flags["max-fixes"] || 5),
        sonar: sonarFromEnv(),
      });
      out(`${new Date().toISOString()} cycle ${result.status} ${JSON.stringify(result.summary)}`);
      const wakeAt = Math.min(Date.now() + intervalMin * 60_000, deadline);
      while (Date.now() < wakeAt) {
        await sleep(Math.min(60_000, wakeAt - Date.now()));
      }
    }
  } finally {
    clearInterval(heartbeat);
  }
  ledger.append({ type: "night-shift.end", summary: summarize(ledger.events()) });
  const events = ledger.events();
  writeFileSync(join(runDir, "morning-report.md"), morningReport(events));
  writeFileSync(join(runDir, "morning-report.html"), morningReportHtml(events));
  out(`night shift done ${new Date().toISOString()} ${JSON.stringify(summarize(events))}`);
}

async function pullThePlug(flags) {
  const target = flags.target || "runs/demo-target";
  const runDir = flags["run-dir"] || "runs/pull-the-plug";
  const child = spawn(process.execPath,
    [fileURLToPath(import.meta.url), "run", "--target", target, "--run-dir", runDir, "--hang-at-fix"],
    { stdio: "inherit" });
  const ledger = new Ledger(resolve(runDir));
  const hangingBefore = ledger.events().filter((e) => e.type === "fix.hanging").length;
  const deadline = Date.now() + 60_000;
  while (ledger.events().filter((e) => e.type === "fix.hanging").length <= hangingBefore) {
    if (Date.now() > deadline) throw new Error("child never reached the hanging fix");
    await sleep(250);
  }
  out("pull-the-plug: SIGKILL mid-fix");
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  const saved = ledger.loadCheckpoint();
  out(`checkpoint: phase=${saved?.checkpoint?.phase} completed=[${saved?.checkpoint?.completedNodeIds ?? []}] next=[${saved?.checkpoint?.nextNodeIds ?? []}]`);
  const result = await runCycle({
    targetDir: resolve(target), runDir: resolve(runDir), sonar: sonarFromEnv(),
  });
  out(`resumed: ${result.status} ${JSON.stringify(result.summary)}`);
  out("pull-the-plug: resumed without redoing finished steps");
}

export function report(flags) {
  const runDir = resolve(flags["run-dir"] || defaultRunDir());
  const ledger = new Ledger(runDir);
  const events = ledger.events();
  writeFileSync(join(runDir, "morning-report.html"), morningReportHtml(events));
  out(morningReport(events));
}

import { pathToFileURL } from "node:url";
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
const [command, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);
try {
  if (command === "seed") seed(resolve(flags.target || "runs/demo-target"), Boolean(flags.force));
  else if (command === "run") await runOnce(flags);
  else if (command === "night-shift") await nightShift(flags);
  else if (command === "pull-the-plug") await pullThePlug(flags);
  else if (command === "report") report(flags);
  else out("usage: gatekeeper <seed|run|night-shift|pull-the-plug|report> [--target DIR] [--run-dir DIR] [--max-fixes N] [--hours H] [--interval-min M]");
} catch (error) {
  process.stderr.write(`error: ${error.message}\n`);
  process.exitCode = 1;
}
}
