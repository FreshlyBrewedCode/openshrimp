# 0005: ESP32-S3 as the main target, C6 for bring-up; ESP-IDF under Rust

- Status: accepted (2026-12-04), confirmed by the C6 bring-up spike
  ([#9](https://github.com/FreshlyBrewedCode/openshrimp/issues/9)). Still open: the Wi-Fi /
  WebSocket numbers, which move to wave 2 on the S3.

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

## What the spike found (C6)

- `esp-idf-svc` 0.54 / `esp-idf-hal` 0.48 / `esp-idf-sys` 0.39 (released November 2026) build and
  run against ESP-IDF v5.5.2 from Nix. The raw bindings cover `esp_lcd`, so the panel needs no C
  component; the WebSocket client is one ESP-IDF component pulled in from `Cargo.toml`. No reason
  to switch to `esp-hal`.
- The panel (CO5300, 480×480, QSPI at 40 MHz) shows our band renderer's picture, confirmed by a
  photo. A full frame takes 24.3 ms (41 fps), and the wire, not rendering, sets the pace.
  32-line bands (60 KB for two buffers) are the sweet spot without PSRAM.
- Free heap with two 60-line band buffers, Wi-Fi started and the WebSocket client running:
  about 158 KB of 345 KB.
- Board facts that cost time: the panel's chip select is **GPIO 15**, even though Waveshare's
  ESP-IDF demo has a stale define saying 5. The panel has no reset line (power-cycle the PMIC's
  ALDO3), and the radio is 2.4 GHz only. Details:
  [docs/agents/firmware.md](../agents/firmware.md).
- Not measured on the C6: the WebSocket link (no reachable 2.4 GHz network and test server
  during the spike) and QSPI at 80 MHz (needs eyes on the screen).

## Consequences

- Two Rust targets: `riscv32imac-esp-espidf` (C6) and Xtensa (S3, `espup`). The Nix flake has to
  provide both. The C6 target is tier 3 and needs a **pinned nightly** with `-Zbuild-std`:
  `nightly-2026-11-25` can't build std for `espidf` (a libc change), and `nightly-2026-09-25`
  works. Bump the pin deliberately.
- Wave 2 on the S3 starts by measuring the WebSocket link (heap with the socket open, message to
  redraw, reconnect, frame pacing under traffic) and 80 MHz QSPI.
- A board bring-up boots with an unmistakable test pattern and waits for a human to confirm it:
  a write-only display gives no feedback in the log.
- Push-to-talk first; wake word can be tried on the S3 later.

## Amendment 1 (2026-12-07): the C6 is the first desk device

- The spikes showed more headroom than this ADR assumed: a full frame in 24.3 ms (#9), and a
  two-pane morph at p50 33.0 ms with the WebSocket link up (#22). So **native rendering starts on
  the C6 now**, end to end (Rust core, protocol client, buttons), so the user can put a board on
  the desk and judge the design on the real panel. The S3 stays the main target and becomes a
  port with more headroom when it arrives.
- From #22: the renderer writes **column strips, right to left, paced to the panel's scan**;
  in-between text sizes are drawn bilinear from the nearest larger baked size and snap at rest.
  On the S3, check the scan direction first.
- The device's identity and pairing: [ADR 0009](0009-device-identity-and-pairing.md).
