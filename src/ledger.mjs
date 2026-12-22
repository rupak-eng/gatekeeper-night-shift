// ledger.mjs — append-only JSONL run log with checkpoints.
// Implemented directly from docs/tirion-prompts/15-ledger-small.md after
// repeated Tirion/Groq ITPM 413 failures truncated its writes (21 Dec 2026).
import {
  appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

export function nowIso() {
  return new Date().toISOString();
}

export function findingId({ rule, file, line, message }) {
  return createHash("sha256")
    .update(`${rule}|${file}|${line}|${message}`)
    .digest("hex")
    .slice(0, 16);
}

export class Ledger {
  constructor(dir) {
    this.dir = dir;
    this.logFile = join(dir, "run.jsonl");
    this.checkpointFile = join(dir, "checkpoint.json");
    mkdirSync(dir, { recursive: true });
  }

  append(event) {
    const stamped = event.ts === undefined ? { ...event, ts: nowIso() } : event;
    appendFileSync(this.logFile, JSON.stringify(stamped) + "\n", "utf8");
    return stamped;
  }

  events() {
    if (!existsSync(this.logFile)) return [];
    const lines = readFileSync(this.logFile, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "");
    const events = [];
    lines.forEach((line, index) => {
      try {
        events.push(JSON.parse(line));
      } catch (error) {
        // A torn final record (kill mid-append) is skipped; corruption
        // anywhere else is a real problem and must surface.
        if (index !== lines.length - 1) throw error;
      }
    });
    return events;
  }

  has(key) {
    return this.events().some((event) => event.idempotencyKey === key);
  }

  saveCheckpoint(data) {
    const tmp = this.checkpointFile + ".tmp";
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    renameSync(tmp, this.checkpointFile);
  }

  loadCheckpoint() {
    if (!existsSync(this.checkpointFile)) return null;
    return JSON.parse(readFileSync(this.checkpointFile, "utf8"));
  }
}

function uniqueCount(events, type) {
  const ids = new Set();
  let anonymous = 0;
  for (const event of events) {
    if (event.type !== type) continue;
    if (event.findingId) ids.add(event.findingId);
    else anonymous += 1;
  }
  return ids.size + anonymous;
}

export function summarize(events) {
  const count = (type) => events.filter((e) => e.type === type).length;
  return {
    startedAt: events.length > 0 ? events[0].ts ?? null : null,
    endedAt: events.length > 0 ? events.at(-1).ts ?? null : null,
    cycles: count("cycle.start"),
    findings: uniqueCount(events, "finding"),
    fixed: uniqueCount(events, "fix.verified"),
    blocked: uniqueCount(events, "fix.blocked"),
    parked: uniqueCount(events, "finding.parked"),
    rolledBack: count("fix.rolled_back"),
    heartbeats: count("heartbeat"),
    findingEvents: count("finding"),
    blockedAttempts: count("fix.blocked"),
    parkedEvents: count("finding.parked"),
  };
}
