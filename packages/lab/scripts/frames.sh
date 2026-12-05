#!/usr/bin/env bash
# Every frame (30 per second) of one transition, once per content motion, as contact sheets.
# Needs the lab running (bun run lab) and nix.
# Usage: scripts/frames.sh <out-dir> <name> <scenario> <seek-ms> [frames] [modes]
#   e.g. scripts/frames.sh /tmp/frames peek split-in-motion 4900 40 "snap fade morph"
# Writes <out-dir>/<name>-<mode>.jpg (frame numbers under each frame) and the frames themselves.
# Each frame is one page load in capture mode: seek to <seek-ms> at rest, play n/30 s, stop.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(realpath -m "${1:?out dir}")"
name="${2:?name}"
id="${3:?scenario}"
seek="${4:?seek ms}"
n="${5:-36}"
modes="${6:-snap fade morph}"
url="${LAB_URL:-http://127.0.0.1:7971}"
mkdir -p "$out/frames"
font="$(nix build --no-link --print-out-paths nixpkgs#dejavu_fonts)/share/fonts/truetype/DejaVuSans.ttf"
jobs=()
for mode in $modes; do
  for ((i = 0; i < n; i++)); do
    jobs+=("$mode $(printf %02d "$i") $(((i * 1000 + 15) / 30))")
  done
done
# LD_LIBRARY_PATH is cleared because an inherited one breaks Nix's Chromium (glibc mismatch).
printf '%s\n' "${jobs[@]}" | env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium nixpkgs#imagemagick -c \
  xargs -P 6 -L 1 bash -c '
    f="'"$out"'/frames/'"$name"'-$0-$1.png"
    chromium --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=1 \
      --virtual-time-budget=8000 --window-size=628,628 --screenshot="$f" \
      "'"$url"'/?capture&bare#/simulator?id='"$id"'&seek='"$seek"'&play=$2&content=$0" >/dev/null 2>&1
    magick "$f" -crop 480x480+68+80 +repage "$f"'
env -u LD_LIBRARY_PATH nix shell nixpkgs#imagemagick -c bash -c '
  for mode in '"$modes"'; do
    magick montage "'"$out"'/frames/'"$name"'-$mode-"*.png -resize 200x200 -font "'"$font"'" \
      -pointsize 12 -set label "%t" -tile 8x -geometry +4+4 -background "#e8e8e6" -strip \
      -quality 85 "'"$out"'/'"$name"'-$mode.jpg"
  done'
ls "$out"/"$name"-*.jpg
