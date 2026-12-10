#!/usr/bin/env bash
# Ship Command Center to the Mac mini and (re)start it.
#
#   deploy/deploy-mini.sh            # sync code, install deps, build, restart the service
#   deploy/deploy-mini.sh --no-build # sync config only (rules/targets) and restart
#
# Needs: the `mini` SSH alias (already in ~/.ssh/config). Never copies fixtures/ or .env*.local:
# the mini keeps its own .env.local (GOOGLE_TOKEN_PATH=...).
set -euo pipefail
HOST="${MINI_HOST:-mini}"
DIR="command-center"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
BUILD=1; [[ "${1:-}" == "--no-build" ]] && BUILD=0

echo "→ syncing to $HOST:~/$DIR"
rsync -az --delete \
  --exclude node_modules --exclude .next --exclude fixtures --exclude '.env*.local' --exclude .git \
  "$HERE/" "$HOST:$DIR/"

ssh "$HOST" BUILD="$BUILD" DIR="$DIR" 'bash -s' <<'REMOTE'
set -euo pipefail
export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
cd "$HOME/$DIR"
if [[ "$BUILD" == 1 ]]; then
  echo "→ npm ci"; npm ci --no-audit --no-fund --loglevel=error
  echo "→ next build"; npm run build >/tmp/command-center-build.log 2>&1 || { tail -40 /tmp/command-center-build.log; exit 1; }
fi
PLIST="$HOME/Library/LaunchAgents/local.command-center.plist"
sed "s|__HOME__|$HOME|g" deploy/local.command-center.plist > "$PLIST"
SVC="gui/$(id -u)/local.command-center"
# bootout returns before the old service is fully gone; bootstrapping too early fails with
# "Bootstrap failed: 5: Input/output error". Wait for it to unload, and retry bootstrap a few times.
launchctl bootout "$SVC" 2>/dev/null || true
for _ in $(seq 1 20); do launchctl print "$SVC" >/dev/null 2>&1 || break; sleep 0.5; done
for try in 1 2 3 4 5; do
  launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && break
  [[ "$try" == 5 ]] && { echo "✗ launchctl bootstrap kept failing"; launchctl bootstrap "gui/$(id -u)" "$PLIST"; exit 1; }
  sleep 2
done
# Wait up to 30 s for the server to answer instead of a fixed sleep.
for _ in $(seq 1 30); do curl -fsS -o /dev/null "http://127.0.0.1:4321/api/dashboard" 2>/dev/null && break; sleep 1; done
if curl -fsS -o /dev/null "http://127.0.0.1:4321/api/dashboard"; then
  echo "✓ running on http://127.0.0.1:4321 (source: $(curl -fsS http://127.0.0.1:4321/api/dashboard | grep -o '"source":"[a-z]*"'))"
else
  echo "✗ not answering yet. See ~/Library/Logs/command-center.err.log"; exit 1
fi
REMOTE
echo "Done. Expose it on your tailnet (once): see SETUP.md § Tailscale."
