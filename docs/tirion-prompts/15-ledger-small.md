Write src/ledger.mjs, Node ESM, sync fs only, compact (<90 lines). write_file once, stop. No placeholders, no async.

Exports: nowIso(); findingId({rule,file,line,message}) = sha256 hex of `rule|file|line|message` sliced 16; class Ledger; summarize(events).

Ledger(dir): mkdirSync recursive; logFile=join(dir,"run.jsonl"); checkpointFile=join(dir,"checkpoint.json").
append(event): stamped = ts present ? event : {...event, ts:nowIso()}; appendFileSync JSON+newline; return stamped.
events(): [] if log missing; parse each non-blank line; if LAST non-blank line fails parse, skip it (torn append); corrupt earlier line throws.
has(key): events().some(e=>e.idempotencyKey===key).
saveCheckpoint(data): write checkpointFile+".tmp" JSON, renameSync to checkpointFile.
loadCheckpoint(): null if missing else JSON.parse(read).

summarize(events): {startedAt:first ts|null, endedAt:last ts|null, cycles, findings, fixed, blocked, parked, rolledBack, heartbeats, findingEvents, blockedAttempts, parkedEvents}. cycles/rolledBack/heartbeats = event counts of cycle.start/fix.rolled_back/heartbeat. findings/fixed/blocked/parked = UNIQUE findingId counts for finding/fix.verified/fix.blocked/finding.parked (missing findingId counts once each). findingEvents/blockedAttempts/parkedEvents = raw counts.
