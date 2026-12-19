#!/usr/bin/env bash
# Launch / raise a system on-screen keyboard for the kiosk (X11 or Wayland).
# The critical Chromium fix is launching without --kiosk (see kiosk.sh).
set -euo pipefail

export DISPLAY="${DISPLAY:-:0}"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

raise_if_running() {
  local pattern="$1"
  if ! pgrep -f "$pattern" >/dev/null 2>&1; then
    return 1
  fi
  if command -v wmctrl >/dev/null 2>&1; then
    wmctrl -l 2>/dev/null | while read -r id _rest; do
      name=$(wmctrl -l 2>/dev/null | awk -v i="$id" '$1==i{ $1=$2=$3=""; print substr($0,4) }')
      case "${name,,}" in
        *keyboard*|*onboard*|*squeek*|*wvkbd*|*florence*|*matchbox*)
          wmctrl -i -a "$id" 2>/dev/null || true
          wmctrl -i -r "$id" -b add,above 2>/dev/null || true
          ;;
      esac
    done
  fi
  return 0
}

session_type="${XDG_SESSION_TYPE:-}"
if [[ -z "$session_type" ]] && [[ -n "${WAYLAND_DISPLAY:-}" ]]; then
  session_type=wayland
elif [[ -z "$session_type" ]]; then
  session_type=x11
fi

# Already running — just raise.
if raise_if_running 'onboard' || \
   raise_if_running 'matchbox-keyboard' || \
   raise_if_running 'florence' || \
   raise_if_running 'wvkbd' || \
   raise_if_running 'squeekboard'; then
  exit 0
fi

start_bg() {
  local bin="$1"
  shift
  if ! command -v "$bin" >/dev/null 2>&1; then
    return 1
  fi
  nohup "$bin" "$@" >/dev/null 2>&1 &
  sleep 0.4
  return 0
}

started=0
if [[ "$session_type" == "wayland" ]]; then
  start_bg squeekboard && started=1
  if [[ "$started" -eq 0 ]]; then
    start_bg wvkbd-mobintl && started=1
  fi
fi

if [[ "$started" -eq 0 ]]; then
  # X11 / fallback: onboard is the most reliable for Chromium text fields.
  if start_bg onboard; then
    started=1
  elif start_bg matchbox-keyboard; then
    started=1
  elif start_bg florence; then
    started=1
  fi
fi

if [[ "$started" -eq 1 ]]; then
  raise_if_running 'onboard' || \
  raise_if_running 'matchbox-keyboard' || \
  raise_if_running 'florence' || \
  raise_if_running 'wvkbd' || \
  raise_if_running 'squeekboard' || \
  true
  exit 0
fi

echo "ensure-osk: no OSK binary found (install onboard on X11, or squeekboard/wvkbd on Wayland)" >&2
exit 0
