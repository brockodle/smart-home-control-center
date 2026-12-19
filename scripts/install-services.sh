#!/usr/bin/env bash
# Install/update user systemd units for API + kiosk (idempotent).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$UNIT_DIR"

cp "$ROOT/scripts/systemd/touchscreen-home.service" "$UNIT_DIR/"
cp "$ROOT/scripts/systemd/touchscreen-home-kiosk.service" "$UNIT_DIR/"
if [[ -f "$ROOT/scripts/systemd/onboard-osk.service" ]]; then
  cp "$ROOT/scripts/systemd/onboard-osk.service" "$UNIT_DIR/"
fi

# Allow user services without an interactive login (needed for remote deploy)
if command -v loginctl >/dev/null 2>&1; then
  loginctl enable-linger "$USER" 2>/dev/null || true
fi

systemctl --user daemon-reload
systemctl --user enable touchscreen-home.service touchscreen-home-kiosk.service
# In-app OSK replaces system onboard — keep unit installed but disabled.
if [[ -f "$UNIT_DIR/onboard-osk.service" ]]; then
  systemctl --user disable --now onboard-osk.service 2>/dev/null || true
fi
# Stop a leftover onboard process from older deploys / autostart.
pkill -x onboard 2>/dev/null || true
if [[ -f "$HOME/.config/autostart/onboard.desktop" ]]; then
  # Disable autostart without deleting (Hidden=true)
  if ! grep -q '^Hidden=true' "$HOME/.config/autostart/onboard.desktop" 2>/dev/null; then
    printf '\nHidden=true\nX-GNOME-Autostart-enabled=false\n' >> "$HOME/.config/autostart/onboard.desktop"
  fi
fi
echo "Installed user units → $UNIT_DIR"
