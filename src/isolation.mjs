// Per-attempt isolation: the fixer and tests operate only in a
// detached git worktree candidate. The original target is never mutated
// by the agent, and verified fixes are patches for a human to apply.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, readlinkSync, symlinkSync, writeFileSync,
  realpathSync, rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { resolveBin } from "./bin.mjs";

function git(args, cwd) {
  // --no-optional-locks: read-only commands (status/ls-files) must never
  // refresh/write the real index (racy-clean stat cache) as a side effect.
  return spawnSync(resolveBin("git"), ["--no-optional-locks", ...args],
    { cwd, encoding: "utf8" });
}

// Git blob object ID: SHA-1 over "blob <len>\0<bytes>" is git's own
// object format, required to compare against the blob IDs git itself
// reports (ls-files --stage / ls-tree). This is object identity, not a
// security control: nothing trusts it for authentication or integrity
// against an attacker, and all security-relevant digests in this
// project use SHA-256. Replacing it would make comparison with git's
// hashes impossible.
function gitBlobId(bytes) {
  return createHash("sha1") // NOSONAR -- S4790: git blob object identity, see above; not a security control
    .update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export function targetState(targetDir) {
  const root = resolve(targetDir);
  const inside = git(["-C", root, "rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return { supported: false, reason: "target is not a git work tree; parked rather than copying over user work" };
  }
  const head = git(["-C", root, "rev-parse", "HEAD"]);
  if (head.status !== 0) {
    return { supported: false, reason: "target has no HEAD commit; parked rather than copying over user work" };
  }
  const status = git(["-C", root, "status", "--porcelain=v1"]);
  if (status.status !== 0) {
    return { supported: false, reason: "could not read target git status; parked" };
  }
  if (status.stdout.trim() !== "") {
    return {
      supported: false, head: head.stdout.trim(),
      reason: "target has dirty or untracked work; parked rather than copying over user work",
    };
  }
  return { supported: true, head: head.stdout.trim() };
}

export function createCandidate({ targetDir, runDir, attemptId, head }) {
  if (!/^[A-Za-z0-9-]+$/.test(attemptId)) {
    throw new Error(`unsafe attemptId: ${attemptId}`);
  }
  const candidatesRoot = join(resolve(runDir), "candidates");
  mkdirSync(candidatesRoot, { recursive: true });
  // Symlink hazard: the candidates root must really live under runDir.
  const realRun = realpathSync(resolve(runDir));
  const realRoot = realpathSync(candidatesRoot);
  if (relative(realRun, realRoot).startsWith("..")) {
    throw new Error("candidates root escapes run directory via symlink; refusing");
  }
  const candidateDir = join(realRoot, attemptId);
  if (existsSync(candidateDir)) {
    throw new Error(`candidate already exists, preserving it: ${candidateDir}`);
  }
  const add = git(
    ["-C", resolve(targetDir), "worktree", "add", "--detach", candidateDir, head],
  );
  if (add.status !== 0) {
    throw new Error(`git worktree add failed: ${(add.stderr || "").slice(0, 300)}`);
  }
  const candidateHead = git(["-C", candidateDir, "rev-parse", "HEAD"]);
  if (candidateHead.stdout.trim() !== head) {
    throw new Error("candidate HEAD does not match target HEAD; preserving for review");
  }
  return candidateDir;
}

// Every candidate is retained for human review, whatever the outcome.
// Nothing here deletes or force-removes a worktree: partial fixer output,
// untracked files and later human edits must survive until a human
// inspects and manually cleans up (see README).
function indexDigest(candidateDir) {
  const gitDir = git(["-C", candidateDir, "rev-parse", "--git-dir"]).stdout?.trim();
  if (!gitDir) return null;
  const indexPath = join(resolve(candidateDir, gitDir), "index");
  if (!existsSync(indexPath)) return "no-index";
  return createHash("sha256").update(readFileSync(indexPath)).digest("hex");
}

// Capture the full candidate patch WITHOUT touching the candidate's real
// index: staging happens in an isolated temporary index seeded from HEAD.
// Staged/unstaged state and file bytes in the retained candidate are
// preserved; any inconsistency fails closed with an error.
function candidateByteDigest(candidateDir) {
  // Hash tracked + untracked + ignored file bytes/modes/symlink targets.
  // Unchanged porcelain status/index do NOT prove bytes stayed unchanged;
  // a same-status concurrent edit must be detected here.
  const list = git(["-C", candidateDir, "ls-files", "-z",
    "--cached", "--others", "--ignored", "--exclude-standard"]);
  if (list.status !== 0) return null;
  const hash = createHash("sha256");
  for (const path of (list.stdout ?? "").split("\0").filter(Boolean).sort()) {
    const absolute = join(candidateDir, path);
    let stat;
    try { stat = lstatSync(absolute); } catch { hash.update(`${path}\0missing\0`); continue; }
    if (stat.isSymbolicLink()) {
      hash.update(`${path}\0symlink\0${readlinkSync(absolute)}\0`);
    } else if (stat.isFile()) {
      hash.update(`${path}\0${stat.mode & 0o7777}\0`);
      hash.update(readFileSync(absolute));
      hash.update("\0");
    } else {
      hash.update(`${path}\0other\0`);
    }
  }
  return hash.digest("hex");
}

export function candidateChanges(candidateDir, { onCapture = null, onAfterAdd = null } = {}) {
  const statusBefore = git(["-C", candidateDir, "status", "--porcelain=v1", "-z"]);
  const changedFiles = (statusBefore.stdout ?? "")
    .split("\0").filter(Boolean).map((entry) => entry.slice(3));
  const digestBefore = indexDigest(candidateDir);
  const bytesBefore = candidateByteDigest(candidateDir);
  if (bytesBefore === null) {
    return { changedFiles, patch: null, error: "could not hash candidate bytes; failing closed" };
  }
  if (onCapture) onCapture(); // test seam: simulate concurrent edit mid-capture
  const tempDir = mkdtempSync(join(tmpdir(), "gk-index-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(tempDir, "index") };
  const gitTemp = (args) =>
    spawnSync(resolveBin("git"), args, { cwd: candidateDir, encoding: "utf8", env });
  try {
    const readTree = gitTemp(["read-tree", "HEAD"]);
    if (readTree.status !== 0) {
      return { changedFiles, patch: null, error: `temp-index read-tree failed: ${(readTree.stderr || "").slice(0, 200)}` };
    }
    const add = gitTemp(["add", "-A"]);
    if (add.status !== 0) {
      return { changedFiles, patch: null, error: `temp-index add failed: ${(add.stderr || "").slice(0, 200)}` };
    }
    if (onAfterAdd) onAfterAdd(); // test seam: edit-and-revert after add
    // Prove the captured tree matches the stable candidate bytes/modes:
    // every temp-index blob must equal git hash-object of the current
    // candidate file. This catches A-hashed / B-captured / A-restored,
    // where both byte digests say A but the patch would contain B.
    const staged = spawnSync(resolveBin("git"),
      ["ls-files", "--stage", "-z"],
      { cwd: candidateDir, env }); // Buffer: paths may contain newlines/non-UTF8
    if (staged.status !== 0) {
      return { changedFiles, patch: null, error: "could not list captured tree; failing closed" };
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (const rawEntry of staged.stdout.toString("latin1").split("\0").filter(Boolean)) {
      let entry;
      try {
        entry = decoder.decode(Buffer.from(rawEntry, "latin1"));
      } catch {
        return { changedFiles, patch: null, error: "captured path is not valid UTF-8; failing closed rather than skipping it" };
      }
      const match = entry.match(/^(\d+) ([0-9a-f]+) \d+\t([\s\S]+)$/);
      if (!match) {
        return { changedFiles, patch: null, error: "unparseable captured-tree entry; failing closed rather than skipping it" };
      }
      const [, mode, blob, path] = match;
      const absolute = join(candidateDir, path);
      let stat;
      try { stat = lstatSync(absolute); } catch {
        return { changedFiles, patch: null, error: `captured path missing in candidate: ${path}; failing closed` };
      }
      const currentMode = stat.isSymbolicLink() ? "120000"
        : (stat.mode & 0o111) ? "100755" : "100644";
      if (currentMode !== mode) {
        return { changedFiles, patch: null, error: `captured mode mismatch for ${path}; failing closed` };
      }
      let currentBlob;
      if (stat.isSymbolicLink()) {
        const target = readlinkSync(absolute);
        currentBlob = gitBlobId(Buffer.from(target));
      } else {
        const hash = spawnSync(resolveBin("git"),
          ["--no-optional-locks", "-C", candidateDir, "hash-object", "--", path],
          { encoding: "utf8" });
        currentBlob = hash.status === 0 ? hash.stdout.trim() : null;
      }
      if (currentBlob !== blob) {
        return { changedFiles, patch: null, error: `captured tree does not match stable candidate bytes for ${path} (transient edit during capture); patch not claimed consistent, candidate preserved` };
      }
    }
    const diff = gitTemp(["diff", "--cached", "--binary"]);
    if (diff.status !== 0) {
      return { changedFiles, patch: null, error: `temp-index diff failed: ${(diff.stderr || "").slice(0, 200)}` };
    }
    // Fail closed if capture somehow disturbed the retained candidate.
    if (indexDigest(candidateDir) !== digestBefore) {
      return { changedFiles, patch: null, error: "candidate index changed during capture; failing closed" };
    }
    const statusAfter = git(["-C", candidateDir, "status", "--porcelain=v1", "-z"]);
    if (statusAfter.stdout !== statusBefore.stdout) {
      return { changedFiles, patch: null, error: "candidate status changed during capture; failing closed" };
    }
    if (candidateByteDigest(candidateDir) !== bytesBefore) {
      return { changedFiles, patch: null, error: "candidate file bytes changed during capture (concurrent edit); patch not claimed consistent, candidate preserved" };
    }
    const tree = gitTemp(["write-tree"]);
    if (tree.status !== 0) {
      return { changedFiles, patch: null, error: "could not write captured tree object; failing closed" };
    }
    return { changedFiles, patch: diff.stdout, treeOid: tree.stdout.trim(), error: null };
  } finally {
    // Only our own temporary index directory is removed.
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export { candidateByteDigest };

// Materialize the captured tree object into a separate verification
// workspace. The retained candidate and original are never touched;
// the verification workspace is preserved for review, never cleaned up.
export function materializeVerification({ targetDir, runDir, attemptId, treeOid }) {
  if (!/^[A-Za-z0-9-]+$/.test(attemptId) || !/^[0-9a-f]{40,64}$/.test(treeOid)) {
    throw new Error("unsafe attemptId or treeOid for verification workspace");
  }
  const root = join(resolve(runDir), "verification");
  mkdirSync(root, { recursive: true });
  const realRun = realpathSync(resolve(runDir));
  const realRoot = realpathSync(root);
  if (relative(realRun, realRoot).startsWith("..")) {
    throw new Error("verification root escapes run directory via symlink; refusing");
  }
  const verifyDir = join(realRoot, attemptId);
  if (existsSync(verifyDir)) {
    throw new Error(`verification workspace already exists, preserving it: ${verifyDir}`);
  }
  mkdirSync(verifyDir, { recursive: true });
  // Raw blob materialization: read tree entries and write blob bytes
  // directly. No checkout, so no EOL conversion and no clean/smudge
  // filters from repo config/attributes are ever invoked.
  const gitRaw = (args) => spawnSync(resolveBin("git"),
    ["--no-optional-locks", "-C", resolve(targetDir), ...args],
    { maxBuffer: 64 * 1024 * 1024 });
  const listing = gitRaw(["ls-tree", "-r", "-z", treeOid]);
  if (listing.status !== 0) throw new Error("ls-tree of captured tree failed");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries = [];
  for (const raw of listing.stdout.toString("latin1").split("\0").filter(Boolean)) {
    let entry;
    try { entry = decoder.decode(Buffer.from(raw, "latin1")); }
    catch { throw new Error("captured path is not valid UTF-8; failing closed"); }
    const match = entry.match(/^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/);
    if (!match) throw new Error("unparseable tree entry; failing closed");
    const [, mode, type, oid, path] = match;
    if (type !== "blob" || !["100644", "100755", "120000"].includes(mode)) {
      throw new Error(`unsupported tree entry ${mode} ${type} ${path}; failing closed`);
    }
    if (path.startsWith("/") || path.split("/").includes("..")) {
      throw new Error(`unsafe captured path: ${path}; failing closed`);
    }
    entries.push({ mode, oid, path });
  }
  for (const { mode, oid, path } of entries) {
    const blob = gitRaw(["cat-file", "blob", oid]);
    if (blob.status !== 0) throw new Error(`cat-file failed for ${path}`);
    const absolute = join(verifyDir, path);
    mkdirSync(dirname(absolute), { recursive: true });
    if (mode === "120000") {
      const target = blob.stdout.toString("utf8");
      if (target.startsWith("/") || target.split("/").includes("..")) {
        throw new Error(`unsafe symlink in captured tree: ${path} -> ${target}; failing closed`);
      }
      symlinkSync(target, absolute);
    } else {
      writeFileSync(absolute, blob.stdout);
      chmodSync(absolute, mode === "100755" ? 0o755 : 0o644);
    }
  }
  // Compare materialized tree to captured tree before scan/tests:
  // every entry present with matching mode and blob hash, no extras.
  const expected = new Map(entries.map((e) => [e.path, e]));
  const seen = new Set();
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const absolute = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = lstatSync(absolute);
      if (stat.isDirectory() && !stat.isSymbolicLink()) { walk(absolute, rel); continue; }
      const entry = expected.get(rel);
      if (!entry) throw new Error(`extra file in verification tree: ${rel}`);
      seen.add(rel);
      const mode = stat.isSymbolicLink() ? "120000"
        : (stat.mode & 0o111) ? "100755" : "100644";
      if (mode !== entry.mode) throw new Error(`mode mismatch in verification tree: ${rel}`);
      const bytes = stat.isSymbolicLink()
        ? Buffer.from(readlinkSync(absolute)) : readFileSync(absolute);
      const oid = gitBlobId(bytes);
      if (oid !== entry.oid) {
        throw new Error(`materialized bytes differ from captured blob: ${rel}`);
      }
    }
  };
  walk(verifyDir, "");
  if (seen.size !== expected.size) {
    throw new Error("verification tree missing captured entries; failing closed");
  }
  return verifyDir;
}

// Digest every file under a plain directory (verification workspace):
// relative path, mode, symlink target, bytes. Detects test-generated
// tracked/ignored files and mutations between before/after checks.
// It cannot rule out test-time ABA (edit-and-revert during tests).
export function directoryDigest(root) {
  const hash = createHash("sha256");
  const walk = (dir, prefix) => {
    const names = readdirSync(dir).sort();
    for (const name of names) {
      const absolute = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        hash.update(`${rel}\0symlink\0${readlinkSync(absolute)}\0`);
      } else if (stat.isDirectory()) {
        walk(absolute, rel);
      } else if (stat.isFile()) {
        hash.update(`${rel}\0${stat.mode & 0o7777}\0`);
        hash.update(readFileSync(absolute));
        hash.update("\0");
      } else {
        hash.update(`${rel}\0other\0`);
      }
    }
  };
  walk(root, "");
  return hash.digest("hex");
}
