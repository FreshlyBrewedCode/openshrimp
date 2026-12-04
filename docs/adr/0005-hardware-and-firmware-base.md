# 0005: ESP32-S3 as the main target, C6 for bring-up; ESP-IDF under Rust

- Status: proposed (2026-12-04); the firmware base is confirmed or changed by the C6 spike

## Context

The first board is a Waveshare ESP32-C6-Touch-AMOLED-2.16. Its sibling, the
ESP32-S3-Touch-AMOLED-2.16, has the same panel, case, audio and sensors at about the same price,
with 8 MB PSRAM, two cores at 240 MHz and supported wake word. The C6's extras (Wi-Fi 6,
Thread/Zigbee, low-power core) matter little here; a hub talking to Home Assistant covers the
smart-home side. See the hardware table in [architecture.md](../architecture.md#hardware).

For Rust: no_std `esp-hal` 1.0 stabilizes only init, GPIO and UART; radio, coexistence, I2S and
QSPI are still behind `unstable`. The std route (`esp-idf-svc` on ESP-IDF) brings mature
Wi-Fi/BLE/I2S/display drivers, but its maintenance activity looked low in late 2026.

## Decision

- **The S3 board is the main target** (ordered, arrives mid-December 2026). The C6 is for
  bring-up now and a "does it still run" stretch goal later. Nothing is designed around the C6's
  limits beyond band rendering, which both chips share.
- **Firmware base: ESP-IDF via `esp-idf-svc`**, with the Rust core (`no_std + alloc`) on top.
  The C6 bring-up spike checks that `esp-idf-svc` is healthy; if it isn't, we switch to `esp-hal`.

## Consequences

- Two Rust targets: `riscv32imac-esp-espidf` (C6, stock toolchain) and Xtensa (S3, `espup`).
  The Nix flake has to provide both.
- Push-to-talk first; wake word can be tried on the S3 later.
