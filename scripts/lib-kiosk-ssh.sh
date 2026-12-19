#!/usr/bin/env bash
# Shared kiosk SSH helpers for remote-deploy / remote-logs.
# Expects to be sourced from scripts/ with set -euo pipefail already on.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

# Support both KIOSK_* and the HOMELAB_CLIENT_* names from .env
KIOSK_SSH_USER="${KIOSK_SSH_USER:-${HOMELAB_CLIENT_USERNAME:-${HOMELAB_CLIENT_username:-operator}}}"
KIOSK_SSH_PASSWORD="${KIOSK_SSH_PASSWORD:-${HOMELAB_CLIENT_PASSWORD:-${HOMELAB_CLIENT_password:-}}}"
KIOSK_SSH_HOST="${KIOSK_SSH_HOST:-kiosk.example}"
HOST="${KIOSK_SSH:-${KIOSK_SSH_USER}@${KIOSK_SSH_HOST}}"
REMOTE_DIR="${KIOSK_DIR:-touchscreen-home}"
KIOSK_IDENTITY="${KIOSK_SSH_IDENTITY:-$HOME/.ssh/id_ed25519}"

# Keep ssh / ssh-copy-id from hanging forever on a dead host (default TCP timeout is minutes).
KIOSK_SSH_CONNECT_TIMEOUT="${KIOSK_SSH_CONNECT_TIMEOUT:-8}"

kiosk_ssh() {
  local extra_opts=()
  if [[ -f "$KIOSK_IDENTITY" ]]; then
    extra_opts+=(-i "$KIOSK_IDENTITY" -o IdentitiesOnly=yes)
  fi
  ssh -o ConnectTimeout="$KIOSK_SSH_CONNECT_TIMEOUT" "${extra_opts[@]}" "$@"
}

# Ensure key-based auth works. If not, use .env password once via sshpass to install the key.
kiosk_ensure_key() {
  local probe_err
  probe_err="$(mktemp)"
  if kiosk_ssh -o BatchMode=yes -o ConnectTimeout="$KIOSK_SSH_CONNECT_TIMEOUT" "$HOST" true 2>"$probe_err"; then
    rm -f "$probe_err"
    return 0
  fi

  if grep -qiE 'Connection timed out|No route to host|Network is unreachable|Could not resolve' "$probe_err"; then
    echo "SSH to $HOST failed — host unreachable (check KIOSK_SSH_HOST in .env)." >&2
    echo "  $(tr '\n' ' ' <"$probe_err")" >&2
    rm -f "$probe_err"
    return 1
  fi
  rm -f "$probe_err"

  if [[ -z "$KIOSK_SSH_PASSWORD" ]]; then
    echo "SSH to $HOST failed (no key). Set KIOSK_SSH_PASSWORD in .env or install your public key on the Pi." >&2
    return 1
  fi

  if ! command -v sshpass >/dev/null 2>&1; then
    echo "sshpass is required to bootstrap SSH from .env password (apt install sshpass)." >&2
    return 1
  fi

  if [[ ! -f "${KIOSK_IDENTITY}.pub" ]]; then
    echo "Missing ${KIOSK_IDENTITY}.pub — generate a key first." >&2
    return 1
  fi

  echo "==> Bootstrap SSH key on $HOST (one-time via .env password)"
  export SSHPASS="$KIOSK_SSH_PASSWORD"
  # Prefer a direct append over ssh-copy-id: ssh-copy-id probes without a reliable
  # ConnectTimeout path and can hang for minutes when the host is wrong/down.
  pubkey="$(cat "${KIOSK_IDENTITY}.pub")"
  if ! sshpass -e ssh \
    -o ConnectTimeout="$KIOSK_SSH_CONNECT_TIMEOUT" \
    -o StrictHostKeyChecking=accept-new \
    -o PreferredAuthentications=password \
    -o PubkeyAuthentication=no \
    -o NumberOfPasswordPrompts=1 \
    "$HOST" \
    bash -s <<EOF
set -euo pipefail
mkdir -p ~/.ssh && chmod 700 ~/.ssh
touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys
KEY=$(printf '%q' "$pubkey")
grep -qxF "\$KEY" ~/.ssh/authorized_keys || printf '%s\n' "\$KEY" >> ~/.ssh/authorized_keys
EOF
  then
    unset SSHPASS
    echo "Failed to install SSH key on $HOST (wrong password or host unreachable)." >&2
    return 1
  fi
  unset SSHPASS

  if ! kiosk_ssh -o BatchMode=yes -o ConnectTimeout="$KIOSK_SSH_CONNECT_TIMEOUT" "$HOST" true; then
    echo "Key installed on $HOST but BatchMode SSH still fails — check authorized_keys / permissions." >&2
    return 1
  fi
}
