#!/usr/bin/env bash
# The core's renders next to the lab's screenshots of the same scenes, per scenario.
# Needs the lab running (bun run lab, 127.0.0.1:7971) and nix.
# Usage: crates/shrimp-render/scripts/core-vs-lab.sh <out-dir> [scenario...] (default: all)
# Writes <out-dir>/core/ and <out-dir>/lab/ (480 x 480 each), <out-dir>/<scenario>-<i>.png (lab
# left, core right) and <out-dir>/<scenario>.jpg (all of a scenario's pairs).
# The lab can only show a scenario at rest at a time, so of several scenes at the same time
# (steps that happen together) only the last is compared.
set -euo pipefail
cd "$(dirname "$0")/../../.."
out="$(realpath -m "${1:?out dir}")"
shift
ids=("${@:-all}")
url="${LAB_URL:-http://127.0.0.1:7971}"
mkdir -p "$out/core" "$out/lab"
cargo run --quiet --release -p shrimp-render -- "${ids[@]}" --out "$out/core" >/dev/null
# "<id> <scene> <at>", keeping the last scene of each (id, at).
cargo run --quiet --release -p shrimp-render -- "${ids[@]}" --list |
  awk '{ last[$1" "$3] = $0; order[$1" "$3] = NR } END { for (k in last) print order[k], last[k] }' |
  sort -n | cut -d" " -f2- >"$out/scenes.txt"
font="$(nix build --no-link --print-out-paths nixpkgs#dejavu_fonts)/share/fonts/truetype/DejaVuSans.ttf"
# LD_LIBRARY_PATH is cleared because an inherited one breaks Nix's Chromium (glibc mismatch).
env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium nixpkgs#imagemagick -c \
  xargs -P 6 -L 1 bash -c '
    lab="'"$out"'/lab/$0-$1.png"
    chromium --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=1 \
      --virtual-time-budget=8000 --window-size=628,628 --screenshot="$lab" \
      "'"$url"'/?capture&bare#/simulator?id=$0&seek=$2&play=0&content=morph" >/dev/null 2>&1
    magick "$lab" -crop 480x480+68+80 +repage "$lab"
    cap() { magick "$1" -background "#e8e8e6" -gravity north -splice 0x30 -font "'"$font"'" \
      -pointsize 16 -fill "#333" -annotate +0+7 "$2" "$3"; }
    tmp="$(mktemp -d)"
    cap "$lab" "lab: $0 #$1 at $2 ms" "$tmp/a.png"
    cap "'"$out"'/core/$0-$1.png" "core: strips, bilinear" "$tmp/b.png"
    magick "$tmp/a.png" -size 12x510 xc:"#e8e8e6" "$tmp/b.png" +append "'"$out"'/$0-$1.png"
    rm -r "$tmp"' <"$out/scenes.txt"
env -u LD_LIBRARY_PATH nix shell nixpkgs#imagemagick -c bash -c '
  for id in $(cut -d" " -f1 "'"$out"'/scenes.txt" | uniq); do
    files=$(awk -v id="$id" "\$1 == id { print \"'"$out"'/\" \$1 \"-\" \$2 \".png\" }" "'"$out"'/scenes.txt")
    magick montage $files -font "'"$font"'" -tile 2x -geometry +8+8 -background "#cfcfcd" -strip -quality 88 \
      "'"$out"'/$id.jpg"
  done'
ls "$out"/*.jpg
