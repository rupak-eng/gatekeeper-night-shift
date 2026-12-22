Rewrite src/ledger.mjs (Node ESM). Use write_file once, then stop. Keep the existing public API and behaviour, with two fixes.

Existing API to preserve exactly:
- nowIso() -> ISO string
- findingId({rule,file,line,message}) -> 16-char sha256 hex of `${rule}|${file}|${line}|${message}`
- class Ledger(dir): creates dir; logFile=dir/run.jsonl; checkpointFile=dir/checkpoint.json
  - append(event): stamps ts if missing, appends JSON line, returns stamped event
  - events(): all events in order, [] if no file, blank lines skipped
  - has(key): any event with idempotencyKey === key
  - saveCheckpoint(data): atomic via checkpoint.json.tmp + rename
  - loadCheckpoint(): parsed JSON or null
- summarize(events) -> {startedAt, endedAt, cycles, findings, fixed, blocked, parked, rolledBack, heartbeats}

Fix 1 — torn final record: in events(), if the LAST non-empty line fails JSON.parse (interrupted append), skip it silently. A corrupt line anywhere else must still throw.
Fix 2 — deduplicated counts: findings/fixed/blocked/parked count UNIQUE findingId values (events without findingId each count once). cycles/rolledBack/heartbeats count events as before. Add fields: findingEvents, blockedAttempts, parkedEvents with the raw event counts. startedAt/endedAt unchanged.
