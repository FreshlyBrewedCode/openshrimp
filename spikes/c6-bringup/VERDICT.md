## Verdict: the stack works on the C6; keep `esp-idf-svc` and our band renderer

(Proposed final comment for #9. Code and full tables: [`spikes/c6-bringup/`](https://github.com/FreshlyBrewedCode/openshrimp/tree/spike/9-c6-bringup/spikes/c6-bringup) on `spike/9-c6-bringup`, tag `spike/9` when the branch goes. Guide: `docs/agents/firmware.md`.)

**Answer.** Rust on ESP-IDF via `esp-idf-svc` drives the C6 board's CO5300 AMOLED with our own band renderer, and the picture is confirmed by the user's photo: orientation right, text crisp, anti-aliasing good. A full 480×480 frame takes 24.3 ms (41 fps) at 40 MHz QSPI, and a text line 2.5 ms. Wi-Fi starts and scans and the WebSocket client builds and runs, but **the link to a test server was not measured**: the configured network isn't visible to the 2.4 GHz-only radio, and the dev machine's firewall drops the test port.

### What was wrong in phase 1

The screen stayed dark because the panel's chip select was on **GPIO 5**, copied from a stale `BSP_LCD_CS` define in Waveshare's ESP-IDF demo. The demo really uses its constructor default, **GPIO 15**, and so do the Arduino demos, XiaoZhi and community firmware. Every SPI call "succeeded" and the timings looked sane, so the log hid it. Fixed to 15, plus ALDO1–4 forced on and a software reset before sleep-out; the board now boots with a white/orange test pattern so a glance confirms the link. The phase-1 wire timings stand, because the bus clocks the same either way, and re-measuring gave the same results. The 80 MHz figure (13.7 ms) was taken with the wrong CS and is void until checked with eyes on the screen.

### Numbers (40 MHz QSPI, 160 MHz CPU)

| | Result |
|---|---|
| Full redraw 480×480, pipelined | 24.3 ms (41 fps) with 60-line bands; render ~9 ms, almost fully hidden behind the 24 ms wire |
| Band height 8 / 16 / 32 / 48 / 60 | 30.0 / 26.5 / 24.8 / 24.5 / 24.3 ms (2 buffers: 15 / 30 / 60 / 90 / 113 KB) |
| Partial: 80-unit pane / 40-unit strip / text line / bar | 9.7 / 5.0 / 2.5 / 0.7 ms |
| Free heap: boot / + band buffers / + Wi-Fi / + WS client | 345 / 222 / 175 / 158 KB (min 156 KB) |
| Frame pacing at 30 fps, Wi-Fi + WS retrying | p50 34.0, p95 35.0, p99 42.4, max 42–49 ms; ~3 % of frames > 5 ms late; render busy 0.8 ms avg |
| Wi-Fi start / scan | 0.1 s / 2.5 s |
| Message → region redrawn, reconnect time, heap with socket open | **not measured** (no link, see below) |
| App image | 1.65 MB (phase 1 without WS client and serde_json: 1.44 MB); fonts 259 KB of it |

### Recommendations

- **Keep `esp-idf-svc`.** 0.54.2 / hal 0.48 / sys 0.39 (Nov 2026) build and run on ESP-IDF 5.5.2. The raw bindings cover `esp_lcd` (no C component for the panel), and the WebSocket client is one `extra_components` line. There's no reason to move to `esp-hal` for the C6.
- **Band height 32 lines** on the C6 (60 KB for two buffers): within 2 % of 60 lines, half the RAM. On the S3, full frames from PSRAM per ADR 0001.
- **Pin the nightly.** `nightly-2026-11-25` can't build std for `espidf` (its libc 0.2.191 changed newlib's `stat`); `nightly-2026-09-25` works. Watch upstream and bump the pin deliberately.
- **Fonts:** fontdue bakes no kerning for Space Grotesk (GPOS only), so the real baker needs a shaper at bake time. 8-bit alpha costs 227 KB for the 88 px face alone; try 4-bit alpha or RLE.
- **Black on orange looks maroon on the photo.** It isn't a renderer bug: full coverage is exactly #000000, and the RGB565 blend is exact per channel. At 32 px, though, only ~45 % of a glyph's ink pixels are fully covered, and the anti-aliased edges over orange are dark orange-browns; with AMOLED halation around thin strokes the text reads as tinted. A warm-white strip with black text is now on screen for comparison. If it still bothers people, try stem darkening (a coverage curve for dark-on-light) or a heavier weight on strips. _Waiting for the user's look at the white strip._

### Buttons

All three buttons on the top edge are readable by firmware, and there is no reset button: BOOT is GPIO 9 and KEY is GPIO 10 (both 0 when pressed), PWR is the AXP2101's PWRON pin, buffered and inverted onto GPIO 18 (1 when pressed). The PMIC keeps the PWR long press (power off), so for the product's up / select / down use short presses only. Details and the KEY screen toggle: README, "Buttons". The S3 board's buttons must be re-checked from its own schematic.

### Wi-Fi / WebSocket: what blocked

1. The board's scans (10–20 networks) and a targeted scan for the configured SSID never see it. The C6 is 2.4 GHz only, so the likely cause is a 5 GHz-only network. It needs a 2.4 GHz network in the local credentials.
2. The dev machine's NixOS firewall accepts only inbound TCP 22, so a test server there can't be reached from the LAN. Opening a port is the user's decision.

The client code is ready: hello shaped like the planned protocol (`type`, placeholder device id, profile `square-240`, catalog, capabilities), `detail` text redrawn in its own region, `drawn` acks for round-trip timing, and auto-reconnect every 1 s.

### Changes to the ADRs

- **ADR 0005 → accepted:** S3 main target, C6 bring-up; firmware base ESP-IDF via `esp-idf-svc` (confirmed). Add the board facts (CS 15, ALDO3 as panel reset, 2.4 GHz only) and the nightly pin. The WebSocket numbers carry over to wave 2.
- **ADR 0001:** no change in direction. Our renderer is fast enough (render < 40 % of the wire time), so LVGL isn't needed as a backend. Add: band height 32 on the C6; the font baker needs GPOS kerning.

### Wave 2 on the S3 should first

1. Port the spike crate to the S3 (Xtensa toolchain via `espup` in the flake, same panel at the same pins? check Waveshare's S3 demo constructor, not its `user_config.h`). Boot with the test pattern and ask for a photo before trusting anything.
2. Get Wi-Fi + WebSocket numbers on a 2.4 GHz network with the server reachable: heap with the socket open, message → redraw, reconnect after a server restart, frame pacing under traffic.
3. Re-check 80 MHz QSPI with eyes on the screen, then full-frame rendering from PSRAM.
4. A GPOS-aware font baker and a smaller glyph format.
