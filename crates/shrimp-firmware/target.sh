# Sourced by flash.sh and image.sh in the firmware dev shell. Refuse mixed
# settings before selecting a bootloader or labelling an image for a chip.
case "${CARGO_BUILD_TARGET:-}:${MCU:-}" in
  riscv32imac-esp-espidf:esp32c6) chip_id=13 ;;
  xtensa-esp32s3-espidf:esp32s3) chip_id=9 ;;
  *) echo "Use the firmware shell (nix develop .#c6 or .#s3) with its matching target and MCU" >&2; exit 1 ;;
esac
release_dir="${CARGO_TARGET_DIR:-target}/$CARGO_BUILD_TARGET/release"

# Both USB and OTA must check the generated settings. Also selects the
# matching sdkconfig for flash.sh to find the bootloader beside it.
check_firmware_config() {
  local candidate
  cfg=
  for candidate in "$release_dir"/build/esp-idf-sys/*/out/sdkconfig; do
    if [ -f "$candidate" ] && { [ -z "$cfg" ] || [ "$candidate" -nt "$cfg" ]; }; then
      cfg=$candidate
    fi
  done
  if [ -z "$cfg" ] || [ ! -r "$cfg" ]; then
    echo "${0##*/}: no readable sdkconfig for $MCU in $release_dir" >&2
    exit 1
  fi
  grep -Fxq "CONFIG_IDF_TARGET=\"$MCU\"" "$cfg" && grep -Fxq CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y "$cfg" || {
    echo "${0##*/}: wrong chip or rollback disabled in $cfg" >&2
    exit 1
  }
  # Never flash anything that burns eFuses: secure boot and flash encryption must be off.
  # (Exact options: the *_SUPPORTED and *_PREFERRED lines only say what the chip could do.)
  if grep -E '^CONFIG_(BOOTLOADER_APP_ANTI_ROLLBACK|SECURE_BOOT|SECURE_FLASH_ENC_ENABLED|SECURE_SIGNED_APPS_NO_SECURE_BOOT|SECURE_SIGNED_ON_BOOT|SECURE_SIGNED_ON_UPDATE|SECURE_DISABLE_ROM_DL_MODE|SECURE_ENABLE_SECURE_ROM_DL_MODE|SECURE_BOOT_ALLOW_JTAG)=y' "$cfg"; then
    echo "${0##*/}: $cfg enables anti-rollback, secure boot or flash encryption; refusing this build" >&2
    exit 1
  fi
}
