#!/usr/bin/env bash
set -euo pipefail

SERVER_NAME="supathings"
PACKAGE_NAME="supathings-mcp"
DRY_RUN=false
TARGETS=()

print_help() {
  cat <<'EOF'
Install SupaThings MCP in local AI CLI clients.

Usage:
  scripts/install-clients.sh [--all|--codex|--claude|--gemini] [--name NAME] [--package PKG] [--dry-run]

Examples:
  scripts/install-clients.sh --all
  scripts/install-clients.sh --codex --claude
  scripts/install-clients.sh --all --name supathings --package supathings-mcp
  scripts/install-clients.sh --all --dry-run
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

command_exists() {
  command -v "$1" >/dev/null 2>&1
}

list_contains_server() {
  local cli="$1"
  local server="$2"

  if ! command_exists "$cli"; then
    return 1
  fi

  case "$cli" in
    codex)
      codex mcp list 2>/dev/null | grep -Eiq "(^|[[:space:]])${server}([[:space:]]|$)"
      ;;
    claude)
      claude mcp list 2>/dev/null | grep -Eiq "(^|[[:space:]])${server}([[:space:]]|$)"
      ;;
    gemini)
      gemini mcp list 2>/dev/null | grep -Eiq "(^|[[:space:]])${server}([[:space:]]|$)" \
        || gemini mcp list -s user 2>/dev/null | grep -Eiq "(^|[[:space:]])${server}([[:space:]]|$)"
      ;;
    *)
      return 1
      ;;
  esac
}

install_codex() {
  if ! command_exists codex; then
    log "SKIP codex: command not found"
    return 0
  fi

  if $DRY_RUN; then
    run_or_print codex mcp add "$SERVER_NAME" -- npx -y "$PACKAGE_NAME"
    return 0
  fi

  if list_contains_server codex "$SERVER_NAME"; then
    log "OK codex: '${SERVER_NAME}' already configured"
    return 0
  fi

  log "Installing in Codex..."
  if codex mcp add "$SERVER_NAME" -- npx -y "$PACKAGE_NAME"; then
    log "OK codex: added '${SERVER_NAME}'"
  else
    log "WARN codex: unable to add '${SERVER_NAME}' (possibly already present or CLI syntax changed)"
  fi
}

install_claude() {
  if ! command_exists claude; then
    log "SKIP claude: command not found"
    return 0
  fi

  if $DRY_RUN; then
    run_or_print claude mcp add --transport stdio "$SERVER_NAME" -- npx -y "$PACKAGE_NAME"
    return 0
  fi

  if list_contains_server claude "$SERVER_NAME"; then
    log "OK claude: '${SERVER_NAME}' already configured"
    return 0
  fi

  log "Installing in Claude Code..."
  if claude mcp add --transport stdio "$SERVER_NAME" -- npx -y "$PACKAGE_NAME"; then
    log "OK claude: added '${SERVER_NAME}'"
  else
    log "WARN claude: unable to add '${SERVER_NAME}' (possibly already present or CLI syntax changed)"
  fi
}

install_gemini() {
  if ! command_exists gemini; then
    log "SKIP gemini: command not found"
    return 0
  fi

  if $DRY_RUN; then
    run_or_print gemini mcp add -s user "$SERVER_NAME" npx -y "$PACKAGE_NAME"
    return 0
  fi

  log "Installing in Gemini CLI..."
  if gemini mcp add -s user "$SERVER_NAME" npx -y "$PACKAGE_NAME"; then
    log "OK gemini: added '${SERVER_NAME}'"
  else
    log "WARN gemini: unable to add '${SERVER_NAME}' (possibly already present or CLI syntax changed)"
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
    --package)
      shift
      PACKAGE_NAME="${1:-}"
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

log "Installing '${SERVER_NAME}' from npm package '${PACKAGE_NAME}'..."
for target in "${TARGETS[@]}"; do
  case "$target" in
    codex) install_codex ;;
    claude) install_claude ;;
    gemini) install_gemini ;;
  esac
done

log "Done."
