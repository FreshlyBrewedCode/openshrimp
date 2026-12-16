# Sourced by flash.sh and image.sh in the firmware dev shell. Refuse mixed
# settings before selecting a bootloader or labelling an image for a chip.
case "${CARGO_BUILD_TARGET:-}:${MCU:-}" in
  riscv32imac-esp-espidf:esp32c6) chip_id=13 ;;
  xtensa-esp32s3-espidf:esp32s3) chip_id=9 ;;
  *) echo "Use the firmware shell (nix develop .#c6 or .#s3) with its matching target and MCU" >&2; exit 1 ;;
esac
release_dir="${CARGO_TARGET_DIR:-target}/$CARGO_BUILD_TARGET/release"
