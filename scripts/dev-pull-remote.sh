#!/usr/bin/env bash
# Pull live services.json + durable JSON data from Pi or NAS into the local
# test instance (used by `npm run dev` / `npm run dev:pull`).
#
# Soft-fails (exit 0) when offline so local UI work still starts.
# Skip: DEV_PULL=0 npm run dev
# Source: DEV_PULL_FROM=pi|nas  (default: pi)
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ "${DEV_PULL:-1}" == "0" || "${DEV_PULL:-}" == "false" ]]; then
  echo "==> dev-pull: skipped (DEV_PULL=0)"
  exit 0
fi

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

FROM="${DEV_PULL_FROM:-pi}"
FROM="$(echo "$FROM" | tr '[:upper:]' '[:lower:]')"

case "$FROM" in
  pi|kiosk)
    SSH_USER="${KIOSK_SSH_USER:-operator}"
    SSH_HOST="${KIOSK_SSH_HOST:-kiosk.example}"
    # Prefer kiosk key; do not fall back to NAS-only HOMELAB_SSH_IDENTITY.
    IDENTITY="${KIOSK_SSH_IDENTITY:-$HOME/.ssh/id_ed25519}"
    REMOTE_APP="${KIOSK_DIR:-touchscreen-home}"
    LABEL="Pi ($SSH_HOST)"
    ;;
  nas|homelab)
    SSH_USER="${NAS_SSH_USER:-${HOMELAB_SSH_USER:-operator}}"
    SSH_HOST="${NAS_SSH_HOST:-homelab}"
    # Never SSH to "local" — that is the NAS runtime health setting.
    case "$(echo "$SSH_HOST" | tr '[:upper:]' '[:lower:]')" in
      local|localhost|127.0.0.1) SSH_HOST=homelab ;;
    esac
    IDENTITY="${NAS_SSH_IDENTITY:-${HOMELAB_SSH_IDENTITY:-$HOME/.ssh/id_ed25519_homelab}}"
    REMOTE_APP="${NAS_DIR:-touchscreen-home}"
    LABEL="NAS ($SSH_HOST)"
    ;;
  *)
    echo "dev-pull: unknown DEV_PULL_FROM=$FROM (use pi or nas)" >&2
    exit 0
    ;;
esac

REMOTE="${SSH_USER}@${SSH_HOST}"
REMOTE_DATA_DIR="${DEV_PULL_REMOTE_DATA_DIR:-touchscreen-home-data}"
LOCAL_DATA_DIR="${DATA_DIR:-$HOME/touchscreen-home-data}"
LOCAL_DATA_DIR="${LOCAL_DATA_DIR/#\~/$HOME}"
if [[ "$LOCAL_DATA_DIR" != /* ]]; then
  LOCAL_DATA_DIR="$ROOT/$LOCAL_DATA_DIR"
fi

pick_ssh() {
  # Try explicit identity, then agent/default keys (no IdentitiesOnly).
  local id="$1"
  if [[ -n "$id" && -f "$id" ]]; then
    if ssh -o BatchMode=yes -o ConnectTimeout=6 -i "$id" -o IdentitiesOnly=yes "$REMOTE" true 2>/dev/null; then
      SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=6 -i "$id" -o IdentitiesOnly=yes)
      RSYNC_RSH="ssh -o BatchMode=yes -o ConnectTimeout=6 -i $id -o IdentitiesOnly=yes"
      return 0
    fi
  fi
  if ssh -o BatchMode=yes -o ConnectTimeout=6 "$REMOTE" true 2>/dev/null; then
    SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=6)
    RSYNC_RSH="ssh -o BatchMode=yes -o ConnectTimeout=6"
    return 0
  fi
  return 1
}

echo "==> dev-pull: $LABEL → local test instance"

if ! pick_ssh "$IDENTITY"; then
  echo "dev-pull: SSH to $REMOTE failed — continuing without pull" >&2
  exit 0
fi

mkdir -p "$LOCAL_DATA_DIR" "$ROOT/config"

# Snapshot services.json (may dirty the git working tree — intentional for local parity).
if rsync -az -e "$RSYNC_RSH" \
  "$REMOTE:$REMOTE_APP/config/services.json" \
  "$ROOT/config/services.json" 2>/dev/null; then
  echo "    config/services.json"
else
  echo "dev-pull: warn: could not pull services.json" >&2
fi

DATA_FILES=(
  up-next.json
  gamebase.json
  my-list.json
  now-playing-corrections.json
  now-playing-history.json
  now-playing-preferences.json
  sync-meta.json
  hub-wallpaper.json
)

for f in "${DATA_FILES[@]}"; do
  if rsync -az -e "$RSYNC_RSH" \
    "$REMOTE:$REMOTE_DATA_DIR/$f" \
    "$LOCAL_DATA_DIR/$f" 2>/dev/null; then
    echo "    $LOCAL_DATA_DIR/$f"
  fi
done

# Account hub wallpapers (binary + store). Last-write-wins lives in hub-wallpaper.json once migrated.
if rsync -az -e "$RSYNC_RSH" \
  "$REMOTE:$REMOTE_DATA_DIR/hub-wallpaper/" \
  "$LOCAL_DATA_DIR/hub-wallpaper/" 2>/dev/null; then
  echo "    $LOCAL_DATA_DIR/hub-wallpaper/"
fi

# Public uploads usually land on the NAS; when pulling from Pi, also ingest NAS wallpapers.
if [[ "$FROM" == "pi" || "$FROM" == "kiosk" ]]; then
  NAS_USER="${NAS_SSH_USER:-${HOMELAB_SSH_USER:-operator}}"
  NAS_HOST_PULL="${NAS_SSH_HOST:-nas.example}"
  case "$(echo "$NAS_HOST_PULL" | tr '[:upper:]' '[:lower:]')" in
    local|localhost|127.0.0.1|homelab) NAS_HOST_PULL=nas.example ;;
  esac
  NAS_ID="${NAS_SSH_IDENTITY:-${HOMELAB_SSH_IDENTITY:-$HOME/.ssh/id_ed25519_homelab}}"
  NAS_RSH="ssh -o BatchMode=yes -o ConnectTimeout=6"
  if [[ -f "$NAS_ID" ]]; then
    NAS_RSH+=" -i $NAS_ID -o IdentitiesOnly=yes"
  fi
  if rsync -az -e "$NAS_RSH" \
    "$NAS_USER@$NAS_HOST_PULL:$REMOTE_DATA_DIR/hub-wallpaper/" \
    "$LOCAL_DATA_DIR/hub-wallpaper/" 2>/dev/null; then
    echo "    $LOCAL_DATA_DIR/hub-wallpaper/ (from NAS $NAS_HOST_PULL)"
  fi
  if rsync -az -e "$NAS_RSH" \
    "$NAS_USER@$NAS_HOST_PULL:$REMOTE_DATA_DIR/hub-wallpaper.json" \
    "$LOCAL_DATA_DIR/hub-wallpaper.json" 2>/dev/null; then
    echo "    $LOCAL_DATA_DIR/hub-wallpaper.json (from NAS $NAS_HOST_PULL)"
  fi
fi

echo "==> dev-pull: done (peer sync stays off in npm run dev unless DATA_SYNC_IN_DEV=1)"
exit 0
