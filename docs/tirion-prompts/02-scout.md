Create exactly one file: src/scout.mjs. Do not create or edit any other file.

Node.js >=22 ESM, only node:fs, node:path imports, plus `findingId` from "./ledger.mjs". Clean, commented, SonarQube-friendly code (no var, no ==, no console.log, no TODO, keep functions short).

Purpose: find tech-debt findings in a target repo, locally and from SonarQube Cloud.

Exports:
- `RULES`: array of { rule, severity, effortMinutes, safe, description } for:
  - "javascript:S3504" var instead of let/const, MINOR, 2, safe true
  - "javascript:S1440" == or != instead of ===/!==, MAJOR, 5, safe true
  - "javascript:S106" console.log left in code, MINOR, 2, safe true
  - "javascript:S1481" unused local variable (simple heuristic), MINOR, 5, safe false
  - "javascript:S1135" TODO/FIXME comment, INFO, 10, safe false
  - "javascript:S1523" eval / new Function dynamic code, CRITICAL, 30, safe false
  - "javascript:S3776" high branch count in one file (>12 if/for/while/&&/||/case), MAJOR, 45, safe false
- `scanTarget(targetDir)`: recursively walk targetDir skipping node_modules, .git, runs, coverage; scan .js/.mjs/.cjs files line by line with regexes for the rules above (S3776 is per-file, line 1). Return findings: { id, rule, severity, effortMinutes, safe, file (relative posix path), line, message, source: "local-scan" } where id = findingId(...). Avoid matching inside the scout's own rule strings is not required. For S1481: match `const NAME =` / `let NAME =` where NAME occurs only once in the file and is not exported.
- `async fetchSonarIssues({ baseUrl = "https://sonarcloud.io", token, projectKey, fetchImpl = fetch })`: if !token or !projectKey return { configured: false, issues: [], qualityGate: null }. Else GET `${baseUrl}/api/issues/search?componentKeys=${projectKey}&resolved=false&ps=100` with Authorization Bearer token; map issues to same finding shape (source "sonarqube", file from component after last ":", safe from RULES lookup default false, effortMinutes from effort string like "5min"/"1h" parsed, default 10). Also GET `${baseUrl}/api/qualitygates/project_status?projectKey=${projectKey}` and return qualityGate = projectStatus.status. On HTTP error throw Error with status.
- `mergeFindings(local, remote)`: dedupe by rule+file+line, prefer remote (sonarqube) entry, return array sorted by severity order CRITICAL, MAJOR, MINOR, INFO then file then line.

Keep it under 230 lines.
