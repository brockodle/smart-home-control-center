#!/usr/bin/env bash
# Kill stuck touchscreen-home / vite / tsx processes and free ports.
set -euo pipefail

echo "Stopping touchscreen-home processes…"

# Prefer graceful, then force
pkill -f 'touchscreen-home/node_modules/.bin/concurrently' 2>/dev/null || true
pkill -f 'tsx watch server/index.ts' 2>/dev/null || true
pkill -f 'vite --host --port 5173' 2>/dev/null || true
pkill -f 'node dist-server/index.js' 2>/dev/null || true

sleep 0.5

# Free ports hard if still held
if command -v fuser >/dev/null 2>&1; then
  fuser -k 3000/tcp 2>/dev/null || true
  fuser -k 5173/tcp 2>/dev/null || true
fi

sleep 0.3

left="$(pgrep -af 'touchscreen-home.*(tsx|vite|concurrently|dist-server)' 2>/dev/null || true)"
if [[ -n "${left}" ]]; then
  echo "Force killing leftovers…"
  pkill -9 -f 'touchscreen-home/node_modules/.bin/concurrently' 2>/dev/null || true
  pkill -9 -f 'tsx watch server/index.ts' 2>/dev/null || true
  pkill -9 -f 'vite --host --port 5173' 2>/dev/null || true
  pkill -9 -f 'node dist-server/index.js' 2>/dev/null || true
  fuser -k -9 3000/tcp 2>/dev/null || true
  fuser -k -9 5173/tcp 2>/dev/null || true
fi

echo "Ports:"
ss -tlnp 2>/dev/null | grep -E ':3000|:5173' || echo "  3000/5173 free"
echo "Done."
