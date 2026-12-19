#!/usr/bin/env bash
# Deploy Audiobookshelf Docker service to the Ubuntu NAS / homelab (nas.example).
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
SERVER_PASS="${SERVER_PASSWORD:-}"
REMOTE_DIR="${ABS_REMOTE_DIR:-Docker/audiobookshelf}"
HOST="${SERVER_USER}@${SERVER_HOST}"
# Prefer dedicated homelab key when present (same as other deploy scripts).
if [[ -z "${HOMELAB_SSH_IDENTITY:-}" ]]; then
  if [[ -f "$HOME/.ssh/id_ed25519_homelab" ]]; then
    IDENTITY="$HOME/.ssh/id_ed25519_homelab"
  else
    IDENTITY="$HOME/.ssh/id_ed25519"
  fi
else
  IDENTITY="$HOMELAB_SSH_IDENTITY"
fi
LIBRARY_HOST_PATH="${ABS_LIBRARY_HOST_PATH:-/home/operator/Audiobooks}"
ABS_URL="${AUDIOBOOKSHELF_URL:-http://${SERVER_HOST}:13378}"

ssh_base=(ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new)
if [[ -f "$IDENTITY" ]]; then
  ssh_base+=(-i "$IDENTITY" -o IdentitiesOnly=yes)
fi

homelab_ssh() {
  "${ssh_base[@]}" "$@"
}

ensure_remote() {
  if homelab_ssh -o BatchMode=yes -o ConnectTimeout=5 "$HOST" true 2>/dev/null; then
    return 0
  fi
  if [[ -z "$SERVER_PASS" ]]; then
    echo "SSH to $HOST failed. Set SERVER_PASSWORD in .env or install your public key." >&2
    return 1
  fi
  if ! command -v sshpass >/dev/null 2>&1; then
    echo "sshpass is required to bootstrap SSH (apt install sshpass)." >&2
    return 1
  fi
  echo "==> Bootstrap SSH key on $HOST"
  export SSHPASS="$SERVER_PASS"
  sshpass -e ssh-copy-id \
    -i "${IDENTITY}.pub" \
    -o StrictHostKeyChecking=accept-new \
    -o PreferredAuthentications=password \
    -o PubkeyAuthentication=no \
    "$HOST"
  unset SSHPASS
  homelab_ssh -o BatchMode=yes "$HOST" true
}

ensure_remote

echo "==> Ensure remote dirs + library path ($LIBRARY_HOST_PATH)"
homelab_ssh "$HOST" "mkdir -p \"\$HOME/$REMOTE_DIR/config\" \"\$HOME/$REMOTE_DIR/metadata\" \"\$HOME/$REMOTE_DIR/podcasts\" && mkdir -p \"$LIBRARY_HOST_PATH\""

echo "==> Sync audiobookshelf → $HOST:~/$REMOTE_DIR"
RSYNC_SSH="${ssh_base[*]}"
rsync -az -e "$RSYNC_SSH" \
  "$ROOT/audiobookshelf/" "$HOST:~/$REMOTE_DIR/"

echo "==> docker compose pull && up -d"
homelab_ssh "$HOST" "cd \"\$HOME/$REMOTE_DIR\" && docker compose pull && docker compose up -d"

echo "==> Install/enable boot unit (sudo once if needed)"
homelab_ssh "$HOST" "sudo cp \"\$HOME/$REMOTE_DIR/deploy/audiobookshelf.service\" /etc/systemd/system/audiobookshelf.service && sudo systemctl daemon-reload && sudo systemctl enable --now audiobookshelf.service" \
  || echo "WARN: could not enable audiobookshelf.service (needs passwordless sudo or run install-nas-boot-services.sh)" >&2

echo "==> Waiting for HTTP at $ABS_URL ..."
ok=0
for _ in $(seq 1 45); do
  if curl -fsS -m 2 "$ABS_URL/" >/dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 1
done

if [[ "$ok" -ne 1 ]]; then
  echo "Audiobookshelf did not become ready at $ABS_URL" >&2
  homelab_ssh "$HOST" "cd \"\$HOME/$REMOTE_DIR\" && docker compose ps && docker compose logs --tail=100" || true
  exit 1
fi

echo "==> Audiobookshelf is up: $ABS_URL"
echo "    1. Open that URL and complete first-run (create admin)."
echo "    2. Settings → Libraries → add folder /audiobooks"
echo "       (host path: $LIBRARY_HOST_PATH — drop .m4b/.mp3 books there)."
echo "    3. Settings → Users → API Keys → create a key."
echo "    4. Put it in .env as AUDIOBOOKSHELF_API_KEY=... then restart npm run dev."

if [[ -f "$ROOT/.env" ]]; then
  if ! grep -q '^AUDIOBOOKSHELF_URL=' "$ROOT/.env" 2>/dev/null; then
    printf '\n# Audiobookshelf (homelab)\nAUDIOBOOKSHELF_URL=%s\nAUDIOBOOKSHELF_API_KEY=\n' "$ABS_URL" >>"$ROOT/.env"
    echo "==> Appended AUDIOBOOKSHELF_URL to .env"
  fi
fi

echo "Done."
