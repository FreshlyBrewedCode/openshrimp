# Spike #9: ESP32-C6 bring-up in Rust (phase 1)

Never merges. Rust std on ESP-IDF v5.5.2 via `esp-idf-svc` 0.54.2, our own band renderer
(`src/render.rs`, no LVGL), CO5300 AMOLED over QSPI through ESP-IDF's `esp_lcd` SPI IO, AXP2101
PMIC over I2C. How to build and flash: [docs/agents/firmware.md](../../docs/agents/firmware.md).

## What it does

1. PMIC: checks the AXP2101 (chip id 0x4A), sets DCDC1/ALDO1–4 to 3.3 V if needed and
   power-cycles ALDO3 (the panel has no reset line), as in Waveshare's ESP-IDF demo.
2. Panel: QSPI on SPI2 (CS 5, CLK 0, D0–D3 1–4), 40 MHz, the demo's init sequence, RGB565.
3. Clears to black, benchmarks (lines starting with `NUM|` in the log), starts Wi-Fi in station
   mode and scans (no credentials yet), then animates: the progress bar advances at ~30 fps and
   the call counter ticks once a second.

The screen (2× design units, 60 px padding): dim `fix-auth` label (Space Grotesk Medium 32 px),
warm-white `Working` (SemiBold 88 px), a 360×8 progress bar (track #2A2826, warm-white fill), a
dim `npm test · N calls` line, and an orange (#FF6A3D) rounded strip near the bottom with `docs`
on the left and `asks` on the right in black.

## Numbers (40 MHz QSPI, 160 MHz CPU, release build, opt-level 3 + LTO)

Full-screen redraw (480×480), by band height. Serial = render a band, push it, wait. Pipelined =
two band buffers, render band n+1 while band n is on the wire.

| Band | 2 buffers | Render (all bands) | Transfer | Serial total | Pipelined total | fps |
|---|---|---|---|---|---|---|
| 8 | 15 KB | 8.0 ms | 29.9 ms | 38.0 ms | 29.9 ms | 33 |
| 16 | 30 KB | 7.5 ms | 26.5 ms | 34.1 ms | 26.6 ms | 37 |
| 32 | 60 KB | 7.4 ms | 24.9 ms | 32.3 ms | 24.9 ms | 40 |
| 48 | 90 KB | 7.3 ms | 24.5 ms | 31.8 ms | 24.6 ms | 40 |
| 60 | 113 KB | 7.3 ms | 24.2 ms | 31.6 ms | 24.3 ms | 41 |

Theoretical wire time for a full frame at 40 MHz × 4 lines: 23.0 ms.

Partial updates (60-line bands):

| Region | Size | Render | Transfer | Serial | Pipelined |
|---|---|---|---|---|---|
| 80-unit pane, full width | 480×160 | 2.8 ms | 8.1 ms | 10.9 ms | 9.0 ms |
| Strip (40 units) | 360×80 | 2.6 ms | 3.1 ms | 5.7 ms | 5.0 ms |
| Detail text line | 360×44 | 0.8 ms | 1.7 ms | 2.5 ms | 2.5 ms |
| Progress bar | 360×8 | 0.2 ms | 0.4 ms | 0.6 ms | 0.6 ms |

Small animated regions, as fast as possible: bar 1510 fps, text line 386 fps. Steady state
(bar every frame at ~30 fps plus the counter): 0.75 ms busy per frame.

At 80 MHz QSPI (timing only, picture not verified): full frame 13.7 ms pipelined (73 fps),
80-unit pane 5.5 ms.

Memory and size:

| | Free heap | Min free | Largest DMA block |
|---|---|---|---|
| Boot | 346,752 | 346,356 | 319,488 |
| + two 60-line band buffers (115 KB) | 223,320 | 223,128 | 204,800 |
| + Wi-Fi started (STA) | 176,284 | 175,928 | 159,744 |
| + after a scan, animating | 175,472 | 172,840 | 159,744 |

App image 1,440,048 bytes (Wi-Fi included); fonts are 259 KB of it (8-bit alpha, 96 glyphs:
32 px = 32 KB, 88 px = 227 KB). Panel init sequence: 0.7 s (mostly the demo's 600 ms after
sleep-out).

## Findings so far

- `esp-idf-svc` 0.54.2 / `esp-idf-hal` 0.48 / `esp-idf-sys` 0.39 (released Nov 2026) build and run
  against ESP-IDF v5.5.2; `esp-idf-sys` also claims basic ESP-IDF 6.0 support. The raw bindings
  cover `esp_lcd`, so no C component was needed for the panel.
- Transfer dominates: rendering a full frame costs ~7 ms, the wire ~24 ms. Pipelining hides the
  render almost completely. Band height barely matters beyond 32 lines.
- Panel register reads (0x0A power mode, 0xDA–DC IDs) return 0xFF on D1 and nothing useful on D0
  (3-wire), at 40 and 5 MHz. So the panel's state can't be read back; a photo is the check.
- fontdue only reads the legacy `kern` table; Space Grotesk kerns via GPOS, so no kerning was
  baked. The real baker needs a GPOS-aware tool (e.g. a shaper at bake time).
