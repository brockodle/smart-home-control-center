#!/usr/bin/env bash
# Run docker compose with docker/stack.env and its COMPOSE_PROFILES.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ENV_FILE="$ROOT/docker/stack.env"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE — run bash scripts/docker-up.sh first" >&2
  exit 1
fi

profiles="$(grep -E '^COMPOSE_PROFILES=' "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
if [[ -n "$profiles" ]]; then
  export COMPOSE_PROFILES="$profiles"
fi

exec docker compose --env-file "$ENV_FILE" "$@"
