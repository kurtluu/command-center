#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
export GIT_TERMINAL_PROMPT=0
APP_DIR="${APP_DIR:-$HOME/command-center}"
BRANCH="${BRANCH:-main}"
LOCK_DIR="${LOCK_DIR:-$HOME/.local/state/command-center/auto-update.lock}"
PLIST_DIR="${PLIST_DIR:-$HOME/Library/LaunchAgents}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:4321/api/dashboard}"

fail() { echo "Auto-update: $*" >&2; exit 1; }

mkdir -p -m 700 "$(dirname "$LOCK_DIR")"
if ! mkdir -m 700 "$LOCK_DIR" 2>/dev/null; then
  [[ -d "$LOCK_DIR" ]] || fail "cannot create lock directory: $LOCK_DIR"
  read -r owner 2>/dev/null < "$LOCK_DIR/pid" || exit 0
  [[ "$owner" =~ ^[1-9][0-9]*$ ]] || fail "invalid PID in $LOCK_DIR/pid"
  kill -0 "$owner" 2>/dev/null && exit 0
  # Only one contender can remove the dead owner's marker.
  rmdir "$LOCK_DIR/owner-$owner" 2>/dev/null || exit 0
  rm "$LOCK_DIR/pid"
  rmdir "$LOCK_DIR"
  mkdir -m 700 "$LOCK_DIR" 2>/dev/null || exit 0
fi

cleanup() {
  rm -f "$LOCK_DIR/pid"
  rmdir "$LOCK_DIR/owner-$$" 2>/dev/null || true
  rmdir "$LOCK_DIR"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
mkdir "$LOCK_DIR/owner-$$"
printf '%s\n' "$$" > "$LOCK_DIR/pid"

cd "$APP_DIR"
[[ "$(git symbolic-ref --quiet --short HEAD)" == "$BRANCH" ]] ||
  fail "expected to be on local branch $BRANCH"
git fetch origin "$BRANCH" --quiet
head="$(git rev-parse HEAD)"
target="$(git rev-parse "origin/$BRANCH")"
pending="$(git rev-parse --git-path command-center-update-pending)"
deps_pending="$(git rev-parse --git-path command-center-deps-pending)"
if [[ "$head" == "$target" && ! -e "$pending" ]]; then
  exit 0
fi

[[ -z "$(git status --porcelain --untracked-files=no)" ]] ||
  fail "local tracked changes prevent deployment; restore a clean checkout"
git merge-base --is-ancestor "$head" "$target" ||
  fail "local $BRANCH cannot fast-forward to origin/$BRANCH"
if [[ "$head" != "$target" ]]; then
  if [[ -n "$(git diff --name-only "$head" "$target" -- package-lock.json)" ]]; then
    touch "$deps_pending"
  fi
  touch "$pending"
  git merge --ff-only --no-overwrite-ignore "origin/$BRANCH" ||
    fail "could not fast-forward to origin/$BRANCH; check for conflicting local files"
fi

if [[ -e "$deps_pending" || ! -d node_modules ]]; then
  touch "$deps_pending"
  npm ci --no-audit --no-fund --loglevel=error || fail "npm ci failed; not restarting"
  rm "$deps_pending"
fi
npm run build || fail "build failed; not restarting"

if [[ "${SKIP_RESTART:-0}" != 1 ]]; then
  mkdir -p "$PLIST_DIR" "$HOME/Library/Logs"
  plist="$PLIST_DIR/local.command-center.plist"
  sed "s|__HOME__|$HOME|g" deploy/local.command-center.plist > "$plist"
  domain="gui/$(id -u)"
  service="$domain/local.command-center"
  launchctl bootout "$service" 2>/dev/null || true
  for _ in $(seq 1 20); do
    launchctl print "$service" >/dev/null 2>&1 || break
    sleep 0.5
  done
  for attempt in 1 2 3 4 5; do
    if launchctl bootstrap "$domain" "$plist"; then
      break
    fi
    [[ "$attempt" != 5 ]] || fail "launchctl bootstrap kept failing"
    sleep 2
  done
  for _ in $(seq 1 30); do
    curl -fsS --max-time 1 -o /dev/null "$HEALTH_URL" 2>/dev/null && break
    sleep 1
  done
  curl -fsS --max-time 5 -o /dev/null "$HEALTH_URL" ||
    fail "service not answering; see ~/Library/Logs/command-center.err.log"
fi

rm "$pending"
echo "Deployed $target from origin/$BRANCH"
