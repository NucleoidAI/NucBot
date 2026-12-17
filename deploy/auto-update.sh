#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE="${NUCBOT_SERVICE:-nucbot}"
DATA_DIR="${NUCBOT_DATA_DIR:-/var/lib/nucbot}"
BRANCH="${NUCBOT_UPDATE_BRANCH:-main}"
BUN="${BUN:-$(command -v bun || echo /usr/local/bin/bun)}"
FAILED="$DATA_DIR/auto-update.failed"

[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
cd "$ROOT"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "$ROOT has local changes; not updating"
  exit 1
fi

git fetch --quiet origin "$BRANCH"
current="$(git rev-parse HEAD)"
target="$(git rev-parse "origin/$BRANCH")"
[ "$current" = "$target" ] && exit 0

if ! git merge-base --is-ancestor "$current" "$target"; then
  echo "origin/$BRANCH does not follow from ${current:0:7}; not updating"
  exit 1
fi
if [ -f "$FAILED" ] && [ "$(cat "$FAILED")" = "$target" ]; then
  exit 0
fi

env_value() {
  sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=[[:space:]]*\"?([^\"]*)\"?[[:space:]]*$/\2/p" "$ROOT/.env" | tail -n1
}
token="$(env_value NUCBOT_ADMIN_TOKEN)"
port="$(env_value NUCBOT_ADMIN_PORT)"
if running="$(curl -sf --max-time 10 -H "Authorization: Bearer $token" "http://127.0.0.1:${port:-8787}/api/running")"; then
  if [ "$(tr -d '[:space:]' <<<"$running")" != "[]" ]; then
    echo "${target:0:7} is waiting: NucBot is busy"
    exit 0
  fi
fi

echo "Testing ${target:0:7}"
work="$(mktemp -d)"
cleanup() {
  git -C "$ROOT" worktree remove --force "$work" >/dev/null 2>&1 || rm -rf "$work"
}
trap cleanup EXIT
git worktree add --quiet --detach "$work" "$target"
if ! (cd "$work" && "$BUN" install --frozen-lockfile >/dev/null && "$BUN" test); then
  echo "$target" >"$FAILED"
  echo "Tests fail on ${target:0:7}; staying on ${current:0:7}"
  exit 1
fi
cleanup
trap - EXIT

gh_dir="$(systemctl show "$SERVICE" -p Environment --value | tr ' ' '\n' | sed -n 's/^GH_CONFIG_DIR=//p')"
[ -n "$gh_dir" ] && export NUCBOT_GH_CONFIG_DIR="$gh_dir"

deploy() {
  local since
  since="$(date +%s)"
  "$ROOT/deploy/install.sh" || return 1
  for _ in $(seq 1 24); do
    sleep 5
    if journalctl -u "$SERVICE" --since "@$since" --no-pager -o cat | grep -q "NucBot connected to Slack"; then
      return 0
    fi
  done
  return 1
}

echo "Deploying ${current:0:7} → ${target:0:7}"
git merge --quiet --ff-only "$target"
if deploy; then
  rm -f "$FAILED"
  echo "Deployed ${target:0:7}"
  exit 0
fi

echo "$target" >"$FAILED"
echo "${target:0:7} did not come up; going back to ${current:0:7}"
git reset --quiet --hard "$current"
deploy || echo "${current:0:7} did not come up either"
exit 1
