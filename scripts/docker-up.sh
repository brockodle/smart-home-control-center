#!/usr/bin/env bash
# Build and start the Docker stack (hub, auth, and optional backends).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ENV_FILE="$ROOT/docker/stack.env"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is required" >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "docker compose is required" >&2
  exit 1
fi

bash "$ROOT/scripts/init-env.sh" --quiet

mkdir -p \
  "$ROOT/data/app" \
  "$ROOT/data/auth" \
  "$ROOT/data/jellyfin/config" \
  "$ROOT/data/jellyfin/cache" \
  "$ROOT/data/jellyfin/media" \
  "$ROOT/data/audiobookshelf/config" \
  "$ROOT/data/audiobookshelf/metadata" \
  "$ROOT/data/audiobookshelf/podcasts" \
  "$ROOT/data/audiobooks" \
  "$ROOT/data/audible-sync/config" \
  "$ROOT/data/homeassistant" \
  "$ROOT/data/immich/library" \
  "$ROOT/data/immich/cache" \
  "$ROOT/data/immich/model-cache" \
  "$ROOT/data/immich/postgres"

# Seed Libation config on first run so the sync UI has a books path.
if [[ ! -f "$ROOT/data/audible-sync/config/Settings.json" && -f "$ROOT/audible-sync/config-seed/Settings.json" ]]; then
  cp "$ROOT/audible-sync/config-seed/Settings.json" "$ROOT/data/audible-sync/config/Settings.json"
fi
if [[ ! -f "$ROOT/data/audible-sync/config/AccountsSettings.json" && -f "$ROOT/audible-sync/config-seed/AccountsSettings.json" ]]; then
  cp "$ROOT/audible-sync/config-seed/AccountsSettings.json" "$ROOT/data/audible-sync/config/AccountsSettings.json"
fi

# Libation runs as uid 1001. Use a throwaway root container so host chown is not required.
docker run --rm \
  -v "$ROOT/data/audible-sync/config:/config" \
  -v "$ROOT/data/audiobooks:/audiobooks" \
  alpine:3.20 \
  chown -R 1001:1001 /config /audiobooks

profiles="$(grep -E '^COMPOSE_PROFILES=' "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
if [[ -n "$profiles" ]]; then
  export COMPOSE_PROFILES="$profiles"
fi

echo "Starting Smart Home Control Center Docker stack…"
docker compose --env-file "$ENV_FILE" up --build -d "$@"

APP_PORT="$(grep -E '^APP_PORT=' "$ENV_FILE" | tail -n1 | cut -d= -f2-)"
AUTH_PORT="$(grep -E '^AUTH_PORT=' "$ENV_FILE" | tail -n1 | cut -d= -f2-)"
ENROLL_TOKEN="$(grep -E '^ENROLL_TOKEN=' "$ENV_FILE" | tail -n1 | cut -d= -f2-)"
SEED_USERS="$(grep -E '^SEED_USERS=' "$ENV_FILE" | tail -n1 | cut -d= -f2-)"
APP_PORT="${APP_PORT:-3080}"
AUTH_PORT="${AUTH_PORT:-3010}"
SEED_USERS="${SEED_USERS:-operator}"

echo
echo "Hub:        http://127.0.0.1:${APP_PORT}/picontrol/"
echo "OTP user:   ${SEED_USERS}"
echo "Auth enroll http://127.0.0.1:${AUTH_PORT}/enroll?token=${ENROLL_TOKEN}"
echo "Jellyfin:   http://127.0.0.1:8096/"
echo "Books:      http://127.0.0.1:13378/"
echo "Audible:    http://127.0.0.1:13379/"
echo "HA:         http://127.0.0.1:8123/"
if [[ ",${COMPOSE_PROFILES:-}," == *",photos,"* ]]; then
  echo "Immich:     http://127.0.0.1:2283/"
fi
echo
echo "Optional modules stay hidden until you add API keys to docker/stack.env and recreate the app:"
echo "  bash scripts/docker-compose.sh up -d app"
echo
docker compose --env-file "$ENV_FILE" ps
