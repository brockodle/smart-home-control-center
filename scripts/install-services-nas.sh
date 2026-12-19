#!/usr/bin/env bash
# Install NAS API unit only (no Chromium kiosk).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$UNIT_DIR"

cp "$ROOT/scripts/systemd/touchscreen-home-nas.service" "$UNIT_DIR/touchscreen-home.service"

if command -v loginctl >/dev/null 2>&1; then
  loginctl enable-linger "$USER" 2>/dev/null || true
fi

systemctl --user daemon-reload
systemctl --user enable touchscreen-home.service
# Ensure kiosk unit is not running on the NAS if a previous Pi unit was copied.
systemctl --user disable --now touchscreen-home-kiosk.service 2>/dev/null || true
echo "Installed NAS API unit → $UNIT_DIR/touchscreen-home.service (port from .env / unit default 3080)"
