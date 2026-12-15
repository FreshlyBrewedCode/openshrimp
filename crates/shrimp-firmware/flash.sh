#!/usr/bin/env bash
# Flash the release build (the bootloader with rollback, the two-slot table, the app into ota_0,
# otadata erased: ADR 0015) and capture a redacted serial log. Inside `nix develop`, from this
# directory, with the secrets loaded (the SSID is needed to redact it):
#   ./with-env.sh ./flash.sh PORT [seconds] [logfile]     flash, then log for `seconds` (60)
#   ./with-env.sh ./flash.sh --monitor PORT [seconds] [logfile]   log only (resets the board)
#   ./with-env.sh ./flash.sh --send COMMAND PORT [seconds] [logfile]
#       send a serial command and log for `seconds` (no reset): forget-hub, key, status,
#       "press top|middle|bottom [long]", "wifi-drop <seconds>", "tune k=v …", bench,
#       setup-status, wifi-scan. Never a `setup` line: it carries the Wi-Fi password, and a
#       command here is an argument (the process list); `openshrimp device setup` sends it.
# A build without with-env.sh has no Wi-Fi in it (the default): the board reads NVS, or shows
# "Set me up over USB". with-env.sh's values are for the migration build (docs/agents/firmware.md).
# Logs go to logs/ (git-ignored) unless a path is given. At the end it prints the
# `openshrimp device add <name> <key>` line for the board's key (name: $OPENSHRIMP_DEVICE_NAME,
# default desk); the log keeps only the key's fingerprint.
set -euo pipefail
monitor_only=0
send=
if [ "${1:-}" = "--monitor" ]; then monitor_only=1; shift; fi
if [ "${1:-}" = "--send" ]; then monitor_only=1; send=$2; shift 2; fi
case "$send" in
  "setup "*) echo "flash.sh: never send a setup line from here (the password would be an argument): openshrimp device setup" >&2; exit 1 ;;
esac
port=$1; secs=${2:-60}; log=${3:-logs/monitor-$(date +%Y%m%d-%H%M%S).log}
mkdir -p "$(dirname "$log")"
source "$(dirname "$0")/target.sh"
out=$release_dir
if [ "$monitor_only" = 0 ]; then
  cfg=$(ls -t "$out"/build/esp-idf-sys/*/out/sdkconfig | head -1)
  bl="$(dirname "$cfg")/build/bootloader/bootloader.bin"
  grep -Fxq "CONFIG_IDF_TARGET=\"$MCU\"" "$cfg" && grep -Fxq CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y "$cfg" || {
    echo "flash.sh: wrong chip or rollback disabled in $cfg" >&2
    exit 1
  }
  # Never flash anything that burns eFuses: secure boot and flash encryption must be off.
  # (Exact options: the *_SUPPORTED and *_PREFERRED lines only say what the chip could do.)
  if grep -E '^CONFIG_(BOOTLOADER_APP_ANTI_ROLLBACK|SECURE_BOOT|SECURE_FLASH_ENC_ENABLED|SECURE_SIGNED_APPS_NO_SECURE_BOOT|SECURE_SIGNED_ON_BOOT|SECURE_SIGNED_ON_UPDATE|SECURE_DISABLE_ROM_DL_MODE|SECURE_ENABLE_SECURE_ROM_DL_MODE|SECURE_BOOT_ALLOW_JTAG)=y' "$cfg"; then
    echo "flash.sh: $cfg turns on secure boot or flash encryption; refusing to flash" >&2
    exit 1
  fi
  # This port may have changed boards. Detect independently before writing.
  info=$(espflash board-info --port "$port" --non-interactive 2>&1)
  if ! grep -Eiq "^Chip type:[[:space:]]+$MCU([[:space:]]|$)" <<<"$info"; then
    echo "flash.sh: expected $MCU on $port, refusing to flash" >&2
    exit 1
  fi
  # Two update slots (ADR 0015): the app goes into ota_0 and otadata is erased, or the
  # bootloader would keep booting the slot an update over the air chose last.
  espflash flash --chip "$MCU" --port "$port" --non-interactive --bootloader "$bl" --partition-table partitions.csv \
    --erase-parts otadata "$out/shrimp-firmware" 2>&1 | sed -E 's/([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}/<mac>/g'
  [ "${PIPESTATUS[0]}" = 0 ] || { echo "flash.sh: espflash failed" >&2; exit 1; }
  sleep 2
fi
if [ -n "$send" ]; then
  timeout "$((secs + 5))" python3 "$(dirname "$0")/serial.py" "$port" "$secs" "$send" > "$log" 2>&1 || true
else
  timeout "$secs" espflash monitor --port "$port" --non-interactive > "$log" 2>&1 || true
fi
# The board prints its public key once per boot (`KEY|<key>|fingerprint=<fp>`): print the
# command that pairs it with a hub, then keep only the fingerprint in the log.
key=$(grep -aoE 'KEY\|[A-Za-z0-9_-]{43}\|' "$log" | tail -1 | cut -d'|' -f2 || true)
sed -i -E 's/KEY\|[A-Za-z0-9_-]{43}\|/KEY|<key>|/g' "$log"
# espflash and ESP-IDF print the chip's MAC address, and the station logs its IP address and the
# network name: redact all three, so logs can be shared.
sed -i -E 's/\x1b\[[0-9;]*m//g; s/([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}/<mac>/g; s/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/<ip>/g' "$log"
# Setup's replies carry network names in hex (`SETUP|status|…|ssid=…`, `SETUP|ap|ssid=…`), and
# ESP-IDF's station names the network it joined: redacted whether or not the build knows it.
sed -i -E 's/(\|ssid=)[0-9a-fA-F]*/\1<ssid>/g; s/(connected with )[^,]*/\1<ssid>/g' "$log"
if [ -n "${OPENSHRIMP_WIFI_SSID:-}" ]; then
  python3 -c 'import os,sys; p=sys.argv[1]; s=open(p,errors="replace").read(); open(p,"w").write(s.replace(os.environ["OPENSHRIMP_WIFI_SSID"],"<ssid>"))' "$log"
fi
echo "log: $log"
if [ -n "$key" ]; then
  fp=$(grep -aoE 'KEY\|<key>\|fingerprint=[0-9a-f-]{14}' "$log" | tail -1 | sed 's/.*=//')
  echo "board key (fingerprint $fp); pair it with your hub:"
  echo "  openshrimp device add ${OPENSHRIMP_DEVICE_NAME:-desk} $key"
  echo "  (from the repo: nix develop -c bun run hub device add ${OPENSHRIMP_DEVICE_NAME:-desk} $key)"
else
  echo "no KEY| line in the log (the board prints it once per boot; send 'key' on the serial port)"
fi
