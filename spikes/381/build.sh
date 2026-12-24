#!/usr/bin/env bash
# Run from the S3 firmware shell. Only build, never flash or enroll a device.
set -euo pipefail
test "${MCU:-}" = esp32s3 || { echo 'Use nix develop .#s3 in crates/shrimp-firmware' >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
work="$root/.local/spike-381"
mkdir -p "$work"
archive="$work/microlink.tar.gz"
if [[ ! -f $archive ]]; then
    curl -fsSL https://codeload.github.com/CamM2325/microlink/tar.gz/refs/tags/v2.3.0 -o "$archive.part"
    mv "$archive.part" "$archive"
fi
echo "d120dc5a1d03e790c1eea3ecd8eed7ae259f209c7f7180098a1564ba62150913  $archive" | sha256sum -c -
tar -xf "$archive" -C "$work" microlink-2.3.0/components/microlink
python3 "$here/request-tag.py" "$work/microlink-2.3.0/components/microlink/src/ml_coord.c"
cat >"$work/components.toml" <<CONFIG
[[extra_components]]
remote_component = { name = "espressif/esp_websocket_client", version = "^1.4" }
[[extra_components]]
component_dirs = ["$work/microlink-2.3.0/components/microlink", "$here/probe"]
CONFIG
# Keep the normal build intact. Use a fresh copy, even if a previous build failed.
cd "$root"
snapshot=$(mktemp -d .local/spike-381/source.XXXXXX)
trap 'rm -rf -- "$root/$snapshot"' EXIT
git ls-files -z crates Cargo.toml Cargo.lock packages/schema/tokens.json packages/schema/glyphs.json |
    tar --null -T - -cf - | tar -xf - -C "$snapshot"
git apply --no-index --directory="$snapshot" "$here/firmware.patch"
cd "$root/$snapshot/crates/shrimp-firmware"
export CARGO_TARGET_DIR="$work/target"
export ESP_IDF_SYS_EXTRA_COMPONENTS_FILE="$work/components.toml"
export ESP_IDF_SDKCONFIG_DEFAULTS="sdkconfig.defaults;$here/ml.defaults"
export SHRIMP_RELEASE=1
cargo build --release --no-default-features --locked
python3 stack-check.py "$CARGO_TARGET_DIR/$CARGO_BUILD_TARGET/release/shrimp-firmware"
./image.sh "$work/probe-s3.bin"
