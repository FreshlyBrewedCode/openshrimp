#!/usr/bin/env bash
# From the dev shell. A static local page with bundled fonts, no hub or lab server.
set -euo pipefail
cd "$(dirname "$0")/../../.."
out=$(realpath -m "${1:?questions.sh <out-dir>}")
mkdir -p "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cargo run -p shrimp-render --bin questions -- "$tmp/core"
bun build packages/lab/src/pages/QuestionGridShots.tsx --format=iife --target=browser \
  --loader .woff2=file --outdir="$tmp"
echo '<!doctype html><meta charset=utf-8><body style="margin:0;background:#444"><div id="shots"></div><script src="QuestionGridShots.js"></script>' > "$tmp/shots.html"
env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium nixpkgs#imagemagick -c bash -eu -c '
  magick montage "$1"/core/*.png -tile 4x3 -geometry +8+8 -background "#444" -strip "$2/questions-core.png"
  chromium --headless --disable-background-networking --no-first-run --no-default-browser-check \
    --user-data-dir="$1/profile" --hide-scrollbars --force-device-scale-factor=1 \
    --window-size=1984,1488 --virtual-time-budget=4000 \
    --screenshot="$2/questions-lab.png" "file://$1/shots.html"
  test "$(magick "$2/questions-lab.png" -format %k info:)" -gt 100
' -- "$tmp" "$out"
