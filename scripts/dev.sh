#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-4173}"

echo "BloodyDocs Studio running at http://localhost:${PORT}"
echo "Serving ${ROOT_DIR}/web (Ctrl+C to stop)"

if command -v python3 >/dev/null 2>&1; then
  python3 -m http.server "${PORT}" --directory "${ROOT_DIR}/web"
elif command -v npx >/dev/null 2>&1; then
  npx --yes serve -l "${PORT}" "${ROOT_DIR}/web"
else
  echo "Install python3 or Node.js to run the local dev server."
  exit 1
fi
