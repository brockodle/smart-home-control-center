#!/usr/bin/env bash
# Generate private local env files from the public templates.
# Safe to re-run: existing non-empty secrets are kept.
# Generated files are gitignored and must never be committed.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

QUIET=0
if [[ "${1:-}" == "--quiet" ]]; then
  QUIET=1
fi

log() {
  if [[ "$QUIET" -eq 0 ]]; then
    printf '%s\n' "$*"
  fi
}

rand_hex() {
  local bytes="${1:-24}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    head -c "$bytes" /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

read_env_value() {
  local file="$1"
  local key="$2"
  [[ -f "$file" ]] || return 0
  grep -E "^${key}=" "$file" | tail -n1 | cut -d= -f2- || true
}

first_nonempty() {
  local value
  for value in "$@"; do
    if [[ -n "$value" ]]; then
      printf '%s' "$value"
      return 0
    fi
  done
}

ensure_file_from_example() {
  local dest="$1"
  local example="$2"
  if [[ ! -f "$example" ]]; then
    echo "Missing public template: $example" >&2
    exit 1
  fi
  if [[ ! -f "$dest" ]]; then
    cp "$example" "$dest"
    log "Created $dest"
  fi
}

set_env_value() {
  local file="$1"
  local key="$2"
  local value="$3"
  if grep -qE "^${key}=" "$file"; then
    # Use a delimiter that cannot appear in hex secrets.
    sed -i "s|^${key}=.*|${key}=${value}|" "$file"
  else
    printf '\n%s=%s\n' "$key" "$value" >> "$file"
  fi
}

fill_if_empty() {
  local file="$1"
  local key="$2"
  local value="$3"
  local current
  current="$(read_env_value "$file" "$key")"
  if [[ -z "$current" ]]; then
    set_env_value "$file" "$key" "$value"
  fi
}

chmod_private() {
  local file="$1"
  chmod 600 "$file" 2>/dev/null || true
}

mkdir -p "$ROOT/auth-service/data"

if [[ ! -f "$ROOT/config/services.json" ]]; then
  cp "$ROOT/config/services.example.json" "$ROOT/config/services.json"
  log "Created config/services.json"
fi

ensure_file_from_example "$ROOT/.env" "$ROOT/.env.example"
ensure_file_from_example "$ROOT/auth-service/.env" "$ROOT/auth-service/.env.example"
ensure_file_from_example "$ROOT/docker/stack.env" "$ROOT/docker/stack.env.example"

JWT_SECRET="$(first_nonempty \
  "$(read_env_value "$ROOT/.env" JWT_SECRET)" \
  "$(read_env_value "$ROOT/auth-service/.env" JWT_SECRET)" \
  "$(read_env_value "$ROOT/docker/stack.env" JWT_SECRET)" \
  "$(rand_hex 32)")"

ENROLL_TOKEN="$(first_nonempty \
  "$(read_env_value "$ROOT/auth-service/.env" ENROLL_TOKEN)" \
  "$(read_env_value "$ROOT/docker/stack.env" ENROLL_TOKEN)" \
  "$(rand_hex 16)")"

DATA_SYNC_SECRET="$(first_nonempty \
  "$(read_env_value "$ROOT/.env" DATA_SYNC_SECRET)" \
  "$(rand_hex 24)")"

COMPOSE_PROFILES_VALUE="$(first_nonempty \
  "$(read_env_value "$ROOT/.env" COMPOSE_PROFILES)" \
  "$(read_env_value "$ROOT/docker/stack.env" COMPOSE_PROFILES)" \
  "media,ha")"

IMMICH_DB_PASSWORD="$(first_nonempty \
  "$(read_env_value "$ROOT/.env" IMMICH_DB_PASSWORD)" \
  "$(read_env_value "$ROOT/docker/stack.env" IMMICH_DB_PASSWORD)")"
# Immich is optional. Generate a DB password only after photos is opted in.
if [[ ",${COMPOSE_PROFILES_VALUE}," == *",photos,"* && -z "$IMMICH_DB_PASSWORD" ]]; then
  IMMICH_DB_PASSWORD="$(rand_hex 16)"
fi

SEED_USERS="$(first_nonempty \
  "$(read_env_value "$ROOT/.env" SEED_USERS)" \
  "$(read_env_value "$ROOT/auth-service/.env" SEED_USERS)" \
  "$(read_env_value "$ROOT/docker/stack.env" SEED_USERS)" \
  "operator")"

ensure_comment_above() {
  local file="$1"
  local key="$2"
  local comment="$3"
  if ! grep -qF "$comment" "$file"; then
    if grep -qE "^${key}=" "$file"; then
      sed -i "s|^${key}=|${comment}\n${key}=|" "$file"
    fi
  fi
}

# Keep the hub, auth service, and Docker stack on the same generated secrets.
set_env_value "$ROOT/.env" JWT_SECRET "$JWT_SECRET"
fill_if_empty "$ROOT/.env" AUTH_API_URL "http://127.0.0.1:3010"
fill_if_empty "$ROOT/.env" DATA_SYNC_SECRET "$DATA_SYNC_SECRET"
set_env_value "$ROOT/.env" SEED_USERS "$SEED_USERS"
ensure_comment_above "$ROOT/.env" SEED_USERS "# Default OTP login username. Sign in with this name and the authenticator code."
# Keep the OTP username next to the other auth keys in .env.
python3 - <<'PY'
from pathlib import Path
path = Path(".env")
lines = path.read_text().splitlines()
comment = "# Default OTP login username. Sign in with this name and the authenticator code."
seed = next((line for line in lines if line.startswith("SEED_USERS=")), "SEED_USERS=operator")
filtered = [line for line in lines if line != comment and not line.startswith("SEED_USERS=")]
out = []
inserted = False
for line in filtered:
    out.append(line)
    if line.startswith("JWT_SECRET=") and not inserted:
        out.append(comment)
        out.append(seed)
        inserted = True
if not inserted:
    out.extend([comment, seed])
path.write_text("\n".join(out) + "\n")
PY

set_env_value "$ROOT/auth-service/.env" JWT_SECRET "$JWT_SECRET"
set_env_value "$ROOT/auth-service/.env" ENROLL_TOKEN "$ENROLL_TOKEN"
fill_if_empty "$ROOT/auth-service/.env" DATA_DIR "./data"
set_env_value "$ROOT/auth-service/.env" SEED_USERS "$SEED_USERS"
ensure_comment_above "$ROOT/auth-service/.env" SEED_USERS "# Default OTP login username. Sign in with this name and the authenticator code."

set_env_value "$ROOT/docker/stack.env" JWT_SECRET "$JWT_SECRET"
set_env_value "$ROOT/docker/stack.env" ENROLL_TOKEN "$ENROLL_TOKEN"
if [[ -n "$IMMICH_DB_PASSWORD" ]]; then
  set_env_value "$ROOT/docker/stack.env" IMMICH_DB_PASSWORD "$IMMICH_DB_PASSWORD"
fi
set_env_value "$ROOT/docker/stack.env" SEED_USERS "$SEED_USERS"
ensure_comment_above "$ROOT/docker/stack.env" SEED_USERS "# Default OTP login username. Sign in with this name and the authenticator code."

# `docker compose` auto-loads the project .env, not docker/stack.env.
# Copy only Compose interpolation keys so local npm URLs stay host-local.
sync_compose_key() {
  local key="$1"
  local fallback="${2:-}"
  local value
  value="$(first_nonempty \
    "$(read_env_value "$ROOT/.env" "$key")" \
    "$(read_env_value "$ROOT/docker/stack.env" "$key")" \
    "$fallback")"
  if [[ -n "$value" || "$key" == "COMPOSE_PROFILES" ]]; then
    set_env_value "$ROOT/.env" "$key" "$value"
    fill_if_empty "$ROOT/docker/stack.env" "$key" "$value"
  fi
}

sync_compose_key COMPOSE_PROFILES "media,ha"
sync_compose_key TZ "America/Los_Angeles"
sync_compose_key ENROLL_TOKEN "$ENROLL_TOKEN"
sync_compose_key JWT_TTL "30d"
sync_compose_key TOTP_ISSUER "Smart Home Control Center"
sync_compose_key APP_PORT "3080"
sync_compose_key AUTH_PORT "3010"
sync_compose_key JELLYFIN_PORT "8096"
sync_compose_key AUDIOBOOKSHELF_PORT "13378"
sync_compose_key AUDIBLE_SYNC_PORT "13379"
sync_compose_key HA_PORT "8123"
sync_compose_key IMMICH_PORT "2283"
sync_compose_key JELLYFIN_PUBLISHED_URL "http://127.0.0.1:8096"
sync_compose_key ABS_URL "http://audiobookshelf:80"
sync_compose_key IMMICH_VERSION "v4"
sync_compose_key IMMICH_DB_USERNAME "postgres"
if [[ -n "$IMMICH_DB_PASSWORD" ]]; then
  sync_compose_key IMMICH_DB_PASSWORD "$IMMICH_DB_PASSWORD"
fi
sync_compose_key IMMICH_DB_NAME "immich"
ensure_comment_above "$ROOT/.env" COMPOSE_PROFILES "# Docker Compose reads this project .env automatically."

chmod_private "$ROOT/.env"
chmod_private "$ROOT/auth-service/.env"
chmod_private "$ROOT/docker/stack.env"

# Install a local pre-commit guard so private env files cannot be committed.
if [[ -d "$ROOT/.git/hooks" && -f "$ROOT/.githooks/pre-commit" ]]; then
  cp "$ROOT/.githooks/pre-commit" "$ROOT/.git/hooks/pre-commit"
  chmod +x "$ROOT/.git/hooks/pre-commit"
fi

if [[ "$QUIET" -eq 0 ]]; then
  AUTH_PORT="$(first_nonempty "$(read_env_value "$ROOT/auth-service/.env" PORT)" "3010")"
  cat <<EOF
Private env files are ready. They stay on this machine and are gitignored:
  .env
  auth-service/.env
  docker/stack.env

Default OTP user:
  ${SEED_USERS}

Local auth enroll:
  http://127.0.0.1:${AUTH_PORT}/enroll?token=${ENROLL_TOKEN}

Do not commit those files. Public templates keep empty secret fields:
  .env.example
  auth-service/.env.example
  docker/stack.env.example
EOF
fi
