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
4. Benchmarks (log lines starting with `NUM|`), then Wi-Fi: start, connect if credentials were
   baked in (scan and report if not), then a WebSocket client to `OPENSHRIMP_WS_URL` (sends
   `hello`, shows the `detail` / `pane` text it receives, answers each message with a `drawn` event
   that carries the board's own receipt-to-flush time and heap).
5. Buttons: KEY toggles the screen, all three are logged (see Buttons).
6. Animates: the progress bar advances at ~30 fps; the detail line counts calls once a second
   until the first server message, then shows the last received text. Messages that arrive
   together are drawn with one redraw (a burst of 20 costs one redraw of the detail line, not 20).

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
Presses before the demo loop starts (test pattern, benchmarks, the Wi-Fi connect wait: ~22 s after
boot with credentials, ~14 s without) are logged but ignored.

Tested: boot, idle levels as above, the demo screen and numbers unchanged, and the off/on path run
by a self-test (`OPENSHRIMP_SCREEN_SELFTEST=1` at build time injects two fake KEY presses 3 s and
6 s after the loop starts: the log shows both transitions and frames resume). **The user pressed
KEY on the board and confirmed the screen toggle works.** Not checked: what the panel shows while
asleep and after waking in detail (the display is write-only, only the user can see it).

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
it says nothing about whether the panel takes 80 MHz. Spike #22 measured it with the right pin:
424 rows in 11.2 ms (see "Tearing" below); whether the picture is intact needs eyes on the
screen. The default of the demo's ordinary parts stays 40 MHz.

Memory and size:

| | Free heap | Min free | Largest DMA block |
|---|---|---|---|
| Boot | 345,232 | 344,836 | 319,488 |
| + two 60-line band buffers (115 KB) | 221,668 | 221,476 | 204,800 |
| + Wi-Fi started (STA) | 174,568 | 174,212 | 159,744 |
| + after scans | 174,524 | 171,392 | 155,648 |
| + WebSocket client running (not connected), animating | 158,176 | 156,476 | n/a |
| Wi-Fi connected (Wi-Fi 6 station, IP) | 164,352 | 161,512 | 147,456 |
| + WebSocket open, idle | 152,788 | 150,524 | 135,168 |
| + steady traffic (2 messages/s, 4 minutes) | ~147,200 (no drift, see below) | 136,444 / 140,756 | n/a |

App image 1.65 MB with Wi-Fi, the WebSocket client (esp-tls, transport) and serde_json (phase 1 without them: 1.44 MB; the demo build without network credentials: 1.53 MB, the linker drops the client); fonts are 259 KB of it (8-bit alpha, 96
glyphs: 32 px = 32 KB, 88 px = 227 KB). Panel init: 0.9 s (200 ms after the reset, 600 ms after
sleep-out, as in the demo).

Frame pacing (target 33.3 ms; the loop ticks in whole milliseconds, so p50 is 34.0 ms), phase 2,
no link, Wi-Fi retrying its connect every 5 s and the WebSocket client every 1 s, per 10 s window:
p95 35.0 ms, p99 42.4 ms, max 42.4–62 ms, ~3 % of frames more than 5 ms late. With the link up, see
"Numbers with the link up" below: the figures are better, because the retries are gone.

## Wi-Fi and WebSocket

Measured on a 2.4 GHz WPA2 network on the same /24 as the test server (channel 1, RSSI about -18),
the board's station (the AP negotiated 11n at 20 MHz, no HE), power save at the ESP-IDF
default (min modem). The server (`ws-test-server.ts`) ran on a VM on the same LAN; TCP port 7979
was open to the LAN. Two full runs of the same script (run 1: one redraw per message; run 2: one
redraw per batch, the shipped code) plus eight short boots for the connect time.

### Connect and reconnect

| | Result |
|---|---|
| Wi-Fi start / scan | 0.1 s / 2.5 s (scans are skipped when credentials are baked in) |
| Wi-Fi: connect request to IP | **8.5 s** (8.50–8.58 s over 9 boots); associated at 7.4–7.5 s, DHCP 1.05 s later |
| Wi-Fi up to WebSocket open | **19–25 ms** (TCP + upgrade) |
| Boot to socket open | 20.3 s (11.4 s of that is the benchmark and test pattern) |
| WebSocket open again, after the server was back (4 tries: down 10 s → 0.1 s and 1.3 s; down 3 s → 1.1 s; down 30 s → 1.3 s) | 0.1–1.3 s |
| Display while the server is down | keeps animating: 293–294 frames per 10 s window, p50 34.0 ms, a 55–65 ms frame about once per 10 s (each failed connect attempt) |

Wi-Fi connect used to take ~46 s. Two causes, both ours: `BlockingWifi::connect` waits 10–15 s per
attempt before the next one, and each boot ran two scans (5 s) first. Now the scans are gone and
the connect loop retries at once when the station reports a disconnect (and, as a backstop, every
4 s without one). What remains is the board's own behaviour, the same on all 9 boots: the first
attempt is dropped 50 ms after association (reason 2 `AUTH_EXPIRE` on 4 boots, 203
`ASSOC_FAIL` on 5), the second finds nothing (205 `CONNECTION_FAIL`, RSSI -128), the third
works. Each attempt takes ~2.4 s. A channel hint (`ClientConfiguration::channel`) changed
nothing. Cause not found (not looked at: PMF settings, the AP's behaviour, coexistence).

WebSocket reconnect: the client retries 1 s after a failure and each attempt can take 5 s (a connect
to a closed port on the test VM is not refused, it times out), so the worst case after the server is
back is about 6 s, not the 1.3 s seen.

Not tested: a Wi-Fi drop and rejoin (the AP cannot be switched from here). The code reacts to the
disconnect event with an immediate `esp_wifi_connect` and has a 5 s link check as backstop; that
path ran only at boot.

### Message to redraw, round trip

120 messages per cell at 5 per second, one redraw each, detail line unless noted. "Device" is the
board's own clock from the receipt in the WebSocket task to the flush of the last band; "round
trip" is the server's clock from send to the ack arriving back (so it includes both Wi-Fi hops and
the ack's send).

| | Device rx → flushed | Round trip |
|---|---|---|
| Detail line (360×44), Wi-Fi power save default | p50 4.1 ms, p95 4.8, max 10 | p50 **75–77 ms**, p95 125–128, max 180–235 |
| Detail line, power save off | p50 4.0 ms, p95 4.3, max 7–12 | p50 **9.4 ms**, p95 19–22, max 59–61 |
| Pane (80-unit, 480×160) | p50 11.1 ms, p95 11.6, max 22 | p50 82–90 ms, p95 131–142, max 187–242 |
| Soak, 2 per second, 480 messages, every 4th a pane | p50 4.3 ms, p95 11.1, max 14 | p50 82–83 ms, p95 130, max 438–511 |
| Burst of 20 back to back, one redraw per message (run 1) | p50 59–71 ms, p95 88–112, max 117 | p50 148–182 ms, max 227–321 |
| Burst of 20 back to back, one redraw per batch (run 2) | p50 21–27 ms, p95 30–36, max 39 | p50 130–159 ms, max 130–160 |

The 4 ms is 1.2 ms of queue and JSON parse plus 2.8 ms of render and wire for the detail line. The
round trip is dominated by Wi-Fi power save: with the default modem sleep the AP holds frames until
the next beacon (102 ms interval, DTIM 1), which is the 75 ms median; with power save off it is 9 ms
(power draw was not measured). The product should keep the radio awake while it is showing a
conversation and may sleep it when idle.

### Numbers with the link up

Frame pacing per 10 s window (292–294 frames each), run 2 (run 1 is within 0.1 ms and 1 % of it):

| Phase | p50 | p95 | p99 | max | Frames > 5 ms late |
|---|---|---|---|---|---|
| Socket open, no messages | 34.0 | 35.0 | 35.0 | 35–40 | 0.2 % |
| 2 messages/s | 34.0 | 35.0 | 35.0–35.7 | 38 | 0 % |
| 5 messages/s (detail line) | 34.0 | 35.0 | 36.1 | 42 | 0.8 % |
| 5 messages/s, power save off | 34.0 | 35.0 | 40.8 | 43 | 2.4 % |
| 5 messages/s (80-unit pane) | 34.0 | 35.0 | 37.0 | 50 | 1.1 % |
| Soak, 2 messages/s, 4 minutes | 34.0 | 35.0 | 35.1 | 50 | 0.2 % |
| Burst of 20, one redraw per message (run 1) | n/a | n/a | n/a | **135–164** | one stall |
| Burst of 20, one redraw per batch (run 2) | n/a | n/a | n/a | **80–83** | one stall |
| Server down, client retrying | 34.0 | 35.0 | 35.0 | 55–65 | 0.3 % |

Idle (README phase 2, no link): p99 42.4, max up to 62. With the link up and nothing arriving it is
better (p99 35.0). Traffic at a realistic rate adds a few late frames, never more than ~17 ms
(max 50 ms). The animation is at most one stall per burst.

Heap with the socket open: 152.8 KB free at open, 147.2 KB (run 1) and 146.4 KB (run 2) during
traffic, largest DMA block 135 KB at open. Over the 4-minute soak (480 messages, 20 samples of 10 s)
free heap moved from 147,248 to 147,216 bytes (run 1) and from 146,416 to 146,412 bytes (run 2),
min free from 136,444 to 136,444 and from 140,796 to 140,756 bytes: **no drift**. The minimum is
set by bursts (136.4 KB after five bursts with one redraw per message, 140.8 KB with batching), not
by time. Total free after Wi-Fi + WebSocket + 115 KB of band buffers is about 147 KB, of 345 KB at
boot.

### Findings from the link tests

- **A message sent in the same breath as the socket opens reaches the app 10 s late.** The first
  test server sent its first message in the `open` handler; the board got it exactly 10 s later
  (every boot). Sending it after the device's `hello` arrives has no delay. Probably the first data
  sits in the client's handshake buffer until the next poll; not checked in the component. The hub
  must speak only after the device's `hello` (it will anyway: it needs the profile).
- Draining a burst message by message stalls the animation (135–164 ms for 20 messages); one redraw
  per batch halves the stall and the latency. Coalescing belongs in the real firmware's event loop.
- `esp_websocket_client` logs and retries on its own and its callbacks run on its own task; handing
  events to the render loop over a channel works without locks.

### Rerun

Needs: the board and this machine on one 2.4 GHz network, TCP 7979 open from the LAN to this machine
(the user's call, see `docs/agents/firmware.md`), the build env below, and one agent on the serial
port.

```sh
cd spikes/c6-bringup
# build (OPENSHRIMP_WS_URL=ws://<lan address>:7979/; secrets from .local/, never echoed)
nix develop -c cargo build --release
# server: the full scripted run (about 7.5 min), summaries as `SUMMARY|...` lines
nix develop -c env OPENSHRIMP_WS_HOST=<lan address> bun ws-test-server.ts > server.log 2>&1 &
# flash and capture the board (it resets, then connects; give it 9 min)
nix develop -c ./flash.sh $PORT 540 monitor.log
# board side: grep -E 'NUM\|(wifi|ws_|steady|phase_end)' monitor.log
pkill -f ws-test-server.ts
```

`OPENSHRIMP_WS_SCENARIO=ticks` skips the script (two messages a second): kill the server, start it
again after 10 s and read `NUM|ws_reconnect_ms|…` on the board. `OPENSHRIMP_WS_SOAK_S` sets the
length of the final steady phase (default 240 s). Messages are
`{"detail"|"pane": text, "ps": "none|min|max", "phase": label, "seq": n}`; the board answers each
with `{"kind":"drawn","seq":n,"rx_to_drawn_us":…,"redraw_us":…,"free":…,"min_free":…}`.
For the demo build leave the three `OPENSHRIMP_*` network variables unset.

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

---

# Spike #22: scaled glyphs in motion

Follow-up on the branch `spike/22-scaled-glyphs` (never merges). Question: can the C6 draw a baked
glyph run at in-between sizes while a pane morphs, fast enough and good-looking enough, and snap to
the crisp baked size at rest? The proposed verdict with all numbers: [VERDICT-22.md](VERDICT-22.md);
raw numbers, pacing lists and host renders: [results-22/](results-22/).

## What was added

- `src/scaled.rs`: the scaled blit. Text runs and alpha icons at any size (1/16 px), at sub-pixel
  positions (1/256 px), with opacity 0..=256, fixed-point only (16.16 source coordinates, no float,
  no heap). Filters: `NnLarger` (nearest neighbour from the nearest larger baked size),
  `BilinLarger`, `BilinNearest` (bilinear from the geometrically nearest baked size, up or down),
  `Blend` (bilinear from both neighbouring baked sizes, mixed by position) and `Snap` (no scaling:
  the lab's current rule). Bilinear is separable: one vertical blend per destination row into a u8
  row, then a 2-tap horizontal pass straight into the band. At exactly a baked size and a whole-pixel
  position the run takes the old crisp path.
- `src/font.rs`, `build.rs`: more baked sizes (Medium 20/24/32, SemiBold 40/56/88), the shrimp glyph
  baked at 48 and 96 px from the geometry in `packages/schema/glyphs.json` (6x6 supersampling, eye cut
  out), and the motion easing as a 257-entry table.
- `src/demo.rs`: the demo content and script (pure code, no ESP-IDF).
- `src/buttons.rs`: KEY short / long press, BOOT press.
- `host/`: a host crate that includes the same drawing code and renders frames to PNG
  (`host <dir>`), plus `host stats` (brightness steadiness per filter) and `host zoom <dir>`.
- `analyze_pacing.py`: frame pacing tables from a serial log.

## The demo (what the user judges)

Self-running; after the 0.8 s white / orange test pattern it cycles through 44 parts for as long as
the board is on: first the 28 parts of the **edge group** and the six **scan geometry tests** (see
"Tearing" below), then the ten morph parts described here. The caption on top names the part. Two panes (a working one with label, value, shrimp,
bar and a detail line; an ask with label, value and a second line that fades out) resize 50/50 and
75/25 and back, with the content morphing between two layouts on the same easing curve as the boxes
(cubic-bezier(0.65, 0, 0.2, 1)), 30 fps.

| Part | Shows |
|---|---|
| A1 | snap: boxes move continuously, the content jumps once at the middle (the lab's rule today); 2 round trips of 0.7 s |
| A2 | morph, nearest neighbour from the larger size |
| A3 | morph, bilinear from the larger size (the proposal) |
| A4 | morph, bilinear from the nearest size |
| A5 | morph, blend of the two neighbouring sizes |
| B1-B4 | the same morph in slow motion (4 s each way): bilinear larger, bilinear nearest, blend, NN |
| C | still: "Done" at 72 px by each filter, next to baked 56 and 88 |

Buttons: **KEY short press = next part**, **BOOT = pause / resume** (in the edge group and the geometry tests: hold / release,
see below) (pausing mid-move holds the
in-between frame, to look at the softness), **KEY held 0.7 s = screen off / on** (as before). The part is
logged on serial (`demo: part n/10: ...`). BOOT is the strapping pin: it is only an ordinary input once
the board is running (never hold it while pressing reset).

## Build, flash, rerun the numbers

```sh
cd spikes/c6-bringup
# The demo (no network settings baked in: Wi-Fi is not even started)
nix develop -c cargo build --release
nix develop -c ./flash.sh $PORT 60 monitor.log

# Benchmarks (log lines `NUM|scaled|...`, `NUM|font_bytes|...`; about 20 s after boot)
OPENSHRIMP_BENCH=1 nix develop -c cargo build --release
nix develop -c ./flash.sh $PORT 40 monitor.log
grep -E 'NUM\|(scaled|font_bytes)' monitor.log

# Frame pacing with the link up: build with the OPENSHRIMP_* network variables (see Rerun above),
# run the test server with OPENSHRIMP_WS_SCENARIO=ticks (2 messages/s), capture 400 s:
nix develop -c ./flash.sh $PORT 400 monitor-link.log
python3 analyze_pacing.py monitor-link.log     # per part: frames, p50/p95/p99/max, late, busy time

# Button paths without touching the board (fake presses at 40 / 46 / 50 / 54 / 57 s)
OPENSHRIMP_DEMO_SELFTEST=1 nix develop -c cargo build --release

# Host renders (PNG of the same drawing code, no board)
nix develop -c bash -c 'cd host && cargo build --release && ./target/x86_64-unknown-linux-gnu/release/host ../out'
```

`OPENSHRIMP_BENCH` and `OPENSHRIMP_DEMO_SELFTEST` are build-time switches (`option_env!`); an ordinary
build has neither. The pacing parts log their raw frame intervals and busy times
(`NUM|morph_iv_us|<part>|...`), the tables are computed from those. With `OPENSHRIMP_WS_URL` set the
loop shows the received `detail` text in the working pane (`ticks` sends one every 500 ms).

Limits of this demo: pane edges and the bar are drawn at whole pixels (only text and the shrimp move
at sub-pixel positions); no kerning in the scaled path (the baked font has none anyway); the host
renders show what the code draws, not what the panel shows.

---

## Tearing (follow-up on #22)

The user saw visible frame tearing on moving high-contrast edges between the two panes. Question:
can it be removed, or made invisible, on this board? The proposed write-up: [VERDICT-22.md](VERDICT-22.md),
section "Tearing". Raw numbers: [results-22/tearing/](results-22/tearing/).

### Facts, and where they come from

| Fact | Source |
|---|---|
| The panel refreshes at **60 Hz** (16.7 ms), typical value | CO5300 datasheet V0.01 (Chipone, hosted by Waveshare): TE timing "Frame Rate = 60 Hz", DSI timing table `VFR` 60 Hz; module spec H0216F002AMT004 (the 2.16" module): frame frequency typ. 60 Hz. **Not measured here** (no TE signal, see below). |
| Scan order | Datasheet: the first scan line is the first line of V-sync, line 0. MADCTL (0x36) is defined with MY, MX and RGB only; our init sends 0x30, whose bits 5 and 4 the table does not name (no effect). Which of our axes the scan runs along is **not in the documents**; the phone video suggests along x, right to left (below); the wipe test G1 to G4 settles it. |
| **TE is not wired to a GPIO.** The panel's TE output exists (module FPC pin 21; our init already enables it with 0x35 0x00), but on the board it goes to FPC J4 pin 3 `LCD_TE` and from there only to **test point TP20** | Waveshare schematic ESP32-C6-Touch-AMOLED-2.16, sheet 1 (display connector J4 and the GPIO table: no `LCD_TE` entry). The S3 board's schematic (ESP32-S3-Touch-AMOLED-2.16) has the same: `LCD_TE` ends at a test point. |
| TE commands | Datasheet 5.3 and 7.5: 0x34 TE off; 0x35 TE on (M=0: V-blank pulse; M=1: V and H blanking); 0x44 set tear scan line N (a one-line pulse when scanning reaches line N; N=0 equals 0x35 M=0; takes effect from the next frame); 0x45 get scan line (returns the current line, readable in every state but sleep). TE is high in the vertical blanking, low while the panel reads its frame memory. |
| Reading the scan line over the bus does not work here | `OPENSHRIMP_READPROBE=1` build: the datasheet's read (instruction 0x03, address {0, cmd, 0}, data back on SIO0, 3-wire on D0) with 0 to 16 dummy clocks at 2 and 5 MHz on six registers (0x0C, 0x0E, 0x0A, 0x04, 0xDA, 0x45): 203 reads, all 0xFF ([results-22/tearing/readprobe.txt](results-22/tearing/readprobe.txt)); spike #9's reads gave the same. Cause not found (the module's data-out may simply not be connected; the "SPI mode control" register 0xC4 was not varied, see below). So no scan-phase feedback by polling 0x45. |
| The refresh rate cannot be changed with documented commands | The datasheet documents only the user command page. Timing and frame-rate settings live on the vendor pages behind 0xFE and are not described there. Not touched (rule: no commands whose effect cannot be explained). The datasheet says the MTP (the panel's permanent settings) needs 8 V on a dedicated pin that must stay open in normal use. |
| 80 MHz is outside the datasheet | AC characteristics: write clock cycle min 20 ns (50 MHz); note 3: max 50 MHz for 4-wire QSPI. The ESP32-C6 divides 80 MHz, so the choices are 40 or 80 MHz. |

### Why it tears (the reading corrected in follow-up 2)

The panel scans its frame memory out at 60 Hz (16.7 ms), independent of our writes; we write a frame in
21 to 24 ms (40 MHz, 424 rows; 50 µs per row, measured). Whatever changes while a pass runs shows old
data in what was scanned before the change and new data after it. That is write against scan, not the
MCU's RAM; a full frame buffer on a bigger chip tears the same way if the write is not synchronised.

**The first reading (a scan along the rows, top to bottom) was wrong.** The user saw tearing on the
boundary between panes while a split moves, i.e. on a horizontal edge moving up and down, which that reading
says "hardly tears". A 30 fps phone video of the first round shows the moving horizontal edge at two
different heights in the same rows (left part, right part), 17.7 rows apart at the median = one frame of
motion, with a diagonal boundary of 0.73 rows per column (all frames; 0.69 is calculated for a column scan: 34.7 µs
per column against 50 µs per row written). That is a scan along x. Details, the confidence and the open
points: [VERDICT-22.md](VERDICT-22.md), "Where the panel scans". The measuring script is
[analyze_video.py](analyze_video.py) (takes the path of a video; the user's own video is private and is
not in the repo).

Consequences for the model: every write that lands in a pass leaves one boundary across the edge; its
height is the edge's motion since the last frame, its slant is the write time expressed in columns.
Writing in the scan's direction at the scan's speed (E2r) can avoid it; so can writing in the vertical
blanking (needs TE); the rest only makes it smaller (bursts, ramps, smaller steps).

### What was added

- `src/panel.rs`: `set_clock` (QSPI 40 / 80 MHz at run time), `window` / `color` (so a write can use
  0x3C, memory continuous write, listed in the datasheet and used by the SH8601 sibling driver, to
  fill one window with several pushes), `raw_read` (the read probe). The bus takes pushes of up to 120 rows.
- `src/main.rs`: `Renderer::frame` (the first round: bands of 60 rows through a ring of 20-row slots,
  bottom-up, changed parts only, paced) is kept for T0 and T5. New in follow-up 2:
  `edge_frame` (edge contents: the zone around the edge's old and new place is rewritten, cut into
  pieces in a given order: one row burst, or column strips left to right / right to left, optionally
  paced so that a piece goes out at the scan's speed, 34.8 µs per column; a hard edge or a ramp is a
  fill per row or column, `fill_edge`), `morph_frame` (the real morph as pieces: the pane edges' rows
  first / last, or column strips of 96), `wipe` (the geometry tests: one flat colour written as 20-row
  bands or 16-column strips over 40 ms).
- `src/demo.rs`: the parts (`PARTS`, `EMode`, `Order`, `Geo`), the edge helpers (`edge_pos256`, `disp256`,
  `coverage`, `morph_zone`), still pure (the host crate compiles it).
- `analyze_edge.py`: the edge-group table from the NUM lines; `analyze_tearing.py` (first round),
  `analyze_video.py`.

### The demo: the edge group, then the geometry tests (the cycle starts here)

34 parts. The edge group is 28 parts of 6 s on four contents; the six geometry tests follow (8 s).
The first caption line names the mode in plain words, the second the content. **KEY** = next part,
**BOOT** = hold (the part keeps running and does not advance; BOOT again releases), **KEY held 0.7 s** =
screen off / on. Edges move at constant speed, 17 rows per 30 fps frame (white or orange, up and down),
20 columns (white, left and right); the morph is the A3 move without rests.

| Mode | What it does | On which contents |
|---|---|---|
| **T0** as today | the whole 424 rows, top to bottom, 40 MHz, 33 ms frames: the reference | all four |
| **T5** rows paced, 80 MHz | the same, handed over at a row scan's speed (the first round's favourite); the morph at 20 fps | white up-down, morph |
| **E1** burst | only the rows (columns) that changed, one push; for the morph: rows around the two pane edges **first** (E1f) or **last** (E1l), then the rest | all |
| **E1h** burst at 80 MHz | the same at 80 MHz (above the datasheet's limit: check the picture) | white up-down |
| **E2** columns left to right, paced | the zone as 32-column strips, one every 1.1 ms, from the left (the morph: 96-column strips, not paced) | all |
| **E2r** columns right to left, paced | the same from the right | all |
| **E3a, b, c** soft edge | E1, with the edge drawn as a ramp 1, 2 or 4 steps long (a step = what the edge moves in one frame) | white up-down (a, b, c); orange and left-right (b) |
| **E4** burst at 60 fps | E1 every 16.7 ms: half-size steps | white and orange up-down |
| **E3+E4** | 60 fps with a 2-step ramp | white up-down |
| **G1 to G4** wipes | the lower 424 rows change colour as a wipe in a given order over 40 ms: rows top to bottom (G1), bottom to top (G2), columns left to right (G3), right to left (G4); black / warm white every 800 ms | scan geometry |
| **G5, G6** | static white, static grey, for filming the panel's own emission in slow motion | scan geometry |

What to film for the geometry tests and how to read the clips: [VERDICT-22.md](VERDICT-22.md), "The wipe
test". The TE-synchronised modes are still **not built** (TE is not reachable from the C6); neither is a lower
refresh (no documented command).

### Build, flash, rerun the numbers

```sh
cd spikes/c6-bringup
# The demo, starts in the edge group (no network settings: Wi-Fi is not created)
nix develop -c cargo build --release
nix develop -c ./flash.sh $PORT 60 monitor.log

# The numbers: every edge-group part for 1,050 frames, one summary line each (about 18 minutes;
# the geometry parts run 8 s). The run goes round again after the last part: stop capturing then.
OPENSHRIMP_TEARBENCH=1 nix develop -c cargo build --release
nix develop -c ./flash.sh $PORT 1100 results-22/tearing/bench2-raw.log
python3 analyze_edge.py results-22/tearing/edge-bench-summary.txt     # markdown table and the calculated chances
# (*.log is git-ignored; results-22/tearing/edge-bench-summary.txt is the committed copy of the NUM lines,
#  edge-table.md the table made from it; the first round's are bench-summary.txt and tearing-table.md)
# (OPENSHRIMP_START_PART=26 starts at a later part, 0-based, for quick reruns of one)

# The video measurement (the video is the user's and private; pass its path, do not copy it here):
nix shell nixpkgs#ffmpeg -c ffmpeg -v error -i VIDEO -vf format=gray -f rawvideo - | python3 analyze_video.py WIDTH HEIGHT

# The read probe (log lines `NUM|readprobe|...`)
OPENSHRIMP_READPROBE=1 nix develop -c cargo build --release
```

`flash.sh` leaves a monitor running until its timeout: wait for it to end (or stop `espflash`)
before the next flash, or the port is busy.

### Limits

No TE measurement, no read-back, nothing sees the panel: every statement about what is visible
needs the user's eyes. The scan geometry (along x, right to left) is an inference from a phone video, not a
measurement of the panel (no TE, no read-back); the per-frame chances are calculations. The paced modes assume a
constant scan speed (16.7 ms per 480 columns) and a front that runs at the pace (the first round's paced morph does
not: pushes run up to 10 ms late; the edge group's strips keep their schedule within 15 µs). Frame pacing numbers are intervals between frame starts at 1 ms resolution of the loop
(p50 33.0 ms is exactly 30 fps); "late" is more than 5 ms over the target period.
