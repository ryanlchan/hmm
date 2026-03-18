#!/usr/bin/env bash
set -euo pipefail

CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"
PREF_DIR="$CODEX_HOME/skill-state/hmm"
PREF_FILE="$PREF_DIR/mode"

case "${1:-}" in
  get)
    if [[ -f "$PREF_FILE" ]]; then
      cat "$PREF_FILE"
    fi
    ;;
  set)
    MODE="${2:-}"
    if [[ "$MODE" != "local" && "$MODE" != "web" ]]; then
      echo "Expected mode to be 'local' or 'web'" >&2
      exit 1
    fi
    mkdir -p "$PREF_DIR"
    printf '%s\n' "$MODE" > "$PREF_FILE"
    ;;
  *)
    echo "Usage: $0 get|set <local|web>" >&2
    exit 1
    ;;
esac
