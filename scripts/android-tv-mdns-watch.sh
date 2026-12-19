#!/usr/bin/env bash
# nas-host native watcher: poll `adb mdns services` and push connect/pairing
# endpoints into the Pi Smart Home Control Center overlay (no adb pair/connect here).
set -euo pipefail

ENV_FILE="${ANDROID_TV_MDNS_ENV:-${HOME}/touchscreen-home-data/android-tv-mdns-watch.env}"
if [[ -f "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

PI_API_BASE="${PI_API_BASE:-http://kiosk.example:3000}"
DATA_SYNC_SECRET="${DATA_SYNC_SECRET:-}"
POLL_SECONDS="${POLL_SECONDS:-8}"
ADB_BIN="${ADB_BIN:-adb}"
DEVICE_ID="${DEVICE_ID:-}"

if [[ -z "$DATA_SYNC_SECRET" ]]; then
  echo "android-tv-mdns-watch: DATA_SYNC_SECRET is required (set in $ENV_FILE)" >&2
  exit 1
fi

if ! command -v "$ADB_BIN" >/dev/null 2>&1; then
  echo "android-tv-mdns-watch: adb not found (install platform-tools / apt adb)" >&2
  exit 1
fi

ENDPOINT="${PI_API_BASE%/}/api/internal/android-tv/wifi-debug-mdns"
declare -A LAST_CONNECT=()
declare -A LAST_PAIR=()

post_json() {
  local payload="$1"
  curl -fsS -X POST "$ENDPOINT" \
    -H "Authorization: Bearer ${DATA_SYNC_SECRET}" \
    -H "Content-Type: application/json" \
    -d "$payload" >/dev/null
}

json_endpoint() {
  # $1=kind connect|pairing  $2=host $3=port $4=name
  local kind="$1" host="$2" port="$3" name="$4"
  if [[ -n "$DEVICE_ID" ]]; then
    printf '{"deviceId":"%s","%s":{"host":"%s","port":%s,"mdnsName":"%s"}}' \
      "$DEVICE_ID" "$kind" "$host" "$port" "$name"
  else
    printf '{"%s":{"host":"%s","port":%s,"mdnsName":"%s"}}' \
      "$kind" "$host" "$port" "$name"
  fi
}

parse_and_push() {
  local line name typ hostport host port key payload
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [[ -z "$line" || "$line" == List\ of* ]] && continue
    hostport="${line##* }"
    [[ "$hostport" == *:* ]] || continue
    host="${hostport%%:*}"
    port="${hostport##*:}"
    [[ "$port" =~ ^[0-9]+$ ]] || continue
    name="${line%% *}"
    typ="${line#"$name"}"
    typ="${typ%"$hostport"}"
    typ="${typ#"${typ%%[![:space:]]*}"}"
    typ="${typ%"${typ##*[![:space:]]}"}"

    if [[ "$typ" == *adb-tls-connect* || "$typ" == "_adb._tcp" || "$typ" == *_adb._tcp ]]; then
      key="${host}:${port}:${name}"
      [[ "${LAST_CONNECT[$key]:-}" == "1" ]] && continue
      payload="$(json_endpoint connect "$host" "$port" "$name")"
      if post_json "$payload"; then
        LAST_CONNECT[$key]=1
        echo "android-tv-mdns-watch: connect ${host}:${port} (${name})"
      else
        echo "android-tv-mdns-watch: connect push failed for ${host}:${port}" >&2
      fi
    elif [[ "$typ" == *adb-tls-pairing* ]]; then
      key="${host}:${port}:${name}"
      [[ "${LAST_PAIR[$key]:-}" == "1" ]] && continue
      payload="$(json_endpoint pairing "$host" "$port" "$name")"
      if post_json "$payload"; then
        LAST_PAIR[$key]=1
        echo "android-tv-mdns-watch: pairing ${host}:${port} (${name})"
      else
        echo "android-tv-mdns-watch: pairing push failed for ${host}:${port}" >&2
      fi
    fi
  done
}

echo "android-tv-mdns-watch: polling every ${POLL_SECONDS}s → ${ENDPOINT}"
while true; do
  set +e
  out="$("$ADB_BIN" mdns services 2>/dev/null)"
  set -e
  if [[ -n "${out:-}" ]]; then
    printf '%s\n' "$out" | parse_and_push
  fi
  sleep "$POLL_SECONDS"
done
