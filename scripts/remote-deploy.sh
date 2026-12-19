#!/usr/bin/env bash
# Sync code to the kiosk Pi over SSH, then build + restart API/kiosk (no attached processes).
# After the Pi succeeds, also deploys the NAS public web instance (homecinema /picontrol)
# unless SKIP_NAS_DEPLOY=1.
# The Pi tree is always reset to a clean checkout of origin/<branch> — never edit on the Pi.
# Local uncommitted / unpushed work is NOT deployed unless you push first (or set KIOSK_DEPLOY_RSYNC=1).
set -euo pipefail

# shellcheck disable=SC1091
source "$(cd "$(dirname "$0")" && pwd)/lib-kiosk-ssh.sh"

# Override: KIOSK_SSH=USER@kiosk.example npm run deploy:remote
kiosk_ensure_key

REMOTE_BRANCH="${KIOSK_DEPLOY_BRANCH:-}"
if [[ -z "$REMOTE_BRANCH" ]]; then
  REMOTE_BRANCH="$(git -C "$ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo master)"
fi
if [[ "$REMOTE_BRANCH" == "HEAD" ]]; then
  echo "error: detached HEAD — set KIOSK_DEPLOY_BRANCH to the branch the Pi should track" >&2
  exit 1
fi

LOCAL_SHA="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
ORIGIN_URL="$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)"
FORCE_RSYNC="${KIOSK_DEPLOY_RSYNC:-0}"

echo "==> Playwright pre-deploy checks"
bash "$ROOT/scripts/predeploy-e2e.sh"

echo "==> Remote deploy → $HOST:$REMOTE_DIR (branch $REMOTE_BRANCH, local $LOCAL_SHA)"

kiosk_remote_env() {
  echo "export XDG_RUNTIME_DIR=\${XDG_RUNTIME_DIR:-/run/user/\$(id -u)}"
  echo "export DBUS_SESSION_BUS_ADDRESS=\${DBUS_SESSION_BUS_ADDRESS:-unix:path=\$XDG_RUNTIME_DIR/bus}"
}

# Pi only receives what's on origin — surface local drift early.
if [[ "$FORCE_RSYNC" != "1" ]]; then
  if [[ -n "$(git -C "$ROOT" status --porcelain 2>/dev/null || true)" ]]; then
    echo "==> warning: local working tree is dirty — Pi will reset to origin/$REMOTE_BRANCH only" >&2
    echo "    commit + push first, or use KIOSK_DEPLOY_RSYNC=1 to mirror this tree" >&2
  fi
  if git -C "$ROOT" rev-parse --verify "origin/$REMOTE_BRANCH" >/dev/null 2>&1; then
    git -C "$ROOT" fetch --quiet origin "$REMOTE_BRANCH" 2>/dev/null || true
    AHEAD="$(git -C "$ROOT" rev-list --count "origin/$REMOTE_BRANCH..HEAD" 2>/dev/null || echo 0)"
    if [[ "${AHEAD:-0}" != "0" ]]; then
      echo "==> warning: local is $AHEAD commit(s) ahead of origin/$REMOTE_BRANCH — push before deploy to include them" >&2
    fi
  fi
fi

echo "==> stop kiosk before sync/build"
kiosk_ssh -o BatchMode=yes "$HOST" \
  "$(kiosk_remote_env); systemctl --user stop touchscreen-home-kiosk.service 2>/dev/null || true; mkdir -p \"\$HOME/$REMOTE_DIR\""

SYNCED=0
RSYNC_RSH="ssh -o BatchMode=yes -o ConnectTimeout=10"
if [[ -f "$KIOSK_IDENTITY" ]]; then
  RSYNC_RSH+=" -i $KIOSK_IDENTITY -o IdentitiesOnly=yes"
fi

if [[ "$FORCE_RSYNC" == "1" ]]; then
  echo "==> KIOSK_DEPLOY_RSYNC=1 — mirroring local tree (escape hatch)"
else
  echo "==> git reset on Pi → origin/$REMOTE_BRANCH (clean checkout every deploy)"
  if [[ -z "$ORIGIN_URL" ]]; then
    echo "error: no git remote 'origin' on this machine; set origin or use KIOSK_DEPLOY_RSYNC=1" >&2
    exit 1
  fi

  if kiosk_ssh -o BatchMode=yes "$HOST" bash -s <<EOF
set -euo pipefail
$(kiosk_remote_env)
cd "\$HOME"
DIR="$REMOTE_DIR"
ORIGIN_URL=$(printf '%q' "$ORIGIN_URL")
BRANCH=$(printf '%q' "$REMOTE_BRANCH")

if [[ ! -d "\$DIR/.git" ]]; then
  if [[ -d "\$DIR" ]] && [[ -n "\$(ls -A "\$DIR" 2>/dev/null || true)" ]]; then
    echo "==> \$DIR exists but is not a git repo — moving aside"
    mv "\$DIR" "\${DIR}.pre-git.\$(date +%Y%m%d%H%M%S)"
  fi
  echo "==> cloning \$ORIGIN_URL → \$DIR"
  git clone --branch "\$BRANCH" "\$ORIGIN_URL" "\$DIR" || git clone "\$ORIGIN_URL" "\$DIR"
fi

cd "\$DIR"
BEFORE=\$(git rev-parse --short HEAD 2>/dev/null || echo none)
echo "==> remote HEAD before: \$BEFORE"

# Drop any local Pi edits / leftover untracked files that block checkout.
# Keep runtime secrets and install/build artifacts.
git remote set-url origin "\$ORIGIN_URL" 2>/dev/null || git remote add origin "\$ORIGIN_URL"
git fetch --prune origin

# Order matters: clean untracked → discard tracked dirt → force branch to origin tip.
git reset --hard HEAD
git clean -fd \
  -e .env \
  -e node_modules \
  -e dist \
  -e dist-server \
  -e data \
  -e '*.log'
git checkout -f -B "\$BRANCH" "origin/\$BRANCH"
git reset --hard "origin/\$BRANCH"
git clean -fd \
  -e .env \
  -e node_modules \
  -e dist \
  -e dist-server \
  -e data \
  -e '*.log'

AFTER=\$(git rev-parse --short HEAD 2>/dev/null || echo none)
DIRTY=\$(git status --porcelain | wc -l | tr -d ' ')
echo "==> remote HEAD after: \$AFTER (dirty files: \$DIRTY)"
if [[ "\$DIRTY" != "0" ]]; then
  echo "==> warning: working tree still dirty after reset/clean:" >&2
  git status --porcelain >&2 || true
  exit 1
fi
EOF
  then
    SYNCED=1
  else
    echo "==> git reset on Pi failed; falling back to rsync" >&2
  fi
fi

if [[ "$SYNCED" -ne 1 ]]; then
  rsync -az --delete \
    --exclude node_modules \
    --exclude dist \
    --exclude dist-server \
    --exclude .git \
    --exclude data \
    --exclude '*.log' \
    --exclude .env \
    -e "$RSYNC_RSH" \
    "$ROOT/" "$HOST:$REMOTE_DIR/"
  echo "==> rsync complete (local $LOCAL_SHA)"
fi

# Laptop .env is source of truth for the Pi — push on every deploy (backup remote first).
if [[ -f "$ROOT/.env" ]]; then
  if kiosk_ssh -o BatchMode=yes "$HOST" "test -f \"\$HOME/$REMOTE_DIR/.env\""; then
    echo "==> backup remote .env → $HOST:$REMOTE_DIR/.env.bak.<timestamp>"
    kiosk_ssh -o BatchMode=yes "$HOST" \
      "cp \"\$HOME/$REMOTE_DIR/.env\" \"\$HOME/$REMOTE_DIR/.env.bak.\$(date +%Y%m%d%H%M%S)\""
  fi
  echo "==> sync .env → $HOST:$REMOTE_DIR/.env (laptop is source of truth)"
  rsync -az -e "$RSYNC_RSH" "$ROOT/.env" "$HOST:$REMOTE_DIR/.env"
  kiosk_ssh -o BatchMode=yes "$HOST" "chmod 600 \"\$HOME/$REMOTE_DIR/.env\""
else
  echo "==> warning: no local .env — Pi secrets will not be updated" >&2
fi

echo "==> build + restart on Pi"
kiosk_ssh -o BatchMode=yes "$HOST" bash -s <<EOF
set -euo pipefail
$(kiosk_remote_env)
cd "\$HOME/$REMOTE_DIR"
if [[ ! -d node_modules ]] || [[ package-lock.json -nt node_modules ]]; then
  echo "==> npm install"
  npm install
fi
SKIP_E2E=1 npm run deploy
SHA=\$(git rev-parse --short HEAD 2>/dev/null || echo "rsync:$LOCAL_SHA")
echo "==> deployed SHA=\$SHA"
systemctl --user --no-pager --full is-active touchscreen-home.service touchscreen-home-kiosk.service || true
systemctl --user --no-pager --full status touchscreen-home.service touchscreen-home-kiosk.service || true
EOF

echo "==> Pi deploy finished (SSH session closed)."
echo "Note: Pi tracks origin/$REMOTE_BRANCH (hard reset each deploy). Push before deploy:remote."

# Public web instance lives on the NAS (:3080 behind Caddy /picontrol) — keep it in sync.
if [[ "${SKIP_NAS_DEPLOY:-0}" == "1" ]]; then
  echo "==> skipping NAS deploy (SKIP_NAS_DEPLOY=1)"
else
  echo "==> deploying NAS public web instance…"
  bash "$(cd "$(dirname "$0")" && pwd)/remote-deploy-nas.sh"
fi

echo "==> Remote deploy finished (Pi + NAS)."
