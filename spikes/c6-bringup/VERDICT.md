## Verdict: Rust on ESP-IDF with our own band renderer is viable on the C6. Build the S3 firmware the same way.

(Proposed final comment for #9. Code and full tables: [`spikes/c6-bringup/`](https://github.com/FreshlyBrewedCode/openshrimp/tree/spike/9-c6-bringup/spikes/c6-bringup) on `spike/9-c6-bringup`, tag `spike/9` when the branch goes. Guide: `docs/agents/firmware.md`.)

**Answer.** Yes. `esp-idf-svc` (Rust std on ESP-IDF 5.5.2) drives the C6 board's CO5300 AMOLED with our own band renderer, no LVGL. A full 480×480 frame takes 24.3 ms (41 fps) and a text line 2.5 ms. Wi-Fi and a WebSocket client run next to it on one core: a message redraws a text line on the board in 4 ms, the animation keeps its 30 fps, the heap does not drift over a 4-minute soak, and the client reconnects within 1.3 s of the server coming back. The picture was confirmed by the user's photo (orientation right, text crisp, anti-aliasing good).

**What it means for the S3 (the real target).** Nothing found here is C6-specific except the pin map. The S3 has two cores and (on this board, per ADR 0001) PSRAM, so Wi-Fi tasks should not steal time from the render loop the way they do on the C6's single core, and a full frame buffer should fit. Both are expectations, not measurements. The wire (QSPI to the panel) is the bottleneck on both. What carries over: the crate layout, the renderer, the band/pipeline numbers, the WebSocket client and the event loop. What must be redone: the toolchain (Xtensa via `espup` in the flake), the pins (check Waveshare's S3 demo constructor, not its `user_config.h`) and the buttons (from the S3 schematic).

### Numbers (40 MHz QSPI, 160 MHz CPU, release build)

| | Result |
|---|---|
| Full redraw 480×480, pipelined | **24.3 ms (41 fps)** with 60-line bands; render ~9 ms, almost fully hidden behind the 24 ms wire |
| Band height 8 / 16 / 32 / 48 / 60 | 30.0 / 26.5 / 24.8 / 24.5 / 24.3 ms (2 buffers: 15 / 30 / 60 / 90 / 113 KB) |
| Partial: 80-unit pane / 40-unit strip / text line / bar | 9.7 / 5.0 / 2.5 / 0.7 ms |
| Wi-Fi start / connect request to IP | 0.1 s / **8.5 s** (9 boots: 8.50–8.58 s; was ~46 s) |
| Wi-Fi up → WebSocket open | **19–25 ms**; boot to open 20.3 s |
| Message → text line redrawn and flushed, on the board | **p50 4.1 ms**, p95 4.8, max 12 (pane of 80 units: p50 11.1, max 22) |
| Message round trip (server send → ack back), 120 messages at 5/s | Wi-Fi power save default: p50 **75–77 ms**, p95 125–128, max 180–235. Power save off: p50 **9.4 ms**, p95 19–22, max 59–61 |
| Burst of 20 messages at once | naive (one redraw each): 59–71 ms median on the board, animation stalls 135–164 ms. One redraw per batch: 21–27 ms, stall 80–83 ms |
| Frame pacing, socket open, nothing arriving | p50 34.0, p95 35.0, p99 35.0, max 35–40 ms (idle with no link, phase 2: p99 42.4, max up to 62) |
| Frame pacing at 2 / 5 messages/s (text line) | p99 35.0–35.7 / 36.1, max 38 / 42 ms; 0 % / 0.8 % of frames > 5 ms late |
| Frame pacing at 5 messages/s (80-unit pane) | p99 37.0, max 50 ms, 1.1 % late |
| Frame pacing, 4 min at 2 messages/s | p99 35.1, max 50 ms, 0.2 % late |
| Heap: boot / + band buffers / + Wi-Fi up / + socket open | 345 / 222 / 164 / 153 KB free |
| Heap during traffic, and the 4-minute soak (480 messages) | 146.4–147.2 KB free; start → end **147,248 → 147,216** and **146,416 → 146,412** bytes (two runs): no drift. Min free 136.4 KB after five uncoalesced bursts, 140.8 KB after batched ones |
| Reconnect after the test server was killed and restarted (4 tries, down 3 / 10 / 10 / 30 s) | back **0.1–1.3 s** after the server was up; worst case ~6 s by design (1 s retry + 5 s connect timeout). The display kept animating (293–294 frames per 10 s, a 55–65 ms frame once per 10 s) |
| App image | 1.65 MB with the network client (phase 1 without: 1.44 MB); fonts 259 KB of it |

Frame pacing is per 10 s window (~293 frames), "late" is more than 5 ms past the 33.3 ms target; p50 is 34.0 because the loop ticks in whole milliseconds. Round trips include both Wi-Fi hops and the ack's send; "on the board" is the board's own clock from receipt in the WebSocket task to the end of the last band transfer. Tables per phase and the rerun recipe: README.

### What was wrong in phase 1

The screen stayed dark because the panel's chip select was on **GPIO 5**, copied from a stale `BSP_LCD_CS` define in Waveshare's ESP-IDF demo. The demo really uses its constructor default, **GPIO 15**, and so do the Arduino demos, XiaoZhi and community firmware. Every SPI call "succeeded" and the timings looked sane, so the log hid it. Fixed to 15, plus ALDO1–4 forced on and a software reset before sleep-out; the board boots with a white/orange test pattern so a glance confirms the link. The phase-1 wire timings stand. The 80 MHz figure (13.7 ms) was taken with the wrong CS and is void until checked with eyes on the screen.

### Buttons

Three buttons on the top edge are readable by firmware, and there is **no reset button** (EN only has an RC network):

| Button | Pin | Reads as |
|---|---|---|
| BOOT | GPIO 9 (10 K pull-up) | 0 = pressed; strapping pin, held at reset it enters download mode, otherwise an ordinary input |
| PWR | AXP2101 PWRON, buffered and inverted onto GPIO 18 | 1 = pressed (idle 0, confirmed on the board); the PMIC keeps the long press (power off) |
| KEY | GPIO 10 (10 K pull-up) | 0 = pressed; no side effects |

The KEY press toggles the screen (off = brightness 0, display off, sleep in, in 19 ms; on = sleep out, redraw, display on, in 173 ms). **The user confirmed on the board that the KEY toggle works.** For the product's up / select / down use short presses only, with KEY as the most useful one. The S3 board's buttons must be re-checked from its own schematic.

### What was not measured

- **Wi-Fi drop and rejoin.** The AP can't be switched from here. The code answers a disconnect event with an immediate reconnect and has a 5 s link check as a backstop; only the boot-time path ran.
- **Power**: draw with the screen on, the screen asleep, Wi-Fi power save on or off. The round-trip cost of power save (75 ms vs 9 ms) is known; its power gain is not.
- `wss://` (TLS): the test used plain `ws://`. Messages were under 200 bytes; large or fragmented ones and sustained rates above 5/s were not tried. Runs lasted 10 minutes, not hours.
- Why a Wi-Fi connect takes three attempts (first dropped 50 ms after association, second finds nothing, third works; the same on all 9 boots, a channel hint didn't help). Cause not found. It costs 5 s of the 8.5 s.
- Panel at 80 MHz, what the panel shows while asleep and after waking (the display is write-only), touch, audio.

### Findings worth keeping

- **A server message sent the instant the socket opens reaches the app 10 s late** (every boot, exactly 10 s). Sending it after the device's `hello` has no delay. Probably the first data sits in the client's handshake buffer until the next poll. The hub should speak only after `hello`, which it needs anyway to learn the profile.
- **Drain bursts in batches.** One redraw per message stalls the animation 135–164 ms for 20 messages; one redraw per batch halves that. Do it in the real event loop.
- **Wi-Fi power save is a product decision.** Default modem sleep costs ~65 ms per message; for an interactive device that is visible. Keep the radio awake while something is on screen, sleep when idle.
- `BlockingWifi::connect` waits 10–15 s per attempt and the old code ran two scans first: that was the 46 s. Use events and retry at once; no scans when credentials are known.
- `esp-idf-svc` 0.54.2 / `esp-idf-hal` 0.48 / `esp-idf-sys` 0.39 (Nov 2026) build and run on ESP-IDF 5.5.2. The raw bindings cover `esp_lcd` (no C component for the panel); the WebSocket client is one `extra_components` entry.
- **Black on orange looks maroon on the photo.** Not a renderer bug: full coverage is exactly #000000 and the RGB565 blend is exact per channel. At 32 px only ~45 % of a glyph's ink pixels are fully covered, and the anti-aliased edges over orange are dark orange-browns; AMOLED halation around thin strokes adds to it. A warm-white strip with black text is on screen for comparison. If it still bothers people: stem darkening for dark-on-light text, or a heavier weight on strips.
- fontdue reads only the legacy `kern` table; Space Grotesk kerns via GPOS, so no kerning is baked. The real font baker needs a shaper at bake time.

### Recommendations for wave 2

1. **Keep `esp-idf-svc`**; no reason to move to `esp-hal` for these chips.
2. **Pin the nightly.** `nightly-2026-11-25` can't build std for `espidf` (libc 0.2.191 changed newlib's `stat`); `nightly-2026-09-25` works. Bump the pin deliberately.
3. **Band height 32 lines** on the C6 (60 KB for two buffers), within 2 % of 60 lines. On the S3, full frames from PSRAM per ADR 0001.
4. **Event loop**: one channel from the WebSocket task, KEY and timers into the render loop; batch redraws; ack after the flush. This spike's loop is the template.
5. **Wi-Fi**: event-driven connect, power save as a setting the hub can change at runtime (the spike's `ps` message does), a channel hint only if the S3 shows the same three-attempt connect.
6. **Hub**: wait for `hello`; expect reconnects (a closed port may time out in 5 s rather than refuse); the device reconnects by itself, the hub should resend the current scene on every `hello`.
7. **S3 port first**: Xtensa toolchain in the flake, boot with the test pattern, ask for a photo before trusting anything. Then rerun the link numbers on the S3 (the script and recipe are in the README), re-check 80 MHz QSPI with eyes on the screen, and try full-frame rendering from PSRAM.
8. **Fonts**: a GPOS-aware baker and a smaller glyph format (8-bit alpha costs 227 KB for the 88 px face alone; try 4-bit or RLE).

### Changes to the ADRs

- **ADR 0005 → accepted:** S3 main target, C6 bring-up; firmware base ESP-IDF via `esp-idf-svc` (confirmed on the C6, link included). Add the board facts (CS 15, ALDO3 as panel reset, 2.4 GHz only, three buttons), the nightly pin, and the link numbers above.
- **ADR 0001:** no change in direction. Our renderer is fast enough (render < 40 % of the wire time), so LVGL isn't needed. Add: band height 32 on the C6; the font baker needs GPOS kerning.
