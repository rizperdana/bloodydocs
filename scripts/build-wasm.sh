#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/web/wasm"
OUT_WASM="${OUT_DIR}/bloodydocs.wasm"

mkdir -p "${OUT_DIR}"

if ! command -v blood >/dev/null 2>&1; then
  echo "error: 'blood' compiler not found in PATH."
  echo "Install from https://github.com/anomalyco/blood"
  exit 1
fi

echo "==> Checking & testing Blood core..."
cd "${ROOT_DIR}"
blood check blood-core
blood test blood-core

echo "==> Building freestanding wasm32-unknown-unknown module..."
blood build blood-core \
  --target wasm32-unknown-unknown \
  --emit cdylib \
  --opt 3 \
  -o "${OUT_WASM}"

if command -v wasm-opt >/dev/null 2>&1; then
  echo "==> Running wasm-opt -Oz..."
  wasm-opt -Oz "${OUT_WASM}" -o "${OUT_WASM}"
fi

RAW_BYTES=$(wc -c < "${OUT_WASM}" | tr -d ' ')
GZIP_BYTES=$(gzip -9 -c "${OUT_WASM}" | wc -c | tr -d ' ')
echo "==> Done: ${OUT_WASM}"
echo "    Raw size   : ${RAW_BYTES} bytes"
echo "    Gzipped    : ${GZIP_BYTES} bytes"
