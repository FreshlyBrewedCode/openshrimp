#!/usr/bin/env bash
# Screenshot check for jumps where a move starts and ends: the rest frame, the first frames of
# the move, its last frames and the rest frame after, rendered in capture mode and compared
# pair by pair. Needs the lab running (bun run lab) and nix.
# Usage: scripts/jumps.sh <out-dir> <name> <scenario> <at-ms> [move-ms] [mode] [frames]
#   e.g. scripts/jumps.sh /tmp/jumps outcomes-4s outcomes 4000 960 morph
# <at-ms> is when the scene changes (a step's time), <move-ms> the move's length (960, the
# accordion 1080). For each neighbouring pair it finds the vertical shift (-16…16 px) that
# lines the two up best; at the slow ends of the eased move nothing moves more than a pixel
# or two per frame, so a shift of 3 px or more is flagged as a jump (exit status 1).
# Writes <out-dir>/<name>.jpg: the frames with reference lines every 40 px, and under each
# the difference from the frame before (white where they differ).
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(realpath -m "${1:?out dir}")"
name="${2:?name}"
id="${3:?scenario}"
at="${4:?at ms}"
ms="${5:-960}"
mode="${6:-morph}"
n="${7:-4}"
url="${LAB_URL:-http://127.0.0.1:7971}"
dir="$out/$name"
mkdir -p "$dir"
font="$(nix build --no-link --print-out-paths nixpkgs#dejavu_fonts)/share/fonts/truetype/DejaVuSans.ttf"
seek=$((at - 1))
# label play-ms: the rest frame before, n frames into the move, n before its end, rest after.
jobs=("a0-rest $(printf %s 0)")
for ((i = 0; i < n; i++)); do jobs+=("a$((i + 1)) $((1 + (i * 1000 + 15) / 30))"); done
for ((i = n; i >= 1; i--)); do jobs+=("b$((n - i + 1)) $((1 + ms - (i * 1000 + 15) / 30))"); done
jobs+=("b$((n + 1))-rest $((ms + 2))")
printf '%s\n' "${jobs[@]}" | env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium nixpkgs#imagemagick -c \
  xargs -P 6 -L 1 bash -c '
    f="'"$dir"'/$0.png"
    chromium --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=1 \
      --virtual-time-budget=8000 --window-size=628,628 --screenshot="$f" \
      "'"$url"'/?capture&bare#/simulator?id='"$id"'&seek='"$seek"'&play=$1&content='"$mode"'" >/dev/null 2>&1
    magick "$f" -crop 480x480+68+80 +repage "$f"'
labels=()
for j in "${jobs[@]}"; do labels+=("${j%% *}"); done
env -u LD_LIBRARY_PATH nix shell nixpkgs#imagemagick -c bash -c '
  dir="'"$dir"'"; font="'"$font"'"; jump=0
  set -- '"${labels[*]}"'
  prev=""
  tiles=()
  # The best vertical shift between two frames: the roll of b that differs least from a.
  best_shift() {
    # Start from no shift; another wins only by a clear margin (two black frames tie).
    local best=0 bestv="" dy v
    for dy in 0 $(seq -16 -1) $(seq 1 16); do
      v=$(magick "$1" \( "$2" -roll "$(printf "+0%+d" "$dy")" \) -gravity center -crop 440x400+0+0 +repage \
        -compose difference -composite -colorspace gray -format "%[fx:mean]" info:)
      if [ -z "$bestv" ] || awk "BEGIN{exit !($v < $bestv - 1e-4)}"; then best=$dy; bestv=$v; fi
    done
    echo "$best"
  }
  for l in "$@"; do
    f="$dir/$l.png"
    lined="$dir/$l-lined.png"
    draws=()
    for y in $(seq 40 40 440); do draws+=(-draw "line 0,$y 480,$y"); done
    magick "$f" -stroke "#ff2d55" -strokewidth 1 "${draws[@]}" "$lined"
    # The two ends of the move are compared within themselves, not across the gap.
    if [ "${prev:0:1}" != "${l:0:1}" ]; then prev=""; fi
    if [ -n "$prev" ]; then
      s=$(best_shift "$dir/$prev.png" "$f")
      flag=""
      if [ "${s#-}" -ge 3 ]; then flag=" JUMP"; jump=1; fi
      echo "$prev -> $l: shift ${s} px${flag}"
      magick "$dir/$prev.png" "$f" -compose difference -composite -colorspace gray \
        -threshold 6% "$dir/$l-diff.png"
      label="$l  shift ${s}px${flag}"
    else
      magick -size 480x480 xc:black "$dir/$l-diff.png"
      label="$l"
    fi
    magick "$lined" "$dir/$l-diff.png" -append -resize 240x "$dir/$l-tile.png"
    tiles+=(-label "$label" "$dir/$l-tile.png")
    prev="$l"
  done
  magick montage "${tiles[@]}" -font "$font" -pointsize 11 -tile "${#}x" -geometry +4+4 \
    -background "#e8e8e6" -strip -quality 85 "'"$out/$name"'.jpg"
  echo "'"$out/$name"'.jpg"
  exit $jump'
