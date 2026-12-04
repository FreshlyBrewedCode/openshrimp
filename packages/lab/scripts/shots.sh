#!/usr/bin/env bash
# Screenshots of the lab's board pages at 2x, each next to its board PNG.
# Needs the lab running (bun run lab) and nix. Usage: scripts/shots.sh <out-dir>
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(realpath -m "${1:-/tmp/openshrimp-lab-shots}")"
boards="$(realpath ../../docs/design/rounds/png)"
url="${LAB_URL:-http://127.0.0.1:7971}"
mkdir -p "$out"
# page route, board name, width, height (the board's own size)
pages="r3-elements R3Elements 992 1000
r4-elements R4Elements 992 640
r3-ladder R3Ladder 1340 960
r4-outcome R4Outcome 992 1240
r4-handoff R4Handoff 992 1240
scenarios?id=agents-and-timer Scenarios 1900 1500"
# LD_LIBRARY_PATH is cleared because an inherited one breaks Nix's Chromium (glibc mismatch).
env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium nixpkgs#imagemagick -c bash -c '
  while read -r route board w h; do
    chromium --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=2 \
      --virtual-time-budget=4000 --window-size="$w,$h" \
      --screenshot="'"$out"'/$board-lab.png" "'"$url"'/?bare&freeze#/$route" >/dev/null 2>&1
    if [ -f "'"$boards"'/$board.png" ]; then
      magick "'"$boards"'/$board.png" "'"$out"'/$board-lab.png" -background "#cfcfcd" -splice 0x0 \
        +append -resize 50% -strip -quality 85 "'"$out"'/$board-vs-lab.jpg"
    fi
  done <<< "'"$pages"'"'
ls "$out"
