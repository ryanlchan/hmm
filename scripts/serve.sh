#!/usr/bin/env bash
set -euo pipefail

# serve.sh - Launch the llm-feedback UI with optional preloaded text
#
# Usage: serve.sh [PRELOAD_FILE]
#   PRELOAD_FILE: path to a text file whose contents will be preloaded into the UI

SKILL_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT=8723

# Create a temp directory for serving
TMPDIR=$(mktemp -d)

# Copy the UI
cp "$SKILL_ROOT/index.html" "$TMPDIR/index.html"

# Copy preload file if provided
if [[ "${1:-}" != "" && -f "$1" ]]; then
  cp "$1" "$TMPDIR/.hmm_preload.txt"
fi

# Kill any existing server on the port
lsof -ti:"$PORT" | xargs kill 2>/dev/null || true

# Start background HTTP server
cd "$TMPDIR" && python3 -m http.server "$PORT" &>/dev/null &

# Open the browser
if [[ -n "${1:-}" ]]; then
  open "http://localhost:$PORT/index.html?file=.hmm_preload.txt"
else
  open "http://localhost:$PORT/index.html"
fi
