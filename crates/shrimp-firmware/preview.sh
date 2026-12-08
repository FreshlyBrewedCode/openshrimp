#!/usr/bin/env bash
# Show an image (PNG or JPEG) full screen on the board's panel, sent over the USB serial console:
# a design tool, nothing to do with the hub. From the repo root's dev shell (stable Rust;
# not this directory's firmware shell):
#   nix develop -c crates/shrimp-firmware/preview.sh PORT IMAGE [--crop x,y,w,h] [--log]
#   nix develop -c crates/shrimp-firmware/preview.sh PORT off      end it (or press any button)
# `--crop` cuts one device screen out of a larger board (the file's pixels); the picture is
# scaled to fit 480 x 480 and letterboxed in black. `--out FILE.png` also writes what the panel
# will show. Without a board: `cargo run --release -p shrimp-render --bin shrimp-preview --
# IMAGE --out FILE.png`. One agent at a time on the port; this does not reset the board.
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,10p' "$0" >&2; exit 2; }
port=$1; shift
root=$(cd "$(dirname "$0")/../.." && pwd)
exec cargo run -q --release --manifest-path "$root/Cargo.toml" -p shrimp-render --bin shrimp-preview -- "$@" --port "$port"
