#!/usr/bin/env bash
# Refresh merged-catalog.json from the official Agents catalog and push it if
# it changed. Safe to run on a schedule: it exits quietly when nothing moved.
set -euo pipefail
cd "$(dirname "$0")/.."

node scripts/build-merged-catalog.mjs

if git diff --quiet -- merged-catalog.json; then
  echo "merged catalog unchanged"
  exit 0
fi

git add merged-catalog.json
git -c user.name="Paul Brand" -c user.email="terahurts@gmail.com" \
  commit -m "merged catalog: refresh from the official catalog"
git push origin main
