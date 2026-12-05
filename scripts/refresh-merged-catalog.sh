#!/usr/bin/env bash
# Refresh merged-catalog.json from the official Agents catalog and push it if
# it changed. Safe to run on a schedule: it exits quietly when nothing moved.
set -euo pipefail
cd "$(dirname "$0")/.."

RESULT=$(node scripts/build-merged-catalog.mjs)

if git diff --quiet -- merged-catalog.json; then
  exit 0
fi

git add merged-catalog.json
git -c user.name="Paul Brand" -c user.email="terahurts@gmail.com" \
  commit -q -m "merged catalog: refresh from the official catalog"
git push -q origin main

echo "merged catalog refreshed"
echo "$RESULT"
