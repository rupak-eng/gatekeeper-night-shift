Create exactly one file: src/ledger.mjs. Do not create or edit any other file.

Node.js >=22 ESM, only node:fs, node:path, node:crypto imports. Clean, commented, SonarQube-friendly code (no var, no ==, no console.log, no TODO).

Exports:
- `nowIso()` returns new Date().toISOString().
- `findingId(finding)` returns first 16 hex chars of sha256 of `${rule}|${file}|${line}|${message}`.
- `class Ledger` constructor(dir): ensures dir exists (mkdirSync recursive), sets this.dir, this.logFile = join(dir, "run.jsonl"), this.checkpointFile = join(dir, "checkpoint.json").
  - `append(event)`: adds ts: nowIso() if missing, appends JSON line to logFile, returns the event object.
  - `events()`: returns array of parsed JSON lines, [] if file missing; skip blank lines.
  - `has(key)`: true if any event has idempotencyKey === key.
  - `saveCheckpoint(data)`: atomic write via temp file + renameSync.
  - `loadCheckpoint()`: parsed checkpoint or null if missing.
- `summarize(events)`: returns { startedAt, endedAt, cycles, findings, fixed, blocked, parked, rolledBack, heartbeats } counting events by their `type` field: "cycle.start" -> cycles, "finding" -> findings, "fix.verified" -> fixed, "fix.blocked" -> blocked, "finding.parked" -> parked, "fix.rolled_back" -> rolledBack, "heartbeat" -> heartbeats. startedAt/endedAt are first/last event ts or null.

Keep it under 130 lines.
