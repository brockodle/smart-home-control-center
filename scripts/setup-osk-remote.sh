#!/usr/bin/env bash
# Install + enable a system OSK on the kiosk Pi (idempotent; safe to re-run).
set -euo pipefail

# shellcheck disable=SC1091
source "$(cd "$(dirname "$0")" && pwd)/lib-kiosk-ssh.sh"

kiosk_ensure_key

echo "==> Configure OSK on $HOST"
kiosk_ssh -o BatchMode=yes "$HOST" bash -s <<'REMOTE'
set -euo pipefail
export DISPLAY="${DISPLAY:-:0}"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"

SESSION="${XDG_SESSION_TYPE:-x11}"
echo "session=$SESSION display=$DISPLAY"

need_apt=0
if [[ "$SESSION" == "wayland" ]]; then
  if ! command -v squeekboard >/dev/null 2>&1 && ! command -v wvkbd-mobintl >/dev/null 2>&1; then
    need_apt=1
  fi
else
  if ! command -v onboard >/dev/null 2>&1; then
    need_apt=1
  fi
fi

if [[ "$need_apt" -eq 1 ]]; then
  echo "==> installing OSK packages"
  if command -v apt-get >/dev/null 2>&1; then
    sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
    if [[ "$SESSION" == "wayland" ]]; then
      sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq squeekboard || \
        sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq wvkbd || true
    else
      sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq onboard wmctrl || true
    fi
  fi
fi

# Autostart desktop entry for graphical login sessions
mkdir -p "$HOME/.config/autostart"
if command -v onboard >/dev/null 2>&1; then
  cat > "$HOME/.config/autostart/onboard.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Onboard
Exec=onboard
X-GNOME-Autostart-enabled=true
EOF
  echo "==> wrote ~/.config/autostart/onboard.desktop"
elif command -v squeekboard >/dev/null 2>&1; then
  cat > "$HOME/.config/autostart/squeekboard.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Squeekboard
Exec=squeekboard
X-GNOME-Autostart-enabled=true
EOF
  echo "==> wrote ~/.config/autostart/squeekboard.desktop"
fi

# Prefer launching via kiosk ensure-osk (already hooked from kiosk.sh)
ROOT_DIR="$HOME/touchscreen-home"
if [[ -x "$ROOT_DIR/scripts/ensure-osk.sh" ]]; then
  bash "$ROOT_DIR/scripts/ensure-osk.sh" || true
fi

echo "==> OSK processes:"
pgrep -af 'onboard|matchbox-keyboard|florence|squeekboard|wvkbd' || echo "(none running yet — will start with kiosk)"
REMOTE

echo "==> OSK setup finished. Restart kiosk to pick up ensure-osk changes:"
echo "    npm run deploy:remote"
