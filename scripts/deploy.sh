#!/usr/bin/env bash
# Build + (re)start API and kiosk as detached user services, then exit.
# Does not attach to logs or keep a foreground process.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> Smart Home Control Center deploy ($(hostname) $(date -Iseconds))"

if [[ ! -f .env ]]; then
  echo "Missing .env — copy from .env.example and fill tokens." >&2
  exit 1
fi

if [[ ! -d node_modules ]]; then
  echo "==> npm install"
  npm install
fi

echo "==> Playwright pre-deploy checks"
bash "$ROOT/scripts/predeploy-e2e.sh"

# Free Chromium / display before build so the kiosk never shows a half-built UI.
echo "==> stop kiosk for rebuild"
systemctl --user stop touchscreen-home-kiosk.service 2>/dev/null || true
bash "$ROOT/scripts/stop-dev.sh" >/dev/null 2>&1 || true
pkill -f 'chromium-browser.*127.0.0.1:3000' 2>/dev/null || true
pkill -f 'chromium.*127.0.0.1:3000' 2>/dev/null || true

echo "==> npm run build"
npm run build

echo "==> Android TV / adb check"
if command -v adb >/dev/null 2>&1; then
  echo "  adb: $(command -v adb)"
  echo "  HOME for keys: ${HOME:-unknown} (expect ~/.android pairing keys for this user)"
else
  echo "WARNING: adb not found on PATH — Android TV Play-on-TV will fail until you install it (see docs/android-tv-adb.md)." >&2
fi
# Never wipe ~/.android during deploy — pairing keys must persist.

echo "==> install/enable systemd user units"
bash "$ROOT/scripts/install-services.sh"

sleep 0.5

echo "==> restart services (detached)"
systemctl --user restart touchscreen-home.service
# Give API a moment; kiosk unit also waits in ExecStartPre
systemctl --user restart touchscreen-home-kiosk.service

echo "==> health check"
ok=0
for i in $(seq 1 20); do
  if curl -sf "http://127.0.0.1:3000/api/health" >/dev/null; then
    ok=1
    break
  fi
  sleep 0.5
done
if [[ "$ok" -ne 1 ]]; then
  echo "API health check failed — see: npm run logs" >&2
  systemctl --user --no-pager --full status touchscreen-home.service || true
  exit 1
fi

echo "==> service status"
systemctl --user --no-pager --full status touchscreen-home.service touchscreen-home-kiosk.service || true
SHA="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo
echo "Deploy complete (SHA=$SHA). Services are running detached."
echo "  Follow logs:  npm run logs"
echo "  Stop:         systemctl --user stop touchscreen-home-kiosk touchscreen-home"
