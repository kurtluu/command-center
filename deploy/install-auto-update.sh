#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/command-center}"
PLIST_DIR="${PLIST_DIR:-$HOME/Library/LaunchAgents}"
REPO_URL="${REPO_URL:-https://github.com/kurtluu/command-center.git}"
plist="$PLIST_DIR/local.command-center-updater.plist"
domain="gui/$(id -u)"
service="$domain/local.command-center-updater"

unload() {
  launchctl bootout "$service" 2>/dev/null || true
  for _ in $(seq 1 20); do
    launchctl print "$service" >/dev/null 2>&1 || return 0
    sleep 0.5
  done
  echo "Could not unload $service" >&2
  return 1
}

case "${1:-}" in
  --uninstall)
    unload
    rm -f "$plist"
    echo "Auto-update disabled; Command Center is unchanged."
    exit 0
    ;;
  "") ;;
  *) echo "Usage: $0 [--uninstall]" >&2; exit 1 ;;
esac

cd "$APP_DIR"
unload
if [[ ! -e .git ]]; then
  git init
  git remote add origin "$REPO_URL"
fi
if ! git rev-parse --verify HEAD >/dev/null 2>&1; then
  git fetch origin main
  for path in .env.local config/command-center.json fixtures; do
    if [[ -n "$(git ls-tree origin/main -- "$path")" ]]; then
      echo "Refusing to overwrite mini-local path: $path" >&2
      exit 1
    fi
  done
  local_lock="$(git hash-object package-lock.json 2>/dev/null || true)"
  if [[ "$local_lock" != "$(git rev-parse origin/main:package-lock.json)" ]]; then
    touch "$(git rev-parse --git-path command-center-deps-pending)"
  fi
  touch "$(git rev-parse --git-path command-center-update-pending)"
  git checkout -f -B main origin/main
fi

mkdir -p "$PLIST_DIR" "$HOME/Library/Logs"
sed "s|__HOME__|$HOME|g" deploy/local.command-center-updater.plist > "$plist"
launchctl bootstrap "$domain" "$plist"
echo "Auto-update enabled. See ~/Library/Logs/command-center-updater*.log."
