#!/usr/bin/env bash
# Verify the Mac mini's Git, GitHub CLI, and auto-update setup for local coding agent cards.
set -euo pipefail

export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
export GIT_TERMINAL_PROMPT=0

APP_DIR="${APP_DIR:-$HOME/command-center}"
cfg="$APP_DIR/config/command-center.json"
if [[ -z "${REPO_DIR:-}" && -f "$cfg" ]] && command -v node >/dev/null 2>&1; then
  configured_repo="$(node -e '
    const fs = require("fs"), os = require("os"), path = require("path");
    try {
      const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const r = c?.board?.agents?.repoDir;
      if (typeof r === "string" && r.trim()) {
        const s = r.trim();
        process.stdout.write(s.startsWith("~/") ? path.join(os.homedir(), s.slice(2)) : path.resolve(process.argv[2], s));
      }
    } catch {}
  ' "$cfg" "$APP_DIR" || true)"
  REPO_DIR="${configured_repo:-$APP_DIR}"
else
  REPO_DIR="${REPO_DIR:-$APP_DIR}"
fi
BRANCH="${BRANCH:-main}"

failures=0
warnings=0
pass() { printf 'OK   %s\n' "$*"; }
warn() { printf 'WARN %s\n' "$*"; warnings=$((warnings + 1)); }
fail() { printf 'FAIL %s\n' "$*"; failures=$((failures + 1)); }

if [[ -d "$REPO_DIR" ]] && git -C "$REPO_DIR" rev-parse --show-toplevel >/dev/null 2>&1; then
  pass "Git checkout at $REPO_DIR"
  if [[ "$REPO_DIR" == "$APP_DIR" ]]; then
    current_branch="$(git -C "$REPO_DIR" symbolic-ref --quiet --short HEAD || true)"
    if [[ "$current_branch" == "$BRANCH" ]]; then
      pass "Live checkout is on $BRANCH"
    else
      fail "Live checkout is on '${current_branch:-detached}' (expected $BRANCH so auto-update can deploy)"
    fi
    if [[ -z "$(git -C "$REPO_DIR" status --porcelain --untracked-files=no)" ]]; then
      pass "Live checkout has no tracked local edits"
    else
      fail "Live checkout has tracked local edits (this blocks auto-update.sh)"
    fi
  fi
  if [[ -n "$(git -C "$REPO_DIR" config user.name || true)" && -n "$(git -C "$REPO_DIR" config user.email || true)" ]]; then
    pass "Git author identity is configured"
  else
    fail "Git user.name or user.email is unset (run: git config --global user.name \"...\" && git config --global user.email \"...\")"
  fi
  if git -C "$REPO_DIR" ls-remote --exit-code origin "refs/heads/$BRANCH" >/dev/null 2>&1; then
    pass "Non-interactive git access to origin/$BRANCH works"
  else
    fail "Cannot reach origin/$BRANCH non-interactively (run: gh auth login && gh auth setup-git)"
  fi
else
  fail "No Git checkout at $REPO_DIR (run deploy/install-auto-update.sh or set board.agents.repoDir)"
fi

if command -v gh >/dev/null 2>&1; then
  if gh auth status >/dev/null 2>&1; then
    pass "gh CLI is authenticated ($(command -v gh))"
  else
    fail "gh CLI is not authenticated (run: gh auth login && gh auth setup-git)"
  fi
else
  fail "gh CLI not found on PATH ($PATH) — install with: brew install gh"
fi

if [[ "${SKIP_LAUNCHCTL:-0}" != 1 ]] && [[ "$(uname -s)" == "Darwin" ]]; then
  if launchctl print "gui/$(id -u)/local.command-center-updater" >/dev/null 2>&1; then
    pass "local.command-center-updater LaunchAgent is loaded (merges to $BRANCH auto-deploy)"
  else
    warn "local.command-center-updater LaunchAgent is not loaded (run: $APP_DIR/deploy/install-auto-update.sh)"
  fi
fi

if [[ -f "$cfg" ]]; then
  if grep -Eq '"repoProjectIds"[[:space:]]*:[[:space:]]*\[[[:space:]]*"' "$cfg"; then
    pass "board.agents.repoProjectIds is set in config/command-center.json"
  else
    warn "board.agents.repoProjectIds is empty in config/command-center.json (cards still work with 'Workspace: command-center')"
  fi
else
  warn "config/command-center.json not found at $cfg"
fi

env_file="$APP_DIR/.env.local"
if [[ -f "$env_file" ]] && grep -Eq '^GITHUB_TOKEN=.+' "$env_file" && grep -Eq '^GITHUB_PR_SEARCH_OWNER=.+' "$env_file"; then
  pass "GITHUB_TOKEN and GITHUB_PR_SEARCH_OWNER are set in .env.local (PR auto-linking enabled)"
else
  warn "Set GITHUB_TOKEN and GITHUB_PR_SEARCH_OWNER in $env_file to auto-link agent PRs and move cards to Done on merge"
fi

if (( failures > 0 )); then
  printf '\n%d failure(s), %d warning(s).\n' "$failures" "$warnings" >&2
  exit 1
fi
printf '\nReady (%d warning(s)).\n' "$warnings"
