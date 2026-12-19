#!/usr/bin/env bash
# Build + restart API on the NAS (no kiosk). Run on the NAS itself.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> Smart Home Control Center NAS deploy ($(hostname) $(date -Iseconds))"

if [[ ! -f .env ]]; then
  echo "Missing .env — copy from .env.nas.example and fill tokens." >&2
  exit 1
fi

bash "$ROOT/scripts/stop-dev.sh" >/dev/null 2>&1 || true

if [[ ! -d node_modules ]]; then
  echo "==> npm install"
  npm install
fi

echo "==> npm run build"
npm run build

echo "==> install NAS systemd unit"
bash "$ROOT/scripts/install-services-nas.sh"

PORT="$(grep -E '^PORT=' .env 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"' || true)"
PORT="${PORT:-3080}"

mkdir -p "$HOME/touchscreen-home-data/logs"

echo "==> restart API (detached)"
systemctl --user daemon-reload
systemctl --user restart touchscreen-home.service

echo "==> health check :$PORT"
ok=0
for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null; then
    ok=1
    break
  fi
  sleep 0.5
done
if [[ "$ok" -ne 1 ]]; then
  echo "API health check failed — see ~/touchscreen-home-data/logs/server.log" >&2
  systemctl --user --no-pager --full status touchscreen-home.service || true
  exit 1
fi

SHA="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo "NAS deploy complete (SHA=$SHA) on 127.0.0.1:${PORT}"
echo "  Caddy should route /picontrol → this port (see home_cinema_server/deploy/Caddyfile.gateway)"
