#!/usr/bin/env bash
# Attach to remote kiosk logs only. Ctrl+C detaches; app keeps running.
set -euo pipefail

# shellcheck disable=SC1091
source "$(cd "$(dirname "$0")" && pwd)/lib-kiosk-ssh.sh"

kiosk_ensure_key

echo "==> Remote logs → $HOST (Ctrl+C to detach)"
opts=(-t -o ConnectTimeout=10)
if [[ -f "$KIOSK_IDENTITY" ]]; then
  opts+=(-i "$KIOSK_IDENTITY" -o IdentitiesOnly=yes)
fi
exec ssh "${opts[@]}" "$HOST" bash -lc "
export XDG_RUNTIME_DIR=\"\${XDG_RUNTIME_DIR:-/run/user/\$(id -u)}\"
export DBUS_SESSION_BUS_ADDRESS=\"\${DBUS_SESSION_BUS_ADDRESS:-unix:path=\$XDG_RUNTIME_DIR/bus}\"
cd \"\$HOME/$REMOTE_DIR\" && npm run logs
"
