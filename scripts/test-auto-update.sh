#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export HOME="$scratch/home" CALLS="$scratch/calls"
export GIT_AUTHOR_NAME=Test GIT_COMMITTER_NAME=Test
export GIT_AUTHOR_EMAIL=test@example.com GIT_COMMITTER_EMAIL=test@example.com
export APP_DIR="$HOME/command-center" LOCK_DIR="$scratch/update.lock"
export HEALTH_URL="http://127.0.0.1:9999/test"
export PATH="$scratch/bin:$PATH"
mkdir -p "$HOME" "$scratch/bin" "$scratch/source"
touch "$CALLS"

cat > "$scratch/bin/npm" <<'STUB'
#!/bin/bash
echo "npm $*" >> "$CALLS"
case "$1" in
  ci) mkdir -p node_modules ;;
  run) [[ "${FAIL_BUILD:-0}" != 1 ]] ;;
esac
STUB
cat > "$scratch/bin/launchctl" <<'STUB'
#!/bin/bash
echo "launchctl $*" >> "$CALLS"
[[ "$1" != print ]]
STUB
cat > "$scratch/bin/curl" <<'STUB'
#!/bin/bash
echo "curl $*" >> "$CALLS"
if [[ "${HTTP_STATUS:-200}" == 500 ]]; then
  for arg in "$@"; do
    case "$arg" in
      -f|-fsS|--fail|--fail-with-body) exit 22 ;;
    esac
  done
fi
STUB
chmod +x "$scratch/bin/"*

git init -q --bare "$scratch/origin.git"
git init -q -b main "$scratch/source"
source_repo() { git -C "$scratch/source" "$@"; }
source_repo remote add origin "$scratch/origin.git"
cp -R "$root/deploy" "$scratch/source/deploy"
cp "$root/.gitignore" "$scratch/source/.gitignore"
echo '{}' > "$scratch/source/package-lock.json"
echo initial > "$scratch/source/example.txt"
source_repo add .gitignore deploy package-lock.json example.txt
source_repo commit -qm initial
source_repo push -q origin main
git clone -q -b main "$scratch/origin.git" "$APP_DIR"
mkdir -p "$APP_DIR"/{config,fixtures,node_modules}
echo 'TOKEN=mini' > "$APP_DIR/.env.local"
echo '{"name":"mini"}' > "$APP_DIR/config/command-center.json"
echo '[{"title":"mini"}]' > "$APP_DIR/fixtures/events.json"

fail() { echo "FAIL: $*" >&2; exit 1; }
update() {
  : > "$CALLS"
  "$root/deploy/auto-update.sh" > "$scratch/output" 2>&1
}
push_file() {
  echo "$2" > "$scratch/source/$1"
  source_repo add "$1"
  source_repo commit -qm "update $1"
  source_repo push -q origin main
}
called() { grep -Fq -- "$1" "$CALLS" || fail "expected call: $1"; }
not_called() { if grep -Fq -- "$1" "$CALLS"; then fail "unexpected call: $1"; fi; }
unchanged_local_files() {
  [[ "$(cat "$APP_DIR/.env.local")" == 'TOKEN=mini' ]] &&
    [[ "$(cat "$APP_DIR/config/command-center.json")" == '{"name":"mini"}' ]] &&
    [[ "$(cat "$APP_DIR/fixtures/events.json")" == '[{"title":"mini"}]' ]] ||
    fail "mini-local files changed"
}

update || { cat "$scratch/output"; fail "up-to-date run failed"; }
[[ ! -s "$CALLS" && ! -s "$scratch/output" ]] || fail "up-to-date run was not quiet"
echo "PASS: already up to date is a quiet no-op"

push_file example.txt updated
update || { cat "$scratch/output"; fail "code update failed"; }
[[ "$(cat "$APP_DIR/example.txt")" == updated ]] || fail "code was not updated"
not_called "npm ci"
called "npm run build"
called "launchctl bootout gui/$(id -u)/local.command-center"
called "launchctl bootstrap gui/$(id -u) $HOME/Library/LaunchAgents/local.command-center.plist"
called "$HEALTH_URL"
grep -Fq "$HOME/command-center" "$HOME/Library/LaunchAgents/local.command-center.plist" ||
  fail "service plist was not rendered"
unchanged_local_files
echo "PASS: code update builds, restarts, and preserves mini-local files"

push_file package-lock.json '{"deps":"updated"}'
update || { cat "$scratch/output"; fail "dependency update failed"; }
called "npm ci --no-audit --no-fund --loglevel=error"
called "npm run build"
echo "PASS: dependency update reinstalls dependencies"

push_file example.txt failing
if FAIL_BUILD=1 update; then fail "failed build returned success"; fi
grep -Fq "build failed; not restarting" "$scratch/output" || fail "missing build failure message"
not_called "launchctl"
update || { cat "$scratch/output"; fail "retry failed"; }
called "npm run build"
called "launchctl bootstrap"
echo "PASS: build failure does not restart and is retried"

push_file example.txt calendar-unavailable
HTTP_STATUS=500 update || { cat "$scratch/output"; fail "HTTP 500 prevented deployment"; }
called "launchctl bootstrap"
called "$HEALTH_URL"
[[ ! -e "$APP_DIR/.git/command-center-update-pending" ]] || fail "HTTP 500 left the deployment pending"
HTTP_STATUS=500 update || { cat "$scratch/output"; fail "poll after HTTP 500 failed"; }
[[ ! -s "$CALLS" && ! -s "$scratch/output" ]] || fail "poll after HTTP 500 retriggered deployment"
echo "PASS: HTTP 500 confirms startup without causing a restart loop"

push_file example.txt locked
mkdir -p "$LOCK_DIR/owner-$$"
echo "$$" > "$LOCK_DIR/pid"
update || { cat "$scratch/output"; fail "live lock failed"; }
[[ ! -s "$CALLS" && ! -s "$scratch/output" ]] || fail "live lock was not a quiet no-op"
rmdir "$LOCK_DIR/owner-$$"
dead_pid=2147483647
mkdir "$LOCK_DIR/owner-$dead_pid"
echo "$dead_pid" > "$LOCK_DIR/pid"
update || { cat "$scratch/output"; fail "stale lock recovery failed"; }
called "npm run build"
[[ ! -e "$LOCK_DIR" ]] || fail "stale lock was not cleaned up"
echo "PASS: honors live locks and recovers stale locks"

echo local-edit >> "$APP_DIR/example.txt"
push_file example.txt dirty
if update; then fail "dirty checkout returned success"; fi
grep -Fq "local tracked changes" "$scratch/output" || fail "missing dirty checkout message"
grep -Fxq local-edit "$APP_DIR/example.txt" || fail "tracked edit was lost"
[[ ! -s "$CALLS" ]] || fail "dirty checkout triggered a deploy"
echo "PASS: refuses deployment over tracked edits"

rm -rf "$APP_DIR/.git"
REPO_URL="$scratch/origin.git" "$root/deploy/install-auto-update.sh" > "$scratch/output" 2>&1 ||
  { cat "$scratch/output"; fail "installer could not migrate rsynced files"; }
[[ "$(cat "$APP_DIR/example.txt")" == dirty ]] || fail "installer did not check out main"
unchanged_local_files
called "launchctl bootstrap gui/$(id -u) $HOME/Library/LaunchAgents/local.command-center-updater.plist"
update || { cat "$scratch/output"; fail "first deployment after migration failed"; }
called "npm run build"
called "launchctl bootstrap"
: > "$CALLS"
"$root/deploy/install-auto-update.sh" --uninstall
called "launchctl bootout gui/$(id -u)/local.command-center-updater"
[[ ! -e "$HOME/Library/LaunchAgents/local.command-center-updater.plist" ]] ||
  fail "updater plist was not removed"
echo "PASS: installer migrates an rsynced tree and uninstalls the updater"

cat > "$scratch/bin/gh" <<'STUB'
#!/bin/bash
[[ "${GH_AUTH:-1}" == 1 ]]
STUB
chmod +x "$scratch/bin/gh"
git -C "$APP_DIR" config user.name "Test User"
git -C "$APP_DIR" config user.email "test@example.com"
SKIP_LAUNCHCTL=1 "$root/deploy/check-agent-git.sh" > "$scratch/output" 2>&1 ||
  { cat "$scratch/output"; fail "check-agent-git.sh failed on a valid setup"; }
if SKIP_LAUNCHCTL=1 GH_AUTH=0 "$root/deploy/check-agent-git.sh" > "$scratch/output" 2>&1; then
  fail "check-agent-git.sh passed with unauthenticated gh"
fi
rsync_app="$scratch/rsync-app"
mkdir -p "$rsync_app/config"
printf '{"board":{"agents":{"repoDir":"%s"}}}\n' "$APP_DIR" > "$rsync_app/config/command-center.json"
APP_DIR="$rsync_app" SKIP_LAUNCHCTL=1 "$root/deploy/check-agent-git.sh" > "$scratch/output" 2>&1 ||
  { cat "$scratch/output"; fail "check-agent-git.sh failed to use board.agents.repoDir"; }
separate_clone="$scratch/separate-clone"
git clone -q "$scratch/origin.git" "$separate_clone"
git -C "$separate_clone" config user.name "Test User"
git -C "$separate_clone" config user.email "test@example.com"
mkdir -p "$APP_DIR/config"
printf '{"board":{"agents":{"repoDir":"%s"}}}\n' "$separate_clone" > "$APP_DIR/config/command-center.json"
echo dirty >> "$APP_DIR/example.txt"
if SKIP_LAUNCHCTL=1 "$root/deploy/check-agent-git.sh" > "$scratch/output" 2>&1; then
  fail "check-agent-git.sh passed when live git checkout had tracked edits behind separate repoDir"
fi
git -C "$APP_DIR" checkout -- example.txt
rm -rf "$APP_DIR/config"
echo "PASS: check-agent-git.sh validates git/gh readiness"
