#!/usr/bin/env bash
# Round 5: the lab's renders of the refined boards' screens, each next to its board PNG.
# Needs the lab running (bun run lab) and nix. Usage: scripts/r5-shots.sh <out-dir>
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(realpath -m "${1:-/tmp/openshrimp-66}")"
boards="$(realpath ../../docs/design/rounds/png)"
url="${LAB_URL:-http://127.0.0.1:7971}"
mkdir -p "$out"
# page route, board name, width, height (the board's own size at 1x)
pages="r5-sizes R5bSizes 1016 2194
r5-lengths?status=working R5bLenWorking 1016 1278
r5-lengths?status=ask R5bLenAsk 1016 1278
r5-lengths?status=done R5bLenDone 1016 1278
r5-compare R5bCompare 720 1300
r5-outcomes R5bOutcomes 720 1500
r5-mixed R5bMixed 720 1438
r5-moments R5bMoments 720 1500
r5-icons R5bIcons 1016 1100"
# LD_LIBRARY_PATH is cleared because an inherited one breaks Nix's Chromium (glibc mismatch).
env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium nixpkgs#imagemagick -c bash -c '
  while read -r route board w h; do
    chromium --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=2 \
      --virtual-time-budget=4000 --window-size="$w,$h" \
      --screenshot="'"$out"'/$board-lab.png" "'"$url"'/?bare&freeze#/$route" >/dev/null 2>&1
    magick "'"$boards"'/$board.png" "'"$out"'/$board-lab.png" -background "#cfcfcd" -gravity west \
      -splice 24x0 +append -resize 50% -strip -quality 85 "'"$out"'/$board-vs-lab.jpg"
  done <<< "'"$pages"'"'
ls "$out"
