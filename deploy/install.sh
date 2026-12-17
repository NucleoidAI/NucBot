#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE="${NUCBOT_SERVICE:-nucbot}"
AGENT_USER="${NUCBOT_AGENT_USER:-nucbot-agent}"
AGENT_HOME="${NUCBOT_AGENT_HOME:-/var/lib/nucbot-agent}"
DATA_DIR="${NUCBOT_DATA_DIR:-/var/lib/nucbot}"
UNIT="/etc/systemd/system/$SERVICE.service"

fail() {
  echo "error: $*" >&2
  exit 1
}

as_agent() {
  runuser -u "$AGENT_USER" -- "$@"
}

[ "$(id -u)" -eq 0 ] || fail "run as root: sudo $0"
command -v systemctl >/dev/null || fail "systemd is required"

BUN="${BUN:-$(command -v bun || true)}"
if [ -z "$BUN" ] && [ -n "${SUDO_USER:-}" ]; then
  candidate="$(getent passwd "$SUDO_USER" | cut -d: -f6)/.bun/bin/bun"
  [ -x "$candidate" ] && BUN="$candidate"
fi
[ -n "$BUN" ] && [ -x "$BUN" ] || fail "Bun not found; install it (curl -fsSL https://bun.sh/install | sudo BUN_INSTALL=/usr/local bash) or pass BUN=/path/to/bun"

[ -f "$ROOT/.env" ] || fail "$ROOT/.env is missing; copy .env.example to .env and fill it in"

if command -v apt-get >/dev/null; then
  missing=()
  command -v git >/dev/null || missing+=(git)
  command -v rg >/dev/null || missing+=(ripgrep)
  [ -f /etc/ssl/certs/ca-certificates.crt ] || missing+=(ca-certificates)
  if [ "${#missing[@]}" -gt 0 ]; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}"
  fi
fi
command -v git >/dev/null || fail "git is not installed"
command -v rg >/dev/null || fail "ripgrep (rg) is not installed"

if ! id -u "$AGENT_USER" >/dev/null 2>&1; then
  useradd --system --user-group --create-home --home-dir "$AGENT_HOME" --shell /usr/sbin/nologin "$AGENT_USER"
fi
AGENT_UID="$(id -u "$AGENT_USER")"
AGENT_GID="$(id -g "$AGENT_USER")"

install -d -m 700 -o "$AGENT_USER" -g "$AGENT_USER" "$AGENT_HOME"
install -d -m 755 -o root -g root "$DATA_DIR"
git config --file "$AGENT_HOME/.gitconfig" --replace-all safe.directory '*'
chown "$AGENT_USER:$AGENT_USER" "$AGENT_HOME/.gitconfig"

chmod 600 "$ROOT/.env"

owner="$(stat -c %U "$ROOT")"
if [ "$owner" = root ]; then
  (cd "$ROOT" && "$BUN" install --frozen-lockfile --production)
else
  owner_home="$(getent passwd "$owner" | cut -d: -f6)"
  (cd "$ROOT" && runuser -u "$owner" -- env HOME="$owner_home" "$BUN" install --frozen-lockfile --production)
fi

engine_bin="$(cd "$ROOT" && "$BUN" -e 'import { resolveEngineBinary } from "./src/engine.ts"; console.log(resolveEngineBinary())')"

as_agent test -r "$ROOT/engine/config.json" -a -r "$ROOT/engine/agent" -a -x "$ROOT/engine/agent" \
  || fail "user $AGENT_USER cannot read $ROOT/engine; move the repository somewhere others can enter, e.g. /opt/nucbot"
as_agent test -x "$engine_bin" || fail "user $AGENT_USER cannot run $engine_bin; move the repository somewhere others can enter, e.g. /opt/nucbot"
if as_agent test -r "$ROOT/.env"; then
  fail "user $AGENT_USER can read $ROOT/.env"
fi

if ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?NUCBOT_ADMIN_TOKEN[[:space:]]*=' "$ROOT/.env"; then
  [ -z "$(tail -c1 "$ROOT/.env")" ] || echo >>"$ROOT/.env"
  echo "NUCBOT_ADMIN_TOKEN=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')" >>"$ROOT/.env"
  echo "Admin UI: generated NUCBOT_ADMIN_TOKEN in $ROOT/.env"
fi
ADMIN_PORT="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?NUCBOT_ADMIN_PORT[[:space:]]*=[[:space:]]*"?([0-9]+)"?.*/\2/p' "$ROOT/.env" | tail -n1)"
ADMIN_PORT="${ADMIN_PORT:-8787}"

GH_ENV=""
if grep -Eq '^[[:space:]]*(export[[:space:]]+)?(GH_TOKEN|GITHUB_TOKEN)[[:space:]]*=[[:space:]]*[^[:space:]]' "$ROOT/.env"; then
  echo "GitHub: using the token in .env"
else
  command -v gh >/dev/null || fail "gh is not installed; install it and log in as the NucBot account, or set GH_TOKEN in .env"
  gh_dir="${NUCBOT_GH_CONFIG_DIR:-}"
  if [ -z "$gh_dir" ] && ! gh auth token --hostname github.com >/dev/null 2>&1; then
    [ -n "${SUDO_USER:-}" ] && gh_dir="$(getent passwd "$SUDO_USER" | cut -d: -f6)/.config/gh"
    [ -n "$gh_dir" ] || fail "gh is not logged in for root (a token kept in a keyring cannot be read by the service; log in with gh auth login --insecure-storage, or set GH_TOKEN in .env)"
  fi
  if [ -n "$gh_dir" ]; then
    GH_CONFIG_DIR="$gh_dir" gh auth token --hostname github.com >/dev/null 2>&1 \
      || fail "gh is not logged in for root or in $gh_dir (a token kept in a keyring cannot be read by the service; log in with gh auth login --insecure-storage, or set GH_TOKEN in .env)"
    GH_ENV="Environment=GH_CONFIG_DIR=$gh_dir"
  fi
  if [ -n "$gh_dir" ] && as_agent test -r "$gh_dir/hosts.yml"; then
    fail "user $AGENT_USER can read $gh_dir/hosts.yml; run chmod 700 $gh_dir"
  fi
  echo "GitHub: using gh as $(${gh_dir:+env GH_CONFIG_DIR="$gh_dir"} gh api user --jq .login)"
fi
if command -v gh >/dev/null && as_agent gh --version >/dev/null 2>&1; then
  echo "Coder: pushes and opens pull requests with gh, in work copies under $DATA_DIR/work"
else
  echo "warning: user $AGENT_USER cannot run gh; the coder will not be able to push or open pull requests" >&2
fi

cat >"$UNIT" <<EOF
[Unit]
Description=NucBot Slack service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=$ROOT
ExecStart=$BUN src/server/main.ts
Environment=NODE_ENV=production
Environment=NUCBOT_DATA_DIR=$DATA_DIR
Environment=NUCBOT_AGENT_UID=$AGENT_UID
Environment=NUCBOT_AGENT_GID=$AGENT_GID
Environment=NUCBOT_AGENT_HOME=$AGENT_HOME
$GH_ENV
UMask=0022
Restart=always
RestartSec=5
OOMPolicy=continue
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
EOF

UPDATE_UNIT="/etc/systemd/system/$SERVICE-update"
if grep -Eq '^[[:space:]]*(export[[:space:]]+)?NUCBOT_AUTO_UPDATE[[:space:]]*=[[:space:]]*"?(1|true|yes|on)"?[[:space:]]*$' "$ROOT/.env"; then
  UPDATE_BRANCH="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?NUCBOT_UPDATE_BRANCH[[:space:]]*=[[:space:]]*"?([^"[:space:]]+)"?.*/\2/p' "$ROOT/.env" | tail -n1)"
  cat >"$UPDATE_UNIT.service" <<EOF
[Unit]
Description=Deploy NucBot when its branch moves
After=network-online.target

[Service]
Type=oneshot
ExecStart=$ROOT/deploy/auto-update.sh
Environment=BUN=$BUN
Environment=NUCBOT_SERVICE=$SERVICE
Environment=NUCBOT_DATA_DIR=$DATA_DIR
Environment=NUCBOT_UPDATE_BRANCH=${UPDATE_BRANCH:-main}
EOF
  cat >"$UPDATE_UNIT.timer" <<EOF
[Unit]
Description=Check for a new NucBot every two minutes

[Timer]
OnBootSec=5min
OnUnitInactiveSec=2min

[Install]
WantedBy=timers.target
EOF
  AUTO_UPDATE=1
else
  AUTO_UPDATE=0
fi

systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null
systemctl restart "$SERVICE"
if [ "$AUTO_UPDATE" = 1 ]; then
  systemctl enable --now "$SERVICE-update.timer" >/dev/null
  echo "Auto update: deploys origin/${UPDATE_BRANCH:-main} within a few minutes of a merge (journalctl -u $SERVICE-update)"
elif [ -f "$UPDATE_UNIT.timer" ]; then
  systemctl disable --now "$SERVICE-update.timer" >/dev/null 2>&1 || true
  rm -f "$UPDATE_UNIT.timer" "$UPDATE_UNIT.service"
  systemctl daemon-reload
fi

echo "NucBot is running as the $SERVICE service; the agent runs as $AGENT_USER."
echo "Logs: journalctl -u $SERVICE -f"
echo "Admin UI: ssh -L $ADMIN_PORT:127.0.0.1:$ADMIN_PORT <this server>, then open http://localhost:$ADMIN_PORT (token: NUCBOT_ADMIN_TOKEN in $ROOT/.env)"
