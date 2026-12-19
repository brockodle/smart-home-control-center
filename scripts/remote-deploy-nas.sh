#!/usr/bin/env bash
# Deploy touchscreen-home to the NAS (homelab) the same way deploy:remote targets the Pi.
# Uses .env.nas for secrets/PORT (never overwrites NAS .env with the Pi-oriented .env).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "==> Playwright pre-deploy checks"
bash "$ROOT/scripts/predeploy-e2e.sh"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

NAS_SSH_USER="${NAS_SSH_USER:-${HOMELAB_SSH_USER:-operator}}"
# Prefer NAS_SSH_HOST. Fall back to HOMELAB_SSH_HOST only when it is a real SSH
# target — not "local" (that value belongs in .env.nas for on-box docker health).
# Default to the LAN IP: the hostname "homelab" is often unset on laptops.
_homelab_ssh_fallback="${HOMELAB_SSH_HOST:-nas.example}"
case "${_homelab_ssh_fallback,,}" in
  local|localhost|127.0.0.1|homelab) _homelab_ssh_fallback=nas.example ;;
esac
NAS_SSH_HOST="${NAS_SSH_HOST:-${_homelab_ssh_fallback}}"
HOST="${NAS_SSH:-${NAS_SSH_USER}@${NAS_SSH_HOST}}"
REMOTE_DIR="${NAS_DIR:-touchscreen-home}"
IDENTITY="${NAS_SSH_IDENTITY:-${HOMELAB_SSH_IDENTITY:-${KIOSK_SSH_IDENTITY:-$HOME/.ssh/id_ed25519}}}"

nas_ssh() {
  local extra=()
  if [[ -f "$IDENTITY" ]]; then
    extra+=(-i "$IDENTITY" -o IdentitiesOnly=yes)
  fi
  ssh -o ConnectTimeout=15 -o BatchMode=yes "${extra[@]}" "$@"
}

REMOTE_BRANCH="${NAS_DEPLOY_BRANCH:-${KIOSK_DEPLOY_BRANCH:-}}"
if [[ -z "$REMOTE_BRANCH" ]]; then
  REMOTE_BRANCH="$(git -C "$ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo master)"
fi
ORIGIN_URL="$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)"
LOCAL_SHA="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
FORCE_RSYNC="${KIOSK_DEPLOY_RSYNC:-0}"

echo "==> NAS deploy → $HOST:~/$REMOTE_DIR (branch $REMOTE_BRANCH, local $LOCAL_SHA)"

if [[ -z "$ORIGIN_URL" ]]; then
  echo "error: no git remote origin" >&2
  exit 1
fi

# Local .env.nas is only required to seed a brand-new NAS (no remote .env yet).
if [[ ! -f "$ROOT/.env.nas" ]]; then
  if ! nas_ssh "$HOST" "test -f \"\$HOME/${REMOTE_DIR}/.env\"" 2>/dev/null; then
    echo "error: missing .env.nas and no remote .env — copy .env.nas.example and set PORT=3080, DATA_SYNC_*, tokens" >&2
    exit 1
  fi
fi

nas_ssh "$HOST" "mkdir -p \"\$HOME/$REMOTE_DIR\""

echo "==> git reset on NAS → origin/$REMOTE_BRANCH"
nas_ssh "$HOST" bash -s <<EOF
set -euo pipefail
cd "\$HOME"
DIR="$REMOTE_DIR"
ORIGIN_URL=$(printf '%q' "$ORIGIN_URL")
BRANCH=$(printf '%q' "$REMOTE_BRANCH")

if [[ ! -d "\$DIR/.git" ]]; then
  if [[ -d "\$DIR" ]] && [[ -n "\$(ls -A "\$DIR" 2>/dev/null || true)" ]]; then
    mv "\$DIR" "\${DIR}.pre-git.\$(date +%Y%m%d%H%M%S)"
  fi
  git clone --branch "\$BRANCH" "\$ORIGIN_URL" "\$DIR" || git clone "\$ORIGIN_URL" "\$DIR"
fi

cd "\$DIR"
git remote set-url origin "\$ORIGIN_URL" 2>/dev/null || git remote add origin "\$ORIGIN_URL"
git fetch --prune origin
git reset --hard HEAD
git clean -fd -e .env -e node_modules -e dist -e dist-server -e data -e '*.log'
git checkout -f -B "\$BRANCH" "origin/\$BRANCH"
git reset --hard "origin/\$BRANCH"
git clean -fd -e .env -e node_modules -e dist -e dist-server -e data -e '*.log'
echo "==> NAS HEAD: \$(git rev-parse --short HEAD)"
EOF

RSYNC_RSH="ssh -o BatchMode=yes -o ConnectTimeout=15"
if [[ -f "$IDENTITY" ]]; then
  RSYNC_RSH+=" -i $IDENTITY -o IdentitiesOnly=yes"
fi

if [[ "$FORCE_RSYNC" == "1" ]]; then
  echo "==> KIOSK_DEPLOY_RSYNC=1 — mirroring local tree to NAS"
  rsync -az --delete \
    --exclude node_modules \
    --exclude dist \
    --exclude dist-server \
    --exclude .git \
    --exclude data \
    --exclude '*.log' \
    --exclude .env \
    --exclude .env.nas \
    -e "$RSYNC_RSH" \
    "$ROOT/" "$HOST:$REMOTE_DIR/"
fi

# NAS production .env is source of truth — pull into local .env.nas; seed only if missing.
if nas_ssh "$HOST" "test -f \"\$HOME/$REMOTE_DIR/.env\""; then
  echo "==> sync .env.nas ← $HOST:~/$REMOTE_DIR/.env (NAS is source of truth)"
  rsync -az -e "$RSYNC_RSH" "$HOST:$REMOTE_DIR/.env" "$ROOT/.env.nas"
  chmod 600 "$ROOT/.env.nas" 2>/dev/null || true
elif [[ -f "$ROOT/.env.nas" ]]; then
  echo "==> seeding .env.nas → $HOST:~/$REMOTE_DIR/.env (first NAS deploy)"
  rsync -az -e "$RSYNC_RSH" "$ROOT/.env.nas" "$HOST:$REMOTE_DIR/.env"
  nas_ssh "$HOST" "chmod 600 \"\$HOME/$REMOTE_DIR/.env\""
else
  echo "error: missing remote .env and local .env.nas — copy .env.nas.example and set PORT=3080, DATA_SYNC_*, tokens" >&2
  exit 1
fi

echo "==> build + restart on NAS"
nas_ssh "$HOST" bash -s <<EOF
set -euo pipefail
export XDG_RUNTIME_DIR=\${XDG_RUNTIME_DIR:-/run/user/\$(id -u)}
export DBUS_SESSION_BUS_ADDRESS=\${DBUS_SESSION_BUS_ADDRESS:-unix:path=\$XDG_RUNTIME_DIR/bus}
cd "\$HOME/$REMOTE_DIR"
if [[ ! -d node_modules ]] || [[ package-lock.json -nt node_modules ]]; then
  npm install
fi
bash scripts/deploy-nas-local.sh
EOF

echo "==> NAS remote deploy finished."
echo "Reload Caddy gateway if Caddyfile.gateway changed (homecinema_gateway)."
echo "Pi should set DATA_SYNC_PEERS to this NAS app URL (e.g. http://nas.example:3080)."
