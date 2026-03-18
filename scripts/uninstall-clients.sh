#!/usr/bin/env bash
set -euo pipefail

SERVER_NAME="supathings"
DRY_RUN=false
TARGETS=()

print_help() {
  cat <<'EOF'
Uninstall SupaThings MCP from local AI CLI clients.

Usage:
  scripts/uninstall-clients.sh [--all|--codex|--claude|--gemini] [--name NAME] [--dry-run]

Examples:
  scripts/uninstall-clients.sh --all
  scripts/uninstall-clients.sh --codex --claude
  scripts/uninstall-clients.sh --all --name supathings
  scripts/uninstall-clients.sh --all --dry-run
EOF
}

log() {
  printf '%s\n' "$*"
}

run_or_print() {
  if $DRY_RUN; then
    log "[dry-run] $*"
    return 0
  fi
  "$@"
}

try_cmd() {
  if $DRY_RUN; then
    log "[dry-run] $*"
    return 0
  fi
  "$@" >/dev/null 2>&1
}

command_exists() {
  command -v "$1" >/dev/null 2>&1
}

try_remove() {
  local cli="$1"
  local server="$2"

  case "$cli" in
    codex)
      try_cmd codex mcp remove "$server" && return 0
      try_cmd codex mcp rm "$server" && return 0
      ;;
    claude)
      try_cmd claude mcp remove "$server" && return 0
      try_cmd claude mcp rm "$server" && return 0
      ;;
    gemini)
      try_cmd gemini mcp remove -s user "$server" && return 0
      try_cmd gemini mcp remove "$server" && return 0
      try_cmd gemini mcp rm -s user "$server" && return 0
      try_cmd gemini mcp rm "$server" && return 0
      ;;
  esac
  return 1
}

uninstall_codex() {
  if ! command_exists codex; then
    log "SKIP codex: command not found"
    return 0
  fi
  if $DRY_RUN; then
    run_or_print codex mcp remove "$SERVER_NAME"
    log "OK codex: would remove '${SERVER_NAME}'"
    return 0
  fi
  if try_remove codex "$SERVER_NAME"; then
    log "OK codex: removed '${SERVER_NAME}'"
  else
    log "INFO codex: '${SERVER_NAME}' not found or remove command unsupported"
  fi
}

uninstall_claude() {
  if ! command_exists claude; then
    log "SKIP claude: command not found"
    return 0
  fi
  if $DRY_RUN; then
    run_or_print claude mcp remove "$SERVER_NAME"
    log "OK claude: would remove '${SERVER_NAME}'"
    return 0
  fi
  if try_remove claude "$SERVER_NAME"; then
    log "OK claude: removed '${SERVER_NAME}'"
  else
    log "INFO claude: '${SERVER_NAME}' not found or remove command unsupported"
  fi
}

uninstall_gemini() {
  if ! command_exists gemini; then
    log "SKIP gemini: command not found"
    return 0
  fi
  if $DRY_RUN; then
    run_or_print gemini mcp remove -s user "$SERVER_NAME"
    log "OK gemini: would remove '${SERVER_NAME}'"
    return 0
  fi
  if try_remove gemini "$SERVER_NAME"; then
    log "OK gemini: removed '${SERVER_NAME}'"
  else
    log "INFO gemini: '${SERVER_NAME}' not found or remove command unsupported"
  fi
}

if [ "$#" -eq 0 ]; then
  TARGETS=(codex claude gemini)
fi

while [ "$#" -gt 0 ]; do
  case "$1" in
    --all)
      TARGETS=(codex claude gemini)
      ;;
    --codex)
      TARGETS+=("codex")
      ;;
    --claude)
      TARGETS+=("claude")
      ;;
    --gemini)
      TARGETS+=("gemini")
      ;;
    --name)
      shift
      SERVER_NAME="${1:-}"
      ;;
    --dry-run)
      DRY_RUN=true
      ;;
    -h|--help)
      print_help
      exit 0
      ;;
    *)
      log "Unknown option: $1"
      print_help
      exit 1
      ;;
  esac
  shift
done

if [ "${#TARGETS[@]}" -eq 0 ]; then
  TARGETS=(codex claude gemini)
fi

log "Removing '${SERVER_NAME}'..."
for target in "${TARGETS[@]}"; do
  case "$target" in
    codex) uninstall_codex ;;
    claude) uninstall_claude ;;
    gemini) uninstall_gemini ;;
  esac
done

log "Done."
