#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export DISPLAY="${DISPLAY:-:0}"
export PORT="${PORT:-3000}"

if [[ ! -d node_modules ]]; then
  npm install
fi

if [[ ! -d dist ]]; then
  npm run build
fi

# Start server if not already listening
if ! curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  npm start &
  sleep 2
fi

# Do NOT use --kiosk: exclusive fullscreen can fight overlays.
# In-app OSK lives in the page, so --start-fullscreen is fine.
APP_URL="http://127.0.0.1:${PORT}"

# Allow weather (and anything else) to read navigator.geolocation without a prompt
# on the wall display. Client supplies lat/lon — there is no HA home fallback.
POLICY_DIR="${HOME}/.config/chromium/policies/managed"
mkdir -p "$POLICY_DIR"
cat >"${POLICY_DIR}/touchscreen-home-geolocation.json" <<EOF
{
  "DefaultGeolocationSetting": 1,
  "GeolocationAllowedForUrls": ["${APP_URL}"]
}
EOF

CHROMIUM_FLAGS=(
  --start-fullscreen
  --no-first-run
  --no-default-browser-check
  --disable-infobars
  --disable-session-crashed-bubble
  --check-for-update-interval=31536000
  --disable-features=TranslateUI
  --autoplay-policy=no-user-gesture-required
  # Avoid GNOME Keyring "Enter password to unlock your login keyring" on boot
  --password-store=basic
  --window-size=800,480
  --window-position=0,0
)

# System onboard is disabled by default — the app ships an in-page OSK.
# Set KIOSK_OSK=1 only if you intentionally want the system keyboard too.
if [[ "${KIOSK_OSK:-0}" != "0" ]]; then
  bash "$ROOT/scripts/ensure-osk.sh" || true
fi

CHROMIUM_BIN="$(command -v chromium-browser || command -v chromium || true)"
if [[ -z "$CHROMIUM_BIN" ]]; then
  echo "chromium-browser not found in PATH" >&2
  exit 1
fi

# Watchdog: when the API recovers after a drop, reload Chromium so a stuck
# ERR_CONNECTION_REFUSED / blank page does not leave the kiosk dead.
(
  was_down=0
  while true; do
    sleep 8
    if curl -sf "${APP_URL}/api/health" >/dev/null 2>&1; then
      if [[ "$was_down" -eq 1 ]]; then
        was_down=0
        # Best-effort refresh of the existing Chromium window.
        if command -v xdotool >/dev/null 2>&1; then
          wid="$(xdotool search --class chromium 2>/dev/null | head -n1 || true)"
          if [[ -n "${wid}" ]]; then
            xdotool windowactivate --sync "${wid}" key --clearmodifiers ctrl+r || true
          fi
        fi
      fi
    else
      was_down=1
    fi
  done
) &
WATCHDOG_PID=$!
trap 'kill "$WATCHDOG_PID" 2>/dev/null || true' EXIT

exec "$CHROMIUM_BIN" "${CHROMIUM_FLAGS[@]}" "$APP_URL"
