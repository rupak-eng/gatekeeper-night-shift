#!/bin/sh
# Run one headless Tirion build session: $1 = prompt file. Env: TIRION_BIN,
# TIRION_HOME, GROQ_API_KEY, GROQ_BASE_URL (or your own provider setup).
set -eu
cd "$(dirname "$0")"
"${TIRION_BIN:-tirion}" --prompt "@$1" --mode build --allow-tool 'write*'
