#!/usr/bin/env bash
# Deploy Libation + Audible sync UI to the Ubuntu NAS (nas.example).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

SERVER_HOST="${SERVER_HOST:-nas.example}"
SERVER_USER="${SERVER_USERNAME:-operator}"
REMOTE_DIR="${AUDIBLE_SYNC_REMOTE_DIR:-Docker/audible-sync}"
HOST="${SERVER_USER}@${SERVER_HOST}"
if [[ -z "${HOMELAB_SSH_IDENTITY:-}" ]]; then
  if [[ -f "$HOME/.ssh/id_ed25519_homelab" ]]; then
    IDENTITY="$HOME/.ssh/id_ed25519_homelab"
  else
    IDENTITY="$HOME/.ssh/id_ed25519"
  fi
else
  IDENTITY="$HOMELAB_SSH_IDENTITY"
fi

ABS_URL="${AUDIOBOOKSHELF_URL:-http://${SERVER_HOST}:13378}"
ABS_API_KEY="${AUDIOBOOKSHELF_API_KEY:-}"
SYNC_URL="http://${SERVER_HOST}:13379"

ssh_base=(ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new)
if [[ -f "$IDENTITY" ]]; then
  ssh_base+=(-i "$IDENTITY" -o IdentitiesOnly=yes)
fi
homelab_ssh() { "${ssh_base[@]}" "$@"; }

homelab_ssh -o BatchMode=yes "$HOST" true

echo "==> Ensure dirs + seed Libation config on mounted /config (never overwrite AccountsSettings)"
homelab_ssh "$HOST" "mkdir -p \"\$HOME/$REMOTE_DIR/config\" \"\$HOME/Audiobooks\" && chmod 777 \"\$HOME/$REMOTE_DIR/config\" \"\$HOME/Audiobooks\""
# Seed Settings only when missing — AccountsSettings holds Audible tokens; never clobber it.
homelab_ssh "$HOST" "test -f \"\$HOME/$REMOTE_DIR/config/Settings.json\" || true"
scp -o ConnectTimeout=10 -i "$IDENTITY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new \
  "$ROOT/audible-sync/config-seed/Settings.json" \
  "$HOST:/tmp/libation-Settings.json"
scp -o ConnectTimeout=10 -i "$IDENTITY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new \
  "$ROOT/audible-sync/config-seed/AccountsSettings.json" \
  "$HOST:/tmp/libation-AccountsSettings.json"
homelab_ssh "$HOST" "\
  cfg=\"\$HOME/$REMOTE_DIR/config\"; \
  if [[ ! -f \"\$cfg/AccountsSettings.json\" ]]; then cp /tmp/libation-AccountsSettings.json \"\$cfg/AccountsSettings.json\"; fi; \
  python3 - <<'PY'
import json, pathlib
seed = json.loads(pathlib.Path('/tmp/libation-Settings.json').read_text())
path = pathlib.Path.home() / 'Docker/audible-sync/config/Settings.json'
cur = {}
if path.exists():
    try:
        cur = json.loads(path.read_text())
    except Exception:
        cur = {}
# Keep user settings; always enforce Books/InProgress/Widevine for docker-exec CLI.
merged = {**seed, **cur}
merged['Books'] = seed.get('Books', '/data')
merged['InProgress'] = seed.get('InProgress', '/config/in-progress')
merged['UseWidevine'] = False
merged['Request_xHE_AAC'] = False
merged['TokenStorageMethod'] = merged.get('TokenStorageMethod') or 'Plaintext'
path.write_text(json.dumps(merged, indent=2) + '\n')
print('Settings.json Books=', merged.get('Books'), 'InProgress=', merged.get('InProgress'), 'UseWidevine=', merged.get('UseWidevine'))
PY
  mkdir -p \"\$cfg/in-progress\"; chmod 777 \"\$cfg/in-progress\" 2>/dev/null || true; \
  rm -f /tmp/libation-Settings.json /tmp/libation-AccountsSettings.json; \
  chmod 666 \"\$cfg/\"*.json 2>/dev/null || true"

echo "==> Sync audible-sync → $HOST:~/$REMOTE_DIR"
RSYNC_SSH="${ssh_base[*]}"
rsync -az --delete \
  --exclude 'node_modules' \
  --exclude 'config' \
  --exclude '.env' \
  -e "$RSYNC_SSH" \
  "$ROOT/audible-sync/" "$HOST:~/$REMOTE_DIR/"

echo "==> Write remote .env"
homelab_ssh "$HOST" "cat > \"\$HOME/$REMOTE_DIR/.env\" <<ENVEOF
ABS_URL=${ABS_URL}
ABS_API_KEY=${ABS_API_KEY}
ENVEOF
chmod 600 \"\$HOME/$REMOTE_DIR/.env\""

echo "==> docker compose up -d --build"
homelab_ssh "$HOST" "cd \"\$HOME/$REMOTE_DIR\" && docker compose pull libation && docker compose up -d --build"

echo "==> Install/enable boot unit (sudo once if needed)"
homelab_ssh "$HOST" "sudo cp \"\$HOME/$REMOTE_DIR/deploy/audible-sync.service\" /etc/systemd/system/audible-sync.service && sudo systemctl daemon-reload && sudo systemctl enable --now audible-sync.service" \
  || echo "WARN: could not enable audible-sync.service (needs passwordless sudo or run install-nas-boot-services.sh)" >&2

echo "==> Waiting for sync UI at $SYNC_URL …"
ok=0
for _ in $(seq 1 60); do
  if curl -fsS -m 2 "$SYNC_URL/api/status" >/dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 1
done

if [[ "$ok" -ne 1 ]]; then
  echo "Sync UI did not become ready" >&2
  homelab_ssh "$HOST" "cd \"\$HOME/$REMOTE_DIR\" && docker compose ps && docker compose logs --tail=80" || true
  exit 1
fi

# Stop old standalone audiobookshelf-only conflict? leave ABS as-is.
echo "==> Audible sync UI: $SYNC_URL"
echo "    Audiobookshelf:  $ABS_URL"
echo "    1. Open sync UI → link Audible account"
echo "    2. Select books → Download"
echo "    3. Hub Media → Audiobooks (restart npm run dev if API key was just added)"
echo "Done."
