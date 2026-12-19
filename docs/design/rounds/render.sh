#!/usr/bin/env bash
# Renders every board in boards/ to png/ at 2x. Needs node and nix. Usage: ./render.sh
set -euo pipefail
cd "$(dirname "$0")"
rm -rf html png && mkdir -p html png
node r5-boards.cjs
node r5b-boards.cjs
node r5c-boards.cjs
node r5d-boards.cjs
node cc-boards.cjs
node cc2-boards.cjs
node r6-boards.cjs
node r6r-boards.cjs
node r7-boards.cjs
node r8-boards.cjs
node r9-boards.cjs
node r10-boards.cjs
node r11-boards.cjs
node r12-boards.cjs
node r13-boards.cjs
node flatten.cjs boards html
# LD_LIBRARY_PATH is cleared because an inherited one breaks Nix's Chromium (glibc mismatch).
env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium -c bash -c '
  while read -r n w h; do
    chromium --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=2 --virtual-time-budget=3000 \
      --window-size="$w,$h" --screenshot="$PWD/png/$n.png" "file://$PWD/html/$n.html" >/dev/null 2>&1
  done < html/shots.txt'
echo "$(ls png | wc -l) images in png/"
