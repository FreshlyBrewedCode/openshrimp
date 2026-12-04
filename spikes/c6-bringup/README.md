# Spike #9: ESP32-C6 bring-up in Rust

Never merges (tag `spike/9` before the branch goes). Rust std on ESP-IDF v5.5.2 via
`esp-idf-svc` 0.54.2, our own band renderer (`src/render.rs`, no LVGL), CO5300 AMOLED over QSPI
through ESP-IDF's `esp_lcd` SPI IO, AXP2101 PMIC over I2C, Wi-Fi station and a WebSocket client
(`esp_websocket_client` component through `esp-idf-svc`). How to build and flash:
[docs/agents/firmware.md](../../docs/agents/firmware.md). The proposed verdict: [VERDICT.md](VERDICT.md).

## What it does

1. PMIC: checks the AXP2101 (chip id 0x4A), sets DCDC1/ALDO1–4 to 3.3 V and switches ALDO1–4 on
   if needed, then power-cycles ALDO3 (the panel has no reset line), as in Waveshare's demo.
2. Panel: QSPI on SPI2 (**CS 15**, CLK 0, D0–D3 1–4), 40 MHz, software reset, then the demo's
   init sequence, RGB565.
3. Boot test pattern: full-screen white (2 s), full-screen orange (2 s), black.
4. Benchmarks (log lines starting with `NUM|`), then Wi-Fi: start, scan, connect if credentials
   were baked in, then a WebSocket client to `OPENSHRIMP_WS_URL` (sends `hello`, shows the
   `detail` text it receives, answers each message with a `drawn` event).
5. Buttons: KEY toggles the screen, all three are logged (see Buttons).
6. Animates: the progress bar advances at ~30 fps; the detail line counts calls once a second
   until the first server message, then shows the last received text.

Build-time env (kept out of the repo, never logged): `OPENSHRIMP_WIFI_SSID`,
`OPENSHRIMP_WIFI_PASS`, `OPENSHRIMP_WS_URL` (e.g. `ws://<lan address>:7979/`). The test server
is [`ws-test-server.ts`](ws-test-server.ts) (Bun, one file).

The screen (2× design units, 60 px padding) on black: dim `fix-auth` label (Space Grotesk
Medium 32 px), warm-white `Working` (SemiBold 88 px), a 360×8 progress bar (track #2A2826,
warm-white fill), a dim detail line (`npm test · N calls`, or the received text), a warm-white
(#F4EFE8) rounded strip with black `notice` / `reply`, and an orange (#FF6A3D) rounded strip with
black `docs` / `asks`.

## Buttons

Three buttons sit on the board's top edge. From the photos in Waveshare's wiki, seen from the front
(screen towards you, USB-C at the bottom), left to right: **BOOT, PWR, KEY** (silkscreen "IO10").
The order comes from two photos, not from holding the board: check it with the log. Source for
the wiring: the schematic's KEYS sheet and Waveshare's pin diagram (they agree).

| Button | Wired to | Firmware reads it as | Notes |
|---|---|---|---|
| BOOT | GPIO 9, 10 K pull-up, switch to GND | plain input, 0 = pressed | Strapping pin: held at reset it enters the ROM download mode. Once running it is an ordinary input. |
| PWR | AXP2101 PWRON pin; a BSS138 buffers it, inverted, onto GPIO 18 | plain input, **1 = pressed** (idle reads 0, confirmed on the board) | The PMIC owns the long press (power off) and the press that powers the board on. We only read the level and do not touch the PMIC's key settings. |
| KEY | GPIO 10, 10 K pull-up, switch to GND | plain input, 0 = pressed | No side effects. The most useful of the three. |

There is **no reset button** (EN/CHIP_PU only has an RC network), so all three buttons can be read
by firmware: 2 plain GPIOs (BOOT, KEY) and PWR through the buffer on GPIO 18 (the PMIC's own IRQ
status would work too but needs IRQ setup; not used).

`src/buttons.rs` polls the three GPIOs every 5 ms, debounces over 20 ms and logs every edge as
`button: boot|key|pwr down|up` (plus the raw idle levels once at start).

**KEY toggles the screen** (short press, on the press, not the release): off = brightness 0,
display off (0x28), sleep in (0x10); on = sleep out (0x11, 130 ms), full redraw while the display is
still off, display on (0x29), brightness 0xFF. While the screen is off the loop stops drawing and
ticks every 250 ms (a WebSocket `detail` that arrives is kept and shown when the screen comes
back). Off took 19 ms, on 173 ms including the redraw. Power with the screen off was not measured.
Presses before the demo loop starts (test pattern, benchmarks, the Wi-Fi connect wait: ~35 s after
boot with credentials) are logged but ignored.

Tested: boot, idle levels as above, the demo screen and numbers unchanged, and the off/on path run
by a self-test (`OPENSHRIMP_SCREEN_SELFTEST=1` at build time injects two fake KEY presses 3 s and
6 s after the loop starts: the log shows both transitions and frames resume). **Not tested: a real
press**, and what the panel shows while asleep and after waking (the display is write-only).

## The dark screen in phase 1 (root cause)

Phase 1 drove the panel's chip select on **GPIO 5**, copied from `BSP_LCD_CS` in the
`user_config.h` of Waveshare's ESP-IDF LVGL demo. That define is stale: the demo's
`DisplayPort` constructor is called without pin arguments and defaults to **cs = 15** (touch
INT = 5), and the Arduino demos, Waveshare's XiaoZhi board config and a community Rust firmware
all use 15. With CS on the touch interrupt pin the panel never saw a command, so it stayed dark
while every SPI call "succeeded" (the controller clocks data out whether or not anyone listens)
and the timings looked plausible. Moving CS to 15 lit the panel on the first try; the user saw
the picture (orientation right, text crisp). Also added, as belt and braces: ALDO1–4 forced on
and a software reset (0x01) before sleep-out.

Lesson: a clean log and sane timings prove nothing about a write-only display. The boot test
pattern (white, orange) is there so a glance at the board confirms the link.

Panel register reads (0x0A, 0x0C, 0xDA–DC) still return 0xFF with CS right, in 3- and 4-wire
mode at 5 MHz. The CO5300's QSPI read framing differs from what `esp_lcd` sends (the vendor
drivers never read); not pursued.

## Numbers (40 MHz QSPI, 160 MHz CPU, release build, opt-level 3 + LTO)

Re-measured with CS on the right pin and the extra white strip in the picture (render is ~2 ms
more per full frame than phase 1's 7.3 ms; the wire times did not change).

Full-screen redraw (480×480), by band height. Serial = render a band, push it, wait. Pipelined =
two band buffers, render band n+1 while band n is on the wire.

| Band | 2 buffers | Render (all bands) | Transfer | Serial total | Pipelined total | fps |
|---|---|---|---|---|---|---|
| 8 | 15 KB | 10.2 ms | 29.8 ms | 40.1 ms | 30.0 ms | 33 |
| 16 | 30 KB | 9.7 ms | 26.4 ms | 36.2 ms | 26.5 ms | 37 |
| 32 | 60 KB | 9.4 ms | 24.8 ms | 34.2 ms | 24.8 ms | 40 |
| 48 | 90 KB | 9.4 ms | 24.4 ms | 33.8 ms | 24.5 ms | 40 |
| 60 | 113 KB | 9.3 ms | 24.1 ms | 33.5 ms | 24.3 ms | 41 |

Theoretical wire time for a full frame at 40 MHz × 4 lines: 23.0 ms.

Partial updates (60-line bands):

| Region | Size | Render | Transfer | Serial | Pipelined |
|---|---|---|---|---|---|
| 80-unit pane, full width | 480×160 | 3.5 ms | 8.1 ms | 11.6 ms | 9.7 ms |
| Strip (40 units) | 360×80 | 2.6 ms | 3.1 ms | 5.8 ms | 5.0 ms |
| Detail text line | 360×44 | 0.8 ms | 1.7 ms | 2.5 ms | 2.5 ms |
| Progress bar | 360×8 | 0.3 ms | 0.4 ms | 0.7 ms | 0.7 ms |

Small animated regions, as fast as possible: bar 1442 fps, text line 386 fps.

80 MHz QSPI: phase 1 measured a 13.7 ms full frame (73 fps), but with CS on the wrong pin, so
it says nothing about whether the panel takes 80 MHz. Not re-checked (needs eyes on the
screen); the board stays on 40 MHz.

Memory and size:

| | Free heap | Min free | Largest DMA block |
|---|---|---|---|
| Boot | 345,232 | 344,836 | 319,488 |
| + two 60-line band buffers (115 KB) | 221,668 | 221,476 | 204,800 |
| + Wi-Fi started (STA) | 174,568 | 174,212 | 159,744 |
| + after scans | 174,524 | 171,392 | 155,648 |
| + WebSocket client running (not connected), animating | 158,176 | 156,476 | n/a |

App image 1.65 MB with Wi-Fi, the WebSocket client (esp-tls, transport) and serde_json (phase 1 without them: 1.44 MB); fonts are 259 KB of it (8-bit alpha, 96
glyphs: 32 px = 32 KB, 88 px = 227 KB). Panel init: 0.9 s (200 ms after the reset, 600 ms after
sleep-out, as in the demo).

Frame pacing (target 33.3 ms) while Wi-Fi retries its connect every 5 s and the WebSocket
client retries every 1 s, per 10 s window: interval p50 34.0 ms, p95 35.0 ms, p99 42.4 ms, max
42.4–48.6 ms; 9–10 of ~293 frames more than 5 ms late (~3 %); render busy 0.8 ms average,
3.8 ms max. The C6 has one core: Wi-Fi/lwIP tasks preempt the render loop, so late frames are
scheduling delay, not render cost. With the link up and messages flowing: see below.

## Wi-Fi and WebSocket

- Station start 0.1 s, a scan 2.5 s; 10–20 networks seen.
- **Not connected yet.** The network in the provided credentials is not visible to the board:
  neither the full scan nor a targeted active scan for its SSID (all channels, hidden included)
  finds it. The C6 radio is 2.4 GHz only, so the likely cause is a 5 GHz-only network.
- **This machine's firewall** accepts only inbound TCP 22 from the LAN, so the board can't reach
  a test server here even once Wi-Fi works (the server listened on the LAN address; system
  configuration was not changed).
- The client side is in place and builds: `esp-idf-svc`'s `EspWebSocketClient` over the
  `espressif/esp_websocket_client` component (fetched by the component manager, see
  `components_esp32c6.lock`), auto-reconnect every 1 s, events handed to the render loop over a
  channel, which redraws only the detail line (2.5 ms) and logs receive-to-drawn time.

## Findings

- `esp-idf-svc` 0.54.2 / `esp-idf-hal` 0.48 / `esp-idf-sys` 0.39 (released Nov 2026) build and run
  against ESP-IDF v5.5.2. The raw bindings cover `esp_lcd`, so no C component was needed for the
  panel; the WebSocket client is one `extra_components` entry in `Cargo.toml`.
- Changing `package.metadata.esp-idf-sys` in `Cargo.toml` does not rerun esp-idf-sys's build:
  `cargo clean -p esp-idf-sys --release` first (the rebuild takes about a minute when warm).
- Transfer dominates: rendering a full frame costs ~9 ms, the wire ~24 ms. Pipelining hides the
  render almost completely. Band height barely matters beyond 32 lines.
- **Black text on orange looks maroon on the photo.** The renderer is right: fully covered pixels
  are exactly #000000 and the RGB565 blend is exact per channel (checked on the host: black over
  #FF6A3D at alpha 0/50/100 % gives the orange, (15,13,3) and (0,0,0)). But at 32 px, Space
  Grotesk Medium strokes are 3–4 px wide and only ~45 % of a glyph's ink pixels are fully
  covered; the rest are anti-aliased edges, which over orange are dark orange-browns (50 % ≈
  RGB 123/52/24). Together with the bright AMOLED orange around thin strokes (halation, on the
  panel and in the camera) the text reads as tinted. The white strip with black text is on
  screen to compare (its edges are neutral greys). If it still bothers on the S3, options are
  stem darkening for dark-on-light text (a coverage curve) or a heavier weight on strips.
- fontdue only reads the legacy `kern` table; Space Grotesk kerns via GPOS, so no kerning was
  baked. The real baker needs a GPOS-aware tool (e.g. a shaper at bake time).
- `flash.sh` redacts MAC addresses, IPv4 addresses and the SSID in the saved log (it used to drop
  whole lines with a MAC, which also dropped the Wi-Fi state lines that carry the AP's BSSID).
