#!/usr/bin/env bash
# Pair with IKEA DIRIGERA (HTTPS :8443) using the same OAuth PKCE flow as
# https://github.com/dvdgeisler/DirigeraClient and the PyPI `dirigera` package.
#
# Usage (on the HA/NAS host):
#   bash scripts/dirigera-pair.sh              # default device.example
#   bash scripts/dirigera-pair.sh device.example
#
# You must press the Action button on the hub when prompted.
# Token is written to dirigera/dirigera_access_token.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IP="${1:-device.example}"
OUT_DIR="${DIRIGERA_TOKEN_DIR:-$ROOT/dirigera}"
mkdir -p "$OUT_DIR"
TOKEN_FILE="$OUT_DIR/dirigera_access_token"

echo "==> DIRIGERA pair → https://${IP}:8443"
echo "    REST API (DirigeraClient). HomeKit Device remains an alternate HA path."

PAIR_PY="$OUT_DIR/pair_once.py"
cat > "$PAIR_PY" <<'PY'
import os
import pathlib
from dirigera import Hub
from dirigera.hub.auth import ALPHABET, CODE_LENGTH, get_token, random_code, send_challenge

ip = os.environ["DIRIGERA_IP"]
code_verifier = random_code(ALPHABET, CODE_LENGTH)
print(f"Requesting OAuth challenge from {ip}:8443 …")
code = send_challenge(ip, code_verifier)
print("Press the Action button on the DIRIGERA hub, then press ENTER here.")
input()
token = get_token(ip, code, code_verifier)
path = pathlib.Path("/out/dirigera_access_token")
path.write_text(token + "\n")
print(f"Token saved ({len(token)} chars)")
hub = Hub(token=token, ip_address=ip)
devices = hub.get_devices()
print(f"Hub OK — {len(devices)} devices")
for d in devices[:25]:
    dtype = getattr(d, "type", type(d).__name__)
    attrs = getattr(d, "attributes", None)
    name = getattr(attrs, "custom_name", None) or getattr(d, "id", "?")
    print(f"  - {dtype}: {name}")
PY

docker run --rm -it --network host \
  -v "$OUT_DIR:/out" \
  -e DIRIGERA_IP="$IP" \
  python:3.12-slim bash -c '
    set -euo pipefail
    pip install -q dirigera requests urllib3 >/dev/null
    python /out/pair_once.py
  '

echo
echo "Next steps to expose lights in Home Assistant:"
echo "  1. Preferred (no MQTT): HA → Devices & services → HomeKit Device → DIRIGERA"
echo "  2. Or MQTT bridge via DirigeraClient + Mosquitto + token above:"
echo "     https://github.com/dvdgeisler/DirigeraClient#integration-to-home-assistant"
echo "  3. Toggle input_boolean.smart_home_dirigera_configured when devices appear"
if [[ -f "$TOKEN_FILE" ]]; then
  echo "Token file: $TOKEN_FILE"
fi
