// Resolve external binaries to absolute paths so spawnSync never relies on PATH (Sonar S4036).
import { accessSync, constants } from "node:fs";
import { join, dirname } from "node:path";

const SEARCH_DIRS = ["/usr/local/bin", "/usr/bin", "/bin", "/opt/homebrew/bin"];
const cache = new Map();

function isExecutable(p) {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveBin(name, env = process.env) {
  const override = env[`${name.toUpperCase()}_BIN`];

  if (override) {
    const ok = override.startsWith("/") && isExecutable(override);
    if (!ok) throw new Error(`${name.toUpperCase()}_BIN is not an executable absolute path: ${override}`);
    return override;
  }

  const cached = cache.get(name);
  if (cached) return cached;

  const candidates = name === "npm"
    ? [join(dirname(process.execPath), "npm"), ...SEARCH_DIRS.map((d) => join(d, name))]
    : SEARCH_DIRS.map((d) => join(d, name));

  for (const c of candidates) {
    if (isExecutable(c)) {
      cache.set(name, c);
      return c;
    }
  }

  throw new Error(`could not find executable ${name} in trusted directories; set ${name.toUpperCase()}_BIN`);
}