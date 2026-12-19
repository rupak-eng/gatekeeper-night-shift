import { mkdirSync, appendFileSync, readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

/**
 * Returns the current UTC time as an ISO 8601 string.
 * @returns {string}
 */
export function nowIso() {
    return new Date().toISOString();
}

/**
 * Computes a stable 16-char hex id for a finding.
 * @param {{rule: string, file: string, line: number, message: string}} finding
 * @returns {string}
 */
export function findingId(finding) {
    return createHash("sha256")
        .update(`${finding.rule}|${finding.file}|${finding.line}|${finding.message}`)
        .digest("hex")
        .slice(0, 16);
}

/** Append-only run log with checkpoints. */
export class Ledger {
    /**
     * @param {string} dir - Log directory, created if missing.
     */
    constructor(dir) {
        this.dir = dir;
        this.logFile = path.join(dir, "run.jsonl");
        this.checkpointFile = path.join(dir, "checkpoint.json");
        mkdirSync(dir, { recursive: true });
    }

    /**
     * Append one event, stamping ts if missing.
     * @param {Record<string, unknown>} event
     * @returns {Record<string, unknown>} the event as stored
     */
    append(event) {
        const stamped = event.ts === undefined ? { ...event, ts: nowIso() } : event;
        appendFileSync(this.logFile, JSON.stringify(stamped) + "\n", "utf8");
        return stamped;
    }

    /**
     * All events, in file order; blank lines are skipped.
     * @returns {Array<Record<string, unknown>>}
     */
    events() {
        if (!existsSync(this.logFile)) {
            return [];
        }
        return readFileSync(this.logFile, "utf8")
            .split("\n")
            .filter((line) => line.trim() !== "")
            .map((line) => JSON.parse(line));
    }

    /**
     * Whether an event with this idempotency key was already logged.
     * @param {string} key
     * @returns {boolean}
     */
    has(key) {
        return this.events().some((event) => event.idempotencyKey === key);
    }

    /**
     * Atomically persist checkpoint data as JSON.
     * @param {unknown} data
     */
    saveCheckpoint(data) {
        const tmp = this.checkpointFile + ".tmp";
        writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
        renameSync(tmp, this.checkpointFile);
    }

    /**
     * Load checkpoint data, or null if none exists.
     * @returns {unknown|null}
     */
    loadCheckpoint() {
        if (!existsSync(this.checkpointFile)) {
            return null;
        }
        return JSON.parse(readFileSync(this.checkpointFile, "utf8"));
    }
}

const TYPE_COUNTS = {
    "cycle.start": "cycles",
    finding: "findings",
    "fix.verified": "fixed",
    "fix.blocked": "blocked",
    "finding.parked": "parked",
    "fix.rolled_back": "rolledBack",
    heartbeat: "heartbeats",
};

/**
 * Aggregate run counters and wall-clock bounds from events.
 * @param {Array<Record<string, unknown>>} events
 * @returns {{startedAt: string|null, endedAt: string|null, cycles: number, findings: number, fixed: number, blocked: number, parked: number, rolledBack: number, heartbeats: number}}
 */
export function summarize(events) {
    const counts = { cycles: 0, findings: 0, fixed: 0, blocked: 0, parked: 0, rolledBack: 0, heartbeats: 0 };
    for (const event of events) {
        const label = TYPE_COUNTS[/** @type {string} */ (event.type)];
        if (label) {
            counts[label] += 1;
        }
    }
    return {
        startedAt: events.length > 0 ? events[0].ts ?? null : null,
        endedAt: events.length > 0 ? events.at(-1).ts ?? null : null,
        ...counts,
    };
}