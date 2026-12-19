#!/usr/bin/env bash
# Follow API + kiosk log files only. Ctrl+C stops the follower, not the app.
set -euo pipefail

LOG_DIR="${TOUCHSCREEN_LOG_DIR:-$HOME/touchscreen-home-data/logs}"
mkdir -p "$LOG_DIR"
touch "$LOG_DIR/server.log" "$LOG_DIR/kiosk.log"

echo "Following $LOG_DIR/{server,kiosk}.log (Ctrl+C to detach)…"
exec tail -n 50 -F "$LOG_DIR/server.log" "$LOG_DIR/kiosk.log"
