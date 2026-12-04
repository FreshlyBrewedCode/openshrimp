#!/usr/bin/env bash
# Flash the release build and capture the serial log. Usage (inside `nix develop`):
#   ./flash.sh PORT [seconds] [logfile]
set -euo pipefail
port=$1; secs=${2:-60}; log=${3:-monitor.log}
elf=target/riscv32imac-esp-espidf/release/c6-bringup
bl=$(ls target/riscv32imac-esp-espidf/release/build/esp-idf-sys/*/out/build/bootloader/bootloader.bin | head -1)
espflash flash --port "$port" --non-interactive --bootloader "$bl" --partition-table partitions.csv "$elf"
sleep 2
timeout "$secs" espflash monitor --port "$port" --non-interactive > "$log" 2>&1 || true
# espflash and ESP-IDF print the chip's MAC address: drop those lines so logs can be shared.
sed -i -E 's/\x1b\[[0-9;]*m//g; /([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}/d' "$log"
