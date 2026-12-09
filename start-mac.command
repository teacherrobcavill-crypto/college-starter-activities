#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
echo "=================================================="
echo "  College Starter Activities (Self-Contained)"
echo "=================================================="
if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 22+ is required. Install from https://nodejs.org/"
  echo "Tip: For zero-install GUI testing, double-click index.html."
  exit 1
fi
echo "Opening http://localhost:3000/ ..."
open "http://localhost:3000/" 2>/dev/null || true
node server.mjs
