#!/usr/bin/env bash
# Build the static site output into dist/ from the app/ sources.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist
mkdir -p dist
cp app/index.html app/app.js app/style.css app/screener.html app/screener.js app/screener.css dist/
cp -r app/data app/lib dist/
files=$(find dist -type f | wc -l | tr -d ' ')
echo "Built dist/ with $files files"
