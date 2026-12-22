Write src/bin.mjs (Node ESM, no dependencies). Use write_file once, then stop.

Purpose: resolve external binaries to absolute paths so spawnSync never relies on PATH (Sonar S4036).

Export function resolveBin(name, env = process.env):
- If env[`${name.toUpperCase()}_BIN`] is set, verify it is an absolute path and executable (fs accessSync X_OK); return it, else throw Error(`<NAME>_BIN is not an executable absolute path: <value>`).
- Else search these directories in order: /usr/local/bin, /usr/bin, /bin, /opt/homebrew/bin. Return first `<dir>/<name>` that is executable.
- npm special case: also check join(dirname(process.execPath), "npm") first among candidates.
- If none found, throw Error(`could not find executable ${name} in trusted directories; set ${name.toUpperCase()}_BIN`).
- Cache results in a Map keyed by name (only for the no-env-override path is fine; simplest: cache by name+override value).
Keep it under 60 lines with a short header comment.
