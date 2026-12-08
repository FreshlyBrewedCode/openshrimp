#!/usr/bin/env bash
# The content morph: frames of three moves drawn by the core (strips, bilinear) under the lab's
# frames of the same moments (capture mode, content motion morph), one strip per move.
# Needs the lab running (bun run lab, 127.0.0.1:7971) and nix.
# Usage: crates/shrimp-render/scripts/morph-vs-lab.sh <out-dir> [--nearest|--crisp|--snap]
# Writes <out-dir>/<move>.png (lab above, core below, ms into the move over each column) and
# <out-dir>/morph-vs-lab.jpg (all moves). The moves (scenario, scene before, scene time, ms):
#   split-settles     split-in-motion 7 → 8 at 19 s (three thirds fold into a split)
#   accordion-opens   accordion-in-motion 4 → 5 at 3 s (four quarters into an accordion)
#   peek-rises        split-in-motion 0 → 1 at 3 s, then
#   peek-settles      split-in-motion 1 → 2 at 5 s (the peek settles into a split)
# The lab is shot seeking 10 ms before the scene changes and playing on in 10 ms steps, so its
# move starts on a step; the core draws the same ms of the same move.
set -euo pipefail
cd "$(dirname "$0")/../../.."
out="$(realpath -m "${1:?out dir}")"
flag="${2:-}"
url="${LAB_URL:-http://127.0.0.1:7971}"
mkdir -p "$out/core" "$out/lab"
moves=(
  "split-settles split-in-motion 7 19000 960"
  "accordion-opens accordion-in-motion 4 3000 1080"
  "peek-rises split-in-motion 0 3000 960"
  "peek-settles split-in-motion 1 5000 960"
)
times() { # nine moments from rest to rest
  local ms=$1
  for i in 0 1 2 3 4 5 6 7 8; do printf '%s ' $(((ms * i + 4) / 8)); done
}
export -f times
jobs=()
for m in "${moves[@]}"; do
  read -r name id i at ms <<<"$m"
  ts="$(times "$ms")"
  cargo run --quiet --release -p shrimp-render -- "$id" --move "$i" "$(tr ' ' ',' <<<"${ts% }")" \
    --out "$out/core" ${flag:+"$flag"} >/dev/null
  for t in $ts; do jobs+=("$name $id $i $((at - 10)) $((t + 10)) $t"); done
done
font="$(nix build --no-link --print-out-paths nixpkgs#dejavu_fonts)/share/fonts/truetype/DejaVuSans.ttf"
# LD_LIBRARY_PATH is cleared because an inherited one breaks Nix's Chromium (glibc mismatch).
printf '%s\n' "${jobs[@]}" | env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium nixpkgs#imagemagick -c \
  xargs -P 6 -L 1 bash -c '
    f="'"$out"'/lab/$1-$2-m$5.png"
    chromium --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=1 \
      --virtual-time-budget=8000 --window-size=628,628 --screenshot="$f" \
      "'"$url"'/?capture&bare#/simulator?id=$1&seek=$3&play=$4&content=morph" >/dev/null 2>&1
    magick "$f" -crop 480x480+68+80 +repage "$f"'
env -u LD_LIBRARY_PATH nix shell nixpkgs#imagemagick -c bash -c '
  set -e
  for m in "$@"; do
    read -r name id i at ms <<<"$m"
    labs=(); cores=()
    for t in $(times "$ms"); do
      labs+=("'"$out"'/lab/$id-$i-m$t.png"); cores+=("'"$out"'/core/$id-$i-m$t.png")
    done
    tmp="$(mktemp -d)"
    magick montage "${labs[@]}" -tile x1 -geometry 240x240+3+3 -background "#cfcfcd" "$tmp/lab.png"
    magick montage "${cores[@]}" -tile x1 -geometry 240x240+3+3 -background "#cfcfcd" "$tmp/core.png"
    magick "$tmp/lab.png" -background "#e8e8e6" -gravity northwest -splice 0x26 -font "'"$font"'" \
      -pointsize 15 -fill "#333" -annotate +8+5 "lab: $name ($id $i→$((i + 1)), $ms ms; frames at 0, 1/8 … 8/8)" "$tmp/lab.png"
    magick "$tmp/core.png" -background "#e8e8e6" -gravity northwest -splice 0x26 -font "'"$font"'" \
      -pointsize 15 -fill "#333" -annotate +8+5 "core: strips, '"${flag:-bilinear}"'" "$tmp/core.png"
    magick "$tmp/lab.png" "$tmp/core.png" -append "'"$out"'/$name.png"
    rm -r "$tmp"
  done
  magick $(for m in "$@"; do read -r name _ <<<"$m"; echo "'"$out"'/$name.png"; done) \
    -background "#bdbdbb" -splice 0x10 -append -strip -quality 88 "'"$out"'/morph-vs-lab.jpg"
' _ "${moves[@]}"
ls "$out"/*.png "$out"/morph-vs-lab.jpg
