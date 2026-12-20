#!/usr/bin/env bash
# Fail if private env files or filled secrets are tracked or staged.
# Public templates may be committed only when secret fields are empty.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

fail=0

is_secret_path() {
  local path="$1"
  case "$path" in
    .env|.env.local|.env.nas|docker/stack.env|auth-service/.env|auth-service/.env.local|auth-service/.deploy-passwords|auth-service/.deploy-secrets)
      return 0
      ;;
    data/*|auth-service/data/*)
      return 0
      ;;
  esac
  return 1
}

check_paths() {
  local label="$1"
  shift
  local path
  for path in "$@"; do
    [[ -n "$path" ]] || continue
    if is_secret_path "$path"; then
      echo "Refusing to keep private file in git ($label): $path" >&2
      fail=1
    fi
  done
}

mapfile -t tracked < <(git ls-files)
mapfile -t staged < <(git diff --cached --name-only --diff-filter=ACMR)

check_paths tracked "${tracked[@]+"${tracked[@]}"}"
check_paths staged "${staged[@]+"${staged[@]}"}"

# Public templates must not contain filled secrets.
check_template() {
  local file="$1"
  shift
  local key value
  [[ -f "$file" ]] || return 0
  if ! git ls-files --error-unmatch "$file" >/dev/null 2>&1 && ! git diff --cached --name-only | grep -qx "$file"; then
    # Untracked templates are fine; this check is about committed/staged content.
    :
  fi
  for key in "$@"; do
    value="$(grep -E "^${key}=" "$file" | tail -n1 | cut -d= -f2- || true)"
    if [[ -n "$value" && "$value" != "change-me-long-random" && "$value" != "change-me-same-as-pi-DATA_SYNC_SECRET" ]]; then
      echo "Public template $file has a filled $key. Leave secret fields empty." >&2
      fail=1
    fi
  done
}

check_template .env.example JWT_SECRET DATA_SYNC_SECRET NP_NOTIFY_SECRET HA_TOKEN JELLYFIN_API_KEY AUDIOBOOKSHELF_API_KEY IMMICH_API_KEY DECO_PASSWORD ENROLL_TOKEN IMMICH_DB_PASSWORD
check_template auth-service/.env.example JWT_SECRET ENROLL_TOKEN
check_template docker/stack.env.example JWT_SECRET ENROLL_TOKEN IMMICH_DB_PASSWORD HA_TOKEN JELLYFIN_API_KEY AUDIOBOOKSHELF_API_KEY IMMICH_API_KEY DECO_PASSWORD
check_template .env.nas.example JWT_SECRET HA_TOKEN JELLYFIN_API_KEY AUDIOBOOKSHELF_API_KEY IMMICH_API_KEY DECO_PASSWORD

if [[ "$fail" -ne 0 ]]; then
  exit 1
fi

echo "No private env files are tracked or staged."
