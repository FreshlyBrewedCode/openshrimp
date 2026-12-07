#!/usr/bin/env bash
# Frame strips of the simulator's motion, each next to the matching motion-board frames.
# Needs the lab running (bun run lab) and nix. Usage: scripts/motion.sh <out-dir>
# CONTENT=snap|fade|morph picks the content motion (default: the simulator's default).
# Each frame is one page load in capture mode (`?capture`): the simulator seeks to a scenario
# time at rest, plays a given number of ms in 10 ms steps and stops, so frames are exact.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(realpath -m "${1:-/tmp/openshrimp-lab-motion}")"
boards="$(realpath ../../docs/design/rounds/png)"
url="${LAB_URL:-http://127.0.0.1:7971}"
mkdir -p "$out/frames"
font="$(nix build --no-link --print-out-paths nixpkgs#dejavu_fonts)/share/fonts/truetype/DejaVuSans.ttf"
# name, scenario, seek (ms), play offsets (ms), board frames to compare with
motions="peek split-in-motion 2950 0,200,400,650,1100,2100,2350,2600,3100 R2Motion-frame1,R2Motion-frame2,R2Motion-frame3
thirds split-in-motion 13950 0,150,300,450,650,1100 R2Motion-frame3,R2Motion-frame5
accordion accordion-in-motion 2950 0,300,550,800,1300,2800,3050,3300,3800 R3Motion-frame1,R3Motion-frame2,R3Motion-frame5
focus accordion-in-motion 7950 0,200,400,600,800,1300 R3Motion-frame2,R3Motion-frame3
dismiss split-in-motion 18950 0,250,500,750,1200,3600,3850,4100,4600 R2Motion-frame5,R2Motion-frame3,R2Motion-frame1"
# LD_LIBRARY_PATH is cleared because an inherited one breaks Nix's Chromium (glibc mismatch).
env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium nixpkgs#imagemagick -c bash -c '
  set -euo pipefail
  out="'"$out"'"
  while read -r name id seek offsets refs; do
    frames=()
    for play in ${offsets//,/ }; do
      f="$out/frames/$name-$play.png"
      chromium --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=1 \
        --virtual-time-budget=8000 --window-size=628,628 --screenshot="$f" \
        "'"$url"'/?capture&bare#/simulator?id=$id&seek=$seek&play=$play${CONTENT:+&content=$CONTENT}" >/dev/null 2>&1
      # The device without the page margin, labelled with its time in the transition.
      magick "$f" -crop 566x580+24+24 +repage -resize 50% \
        -gravity south -background "#e8e8e6" -splice 0x22 \
        -font "'"$font"'" -fill "#4a4a4a" -pointsize 13 -annotate +0+4 "+${play} ms" "$f"
      frames+=("$f")
    done
    magick "${frames[@]}" -background "#e8e8e6" -bordercolor "#e8e8e6" -border 6 +append \
      -strip -quality 82 "$out/$name.jpg"
    # The board frames, cropped to the device, at the same height, above the strip.
    boardframes=()
    for r in ${refs//,/ }; do
      magick "'"$boards"'/$r.png" -crop 940x940+170+385 +repage -resize 290x290 \
        -bordercolor "#e8e8e6" -border 6 "$out/frames/board-$r.png"
      boardframes+=("$out/frames/board-$r.png")
    done
    magick \( "${boardframes[@]}" +append \) "$out/$name.jpg" -background "#e8e8e6" \
      -gravity west -append -strip -quality 82 "$out/$name-vs-boards.jpg"
  done <<< "'"$motions"'"'
ls "$out"
