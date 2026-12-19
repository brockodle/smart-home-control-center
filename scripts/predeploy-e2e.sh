#!/usr/bin/env bash
# Run Playwright before a deploy or public publish. Failure stops the deploy.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ "${SKIP_E2E:-0}" == "1" ]]; then
  echo "==> SKIP_E2E=1 — skipping Playwright pre-deploy checks"
  exit 0
fi

if [[ ! -d node_modules/@playwright/test ]]; then
  echo "==> installing Playwright test runner"
  npm install
fi

if [[ "${CI:-}" == "true" ]]; then
  npx playwright install --with-deps chromium
fi

echo "==> Playwright pre-deploy checks"
npx playwright test
echo "==> Playwright pre-deploy checks passed"
