## Verdict: yes, the C6 can morph text: draw in-between sizes by bilinear scaling from the nearest larger baked size, snap at rest. The tearing the user saw is write-versus-scan timing: it cannot be synchronised away on this board (the panel's TE signal is not wired to a pin), partial writes hide it on some content, and a write paced to the scan speed may remove it (the user's eyes decide).

(Proposed final comment for #22, to be posted after the user has looked at the board. Code and raw numbers: [`spikes/c6-bringup/`](https://github.com/FreshlyBrewedCode/openshrimp/tree/spike/22-scaled-glyphs/spikes/c6-bringup) on `spike/22-scaled-glyphs`, never merges; demo, rerun recipe and limits in its README.)

**Answer.** A text run (and the shrimp glyph) can be drawn at any size between two baked sizes, at sub-pixel positions, with opacity, in fixed-point maths only. Scaled text costs about 1.3 to 2 times as much to draw as crisp text. A morph frame of two panes (the whole 480×424 area below a caption, with label, value, shrimp, bar and detail line all moving) takes **26.9 to 29.2 ms** with the recommended filter, against 24.7 ms for the same frame with content that jumps and 33.3 ms of budget. With the WebSocket link up and two messages a second arriving, the 1,590 morph frames of the recommended filter (fast and slow runs) were drawn at **p50 33.0 ms, p99 35.6 ms, max 38.4 ms, with 0.06 % of them more than 5 ms late**; all 4,939 frames of every filter except blend: p50 33.0, p99 35.3, max 38.4 ms, 0.02 % late. Where it does not fit: four panes all morphing across the whole screen cost 34 to 37 ms per frame (27 to 29 fps), and the "blend of two sizes" filter does not fit a two-pane frame at 30 fps at all.

**Confirmed by the user's eyes on the panel:** the morph looks good, and the scaling filters can hardly be told apart. So the filter choice below rests on cost and on the brightness-steadiness test, not on a difference anyone sees, and bilinear from the nearest larger baked size stands.

**Recommendation.**

- **Filter: bilinear, from the nearest larger baked size** (always a downscale, scale factor between the two baked sizes and 1). Same cost as bilinear from the nearest size, and softer only where the other one is: scaling *up* from a smaller size is blurrier (in the still comparison and in the zoomed host render) and the nearest-size rule switches its source in the middle of the morph, a small brightness step on every glyph. Blend of the two neighbours costs 1.4 to 1.9 times the render time and measures no steadier. Nearest neighbour (the cheapest: about +2 ms render on an 80-unit pane against +3.5 ms for bilinear) shows jagged edges on large text in the host render; keep it only as the fallback when a frame would not fit.
- **Source-size rule:** take the smallest baked size that is at least the target size, from *all* baked sizes of that style, not only the two at the ends of the morph. Tested ratios (target / source): 0.64 to 1 for the value, 0.75 to 1 for the label, 0.5 to 1 for the shrimp. Below about 0.5 a 2×2 bilinear skips source pixels and thin strokes would flicker: the type scale's own steps (about 1.2 to 1.3× apart) keep the ratio above 0.75 as long as the source comes from the whole scale. Not tested below 0.5.
- **Snap at rest:** at exactly a baked size and a whole-pixel position the old crisp blit runs. The scaled path at scale 1 and a whole-pixel glyph origin gives the same pixels, but its glyph origins stay fractional (advance widths are in 1/16 px) where the crisp path rounds each glyph, so the last moving frames can differ from the rest frame by up to half a pixel per glyph: that small shift is the snap the user will see, if any.
- **No extra baked sizes are needed for the morph itself.** In-between sizes come from the larger end; the type scale you already bake is enough. What this demo baked beyond spike #9's two sizes: Medium 20, 24; SemiBold 40, 56; shrimp 48, 96 = **186 KB** (the six text and icon sizes total 445 KB, of the 259 KB before). Flash cost is roughly 30 bytes per px² of font size for the 96-character set (88 px: 227 KB, 56 px: 94 KB, 24 px: 18 KB); the whole value scale of the design README would be around 0.85 MB with full ASCII at every size, much less if the biggest sizes only carry digits and the letters the widgets use (an estimate, not baked). RAM: none for the blit (no heap; two 180-byte rows on the stack per glyph).

## Numbers (40 MHz QSPI, 160 MHz CPU, release build, opt-level 3 + LTO, same method as the #9 tables)

"Render" is CPU time to draw the band(s); "pipelined" is render and wire together with two band buffers (60 lines), as in #9. Each cell is an average over 5 to 20 runs. "Crisp" is the old blit at a baked size; the scaled rows draw the same content mid-morph (e0.5 and e0.9: eased position 50 % and 90 %, where the glyphs are largest while still scaled).

| What | Crisp, render / pipelined ms | NN larger | Bilinear larger | Bilinear nearest | Blend |
|---|---|---|---|---|---|
| Text line 360×44, 19 characters (27.3 px against baked 32) | 0.78 / 2.47 | 1.04 / 2.73 | **1.60 / 3.30** | 1.69 / 3.39 | 2.95 / 4.65 |
| same, 50 % opacity | n/a | n/a | 1.65 / 3.35 | n/a | n/a |
| Value "Working" 400×110 (72.4 px against baked 88) | 2.47 / 5.76 | 2.76 / 5.59 | **4.25 / 6.56** | 4.24 / 6.56 | 7.99 / 10.35 |
| Shrimp 70 px (from 96), 100×100 | n/a | 0.97 / 1.91 | 1.46 / 2.28 | 1.45 / 2.28 | 2.62 / 3.26 |
| Pane of 80 units, 480×160, e0.5 | 5.61 / 10.53 | 7.53 / 10.80 | **9.09 / 11.84** | 8.77 / 11.54 | 12.72 / 15.39 |
| same, e0.9 | | 7.97 / 10.91 | 9.83 / 12.44 | 9.52 / 12.15 | 13.85 / 16.30 |
| Four panes of 120 px, all morphing, full screen 480×480, e0.5 | 19.48 / 26.65 | 24.72 / 28.80 | **30.09 / 34.28** | 28.94 / 33.14 | 44.92 / 49.34 |
| same, e0.9 | | 26.65 / 30.73 | 32.90 / 37.09 | 31.69 / 35.91 | 49.32 / 53.73 |
| The demo frame, two panes, 480×424, e0.5 (snap: 16.45 / 24.65; at rest: 13.16 / 23.96) | | 17.92 / 24.71 | **21.10 / 26.86** | 21.11 / 26.87 | 29.54 / 34.30 |
| same, e0.9 (snap: 16.45 / 24.67) | | 19.05 / 26.39 | 22.73 / 29.19 | 22.75 / 29.17 | 32.31 / 37.46 |

Reading it: scaled text costs about 1.1 to 1.3× (NN), 1.7 to 2.1× (bilinear) and 3.2 to 3.8× (blend) the render time of crisp text; a whole pane, which also holds fills, the bar and the shrimp, goes up by 1.3 to 1.9 ms pipelined with bilinear. The full-screen worst case is **render-bound, not wire-bound** (render 30 to 33 ms against 23 ms on the wire), so it is where a faster CPU (the S3 at 240 MHz) or less drawing (below) helps. The scaled blit at exactly the baked size and a fractional position (the pure overhead of the scaled path) costs 1.99 ms on the text line against 0.78 crisp.

Frame pacing of the real demo loop, target 33.3 ms (30 fps), frames drawn while something moved, **WebSocket link up** (Wi-Fi power save at the default, test server sending a message every 500 ms, 782 messages in the 400 s run, each redrawing the working pane's detail line) and the same without the link:

| Part (filter) | Frames | p50 / p95 / p99 / max ms, link up | Frames > 5 ms late, link up | Busy (render + wire) avg / max ms, link up | p99 / max ms, no link |
|---|---|---|---|---|---|
| A1 snap | 407 | 33.0 / 34.0 / 34.2 / 35.8 | 0 % | 25.0 / 29.6 | 34.0 / 34.0 |
| A2 NN larger | 400 | 33.0 / 34.0 / 34.7 / 36.9 | 0 % | 26.5 / 33.8 | 34.0 / 35.0 |
| **A3 bilinear larger** | 400 | 33.0 / 34.2 / 35.6 / 36.5 | 0 % | 29.0 / 35.2 | 34.0 / 34.0 |
| A4 bilinear nearest | 400 | 33.0 / 34.0 / 35.2 / 36.4 | 0 % | 28.5 / 35.0 | 34.0 / 35.0 |
| A5 blend | 366 | 36.4 / 41.7 / 44.0 / 45.0 | **37 %** | 36.0 / 44.1 | 39.6 / 40.4 |
| B1 bilinear larger, slow | 1190 | 33.0 / 34.1 / 35.7 / 38.4 | 0.1 % | 29.1 / 37.6 | 34.0 / 35.0 |
| B2 bilinear nearest, slow | 1190 | 33.0 / 34.2 / 35.3 / 36.6 | 0 % | 28.5 / 34.9 | 34.0 / 35.0 |
| B3 blend, slow | 870 | 36.4 / 41.7 / 44.6 / 45.8 | **37 %** | 35.9 / 44.6 | 39.6 / 39.6 |
| B4 NN larger, slow | 952 | 33.0 / 34.0 / 35.0 / 35.8 | 0 % | 26.5 / 33.7 | 34.0 / 34.0 |

(The "no link" figures are one 200 s run of the final demo build, which does not start Wi-Fi: all non-blend parts have p50 33.0, 0 % late. Blend runs at about 28 fps in both. Intervals are between consecutive drawn frames; the first frame of each move is not counted. A message's own redraw is part of the next frame; message to flushed on the board was p50 43 ms, because it waits for the next frame tick, with a 383 ms maximum seen once. Heap with the socket open: 153 KB free, as in #9. Every pacing number above is from the code with an absolute frame schedule: the first runs scheduled each frame from the wake-up time and ran at 34 to 35 ms, because the wait rounds up to whole milliseconds; fixed.)

### Brightness steadiness of the filters (host test, same Rust code, "Working", white on black)

The total ink of a run should stay proportional to size² while the size changes and constant while the run moves by sub-pixels. A step between neighbouring sizes is a pop, a spread across sub-pixel offsets is shimmer.

| Filter | Range of ink/size² from 56 to 88 px | Largest step between sizes 0.5 px apart | Spread over sub-pixel offsets at 72 px |
|---|---|---|---|
| NN from larger | 4.0 % | 2.53 % | 2.29 % |
| **Bilinear from larger** | **1.0 %** | **0.74 %** | 0.43 % |
| Bilinear from nearest | 1.5 % | 1.06 % | 0.43 % |
| Blend | 1.6 % | 1.17 % | 0.32 % |

This says nothing about how soft the result looks, only that bilinear removes the flicker of nearest neighbour and that bilinear from the larger size is the steadiest of the four.

## What rests on numbers and what needs the user's eyes

**On numbers (measured here):** every cost and frame time above; that the loop keeps 30 fps with the link up for the recommended filter; that the button logic (pause, next, screen off and on) runs (checked with injected events, 5 events, all logged); that the brightness of a moving run is steadier with bilinear (host test). No panic or reset appears in the logs of the final builds (about 25 minutes of running in total).

**Seen by the user:** the morph looks good, and the filters (A2 to A5, B1 to B4) can hardly be told apart. **Not commented on:** the softness during the slow moves, the shrimp at small sizes, text crawling against the pane edges, dark text on the warm-white pane while a line fades, whether 30 fps is enough. These stay open; none of them blocked the verdict.

**Buttons:** KEY short press = next part, BOOT = pause / resume, KEY held 0.7 s = screen off / on. The injected-event test does not exercise the physical buttons: that BOOT and a KEY short and long press arrive as intended is for the user to confirm.

## Tearing

**What the user saw.** Visible tearing on moving high-contrast edges between the two panes, assumed to come from the C6's limited frame buffer.

**Cause: write against scan timing, not the C6's RAM.** The panel (CO5300) has its own frame memory and scans it out by itself, 60 Hz typical (CO5300 datasheet and the module spec; this is the typical value, not a measurement: the panel cannot be read). We write a frame over the wire in 21 to 24 ms, top to bottom, and nothing ties the two together. Whenever the scan beam overtakes the write part-way through a refresh, that refresh shows new rows above the crossing and old rows below it. A bigger chip with a full frame buffer would tear the same way if its write were not synchronised. (RAM does matter indirectly: with 60-row bands, rendering and writing overlap, so the write front only moves as fast as the slower of the two; the real morph is render-bound at 22 ms.) A horizontal edge moving up and down hardly shows a tear (the crossing just puts the edge at an in-between height); a vertical edge moving sideways shows it as a kink, as do text and the shrimp.

**Can it be synchronised to the panel? Not on this board as it is.**

- The panel has a tearing-effect (TE) output (module pin 21; our init already enables it, 0x35), but on the board it goes to the display connector pin 3 and from there **only to a test point (TP20), not to any ESP32-C6 pin**. Source: the Waveshare schematic, sheet 1. The S3 board's schematic is the same (LCD_TE ends at a test point).
- Reading the scan line (command 0x45) over the bus would also give the phase. It does not work: 203 reads (datasheet framing, 0 to 16 dummy clocks, 2 and 5 MHz, six registers) all returned 0xFF, as in spike #9. Cause not found.
- The panel's refresh rate cannot be lowered with documented commands (the datasheet describes only the user command page; timing is on vendor pages it does not document). Not touched.
- So no TE period or jitter was measured, and the TE-synchronised modes (T1) were **not built**. Without any feedback there is no way to lock the write to the scan from the C6's side.

**What was tried.** One mode per row; the demo shows each on four contents (a white edge moving left and right, a white and an orange edge moving up and down at 20 px per frame, the real morph). All numbers: 1,050 frames per row, 40 MHz unless stated, release build; "busy" is render plus wire for one frame, "write" is from the first pixel push to the last byte on the wire, times after the start of the frame; pacing is the interval between frame starts (target 33.3 ms, 50 ms for the paced morph); "late" is more than 5 ms over target. "Scan crosses the write" is a **calculation** (60 Hz, beam reads the rows in 95 % of a refresh, constant-speed write front, start phase uniform): the share of start phases in which some refresh would show part old, part new rows.

*Vertical white edge (the clearest tear):*

| Mode | Busy p50 (render + wire) | Write span (starts to ends) | Rows / KB sent | Frame pacing p50 / p99 / max, late | Scan crosses the write |
|---|---|---|---|---|---|
| T0 plain (as today) | 22.1 ms (4.3 + 21) | 21.4 ms (0.6 to 22.0) | 424 / 397 | 33.0 / 34.0 / 68.0 ms, 0.19 % | 44 % |
| T0r bottom to top | 22.0 ms | 21.8 ms | 424 / 397 | 33.0 / 35.0 / 68.0, 0.29 % | 100 % |
| T2 changed parts only | 11.8 ms (4.3 + 6.7 to find the change) | 10.2 ms | 424 / 41 | 33.0 / 35.0 / 67.0, 0.29 % | 22 % |
| T3 80 MHz | 11.9 ms | 11.2 ms (0.6 to 11.8) | 424 / 397 | 33.0 / 34.0 / 67.0, 0.29 % | 17 % |
| T4 80 MHz, changed only | 11.6 ms | 10.0 ms | 424 / 41 | 33.0 / 34.0 / 67.0, 0.19 % | 24 % |
| T5 80 MHz, paced 15.8 ms | 14.6 ms | 13.9 ms (0.7 to 14.6) | 424 / 397 | 33.0 / 34.0 / 44.3, 0.10 % | 1 % |
| T6 paced, sweeping 14 to 20 ms | 15.5 ms | 14.7 ms | 424 / 397 | 33.0 / 34.0 / 41.2, 0.10 % | 4 % (at its median pace) |

*White and orange edge moving up and down (identical numbers for the two colours):* T0 22.5 ms busy, write 21.4 ms, 44 %; T0r 21.5 ms, 100 %; **T2 and T4: 17 rows and 15 KB per frame instead of 424 rows and 397 KB, write 2.4 ms, busy 8.7 ms** (4.2 ms of it finding what changed); T3 12.3 ms busy, write 11.2 ms, 17 %; T5 14.8 ms, write 13.9 ms, 0 %; T6 15.6 ms. Pacing p50 33.0 ms and p99 34 ms in every row; late 0.1 to 0.4 % (one or two single skipped frames of 65 to 68 ms per 1,050; cause not looked into).

*The real morph (A3 without rests):*

| Mode | Busy p50 (render + wire) | Write span (starts to ends) | Rows / KB sent | Frame pacing p50 / p99 / max, late | Scan crosses the write |
|---|---|---|---|---|---|
| T0 plain (as today) | 28.2 ms (22.1 + tail) | 23.9 ms (3.8 to 27.7) | 424 / 397 | 33.0 / 35.0 / 58.8 ms, 0.10 % | 59 % |
| T0r bottom to top | 28.0 ms | 26.9 ms | 424 / 397 | 33.0 / 34.0 / 55.3, 0.10 % | 100 % |
| T2 changed parts only | 29.4 ms (22.1 + 5.1 to find the change) | 24.5 ms | 300 / 239 | 33.0 / 34.0 / 56.4, 0.10 % | 62 % |
| T3 80 MHz | 25.1 ms | 20.9 ms (3.8 to 24.7) | 424 / 397 | 33.0 / 34.0 / 52.1, 0.10 % | 41 % |
| T4 80 MHz, changed only | 29.4 ms | 24.4 ms | 300 / 239 | 33.0 / 34.0 / 52.1, 0.10 % | 62 % |
| T5 80 MHz, paced, **20 fps** | 34.7 ms (24.7 render) | 16.0 ms (17.4 to 34.2) | 424 / 397 | 50.0 / 51.0 / 51.0, 0.00 % | 12 % |
| T6 paced sweep, **20 fps** | 35.0 ms | 16.7 ms | 424 / 397 | 50.0 / 51.0 / 51.0, 0.00 % | 16 % (at its median pace) |

**What the numbers say.**

- **A write the scan can never cross has to take about as long as the scan.** Calculated: if the write front runs at the speed of the beam (14.0 ms for the 424 rows written here), every refresh sees either all old or all new rows, at any start phase, with no synchronisation at all. 11 ms (T3) is crossed in 16 % of the phases, 21 ms (T0) in 44 %, 24 ms in 60 %; always when written bottom to top against a top-to-bottom beam. This is the one no-TE idea that could work; it needs a fast wire (so 80 MHz) and a renderer that keeps up. It is **not proven**: it needs the user's eyes and a panel refresh rate that is really close to 60 Hz.
- **80 MHz** halves the wire time: 424 rows in 11.2 ms measured (10.2 ms on the wire by calculation), and the ESP32 side runs it without error (the panel cannot acknowledge anything, so this says nothing about whether it reads the data right). It is outside the datasheet (write clock at least 20 ns = 50 MHz at most), so whether the picture stays intact is for the user's eyes. For the morph it helps little (25 against 28 ms busy), because the morph is render-bound.
- **Changed parts only** (hash per 32-px chunk of every row; a real renderer would take the dirty region from its display list instead, so the 4 to 7 ms of finding the change here is a measuring device, not a cost to expect) shrinks a moving edge to 17 rows: the part of the picture that can tear is then 17 rows, which is invisible by reasoning (the user to confirm). A moving vertical edge still touches every row (41 KB in a narrow strip, write 10 ms), so it still tears. The morph changes 300 of 424 rows: no gain, and 1.2 ms more.
- **Paced** (T5, T6): the rows are handed to the panel at a set speed (20-row bands, one window and then memory-continuous-write pushes). The edge content keeps to the schedule within 0.4 ms. The real morph cannot: the CPU needs 25 ms to render it plus pushes, the ring of band buffers holds 240 rows, so the front lags (write 16 ms instead of 14, pushes up to 10 ms late) and the frame rate has to drop to 20 fps (exactly three refreshes). Calculated 12 % rather than 0, and that assumes a straight front it does not have.
- **30 fps against 60 Hz:** each frame sits exactly two refreshes after the last only if the two clocks agree; they are unrelated, so the phase (and with it where a tear shows) wanders. Without TE nothing can be locked.
- **If TE were available (calculated, not built):** starting the write 1.9 to 11.2 ms after the scan passes row 0 (a window about 9 ms wide) makes the 21 ms write of the edge frame never crossed at 40 MHz (T1); for the morph the window is 1.9 to 8.7 ms; at 80 MHz it is 0 to 1.8 and 4.6 to 16.6 ms for the edge. With TE the pulse can also be moved to a chosen line with command 0x44.

**What rests on numbers or calculation, and what needs the user's eyes.** Numbers (measured): every time, row count, frame interval above; that the ESP-IDF SPI driver runs the 80 MHz writes; that no panic or reset occurred in 28 parts, 29,400 frames. Calculation: every "scan crosses the write" figure, the 60 Hz, the TE windows. **Eyes needed:**

1. **Is the picture intact at 80 MHz** (T3 to T6): no sparkle, wrong colours, shifted or garbled bands? If not, 80 MHz and everything paced are out.
2. **Direction.** Vertical edge, T0 against T0r. We assume the scan runs top to bottom, so T0r should look clearly worse. If T0r looks better, the scan runs the other way and every top-to-bottom statement above flips.
3. **Changed parts only (T2)** on the up-and-down edges: is the tearing gone? On the vertical edge: still there?
4. **Paced (T5)** on the vertical edge: tear-free, or less than T0 and T3? In T6 the caption shows the pace (14 to 20 ms): at which values does the tear disappear?
5. **The real morph:** T0 against T3 against T5. Is T5 at 20 fps better than the tear, or is the lower rate worse?
6. Does the tear in T0 show all the time, or come and go as the phase wanders?

## For the Rust renderer in wave 2: tearing

- **Plan for TE.** Without it the tearing cannot be fixed, only hidden. The renderer needs a "frame start" hook (an interrupt on the TE pin that wakes the render task) and should start the write right after it, top to bottom, with the write finishing within one to two refreshes. With TE the safe start window for a 21 ms write is about 9 ms wide; for writes under one refresh it is wider.
- **Write top to bottom, never bottom to top**, unless the eyes test (2) says the panel is the other way up.
- **Send only what changed.** Take the dirty region from the display list (old and new boxes of the elements that moved). A move of an edge or a pane is a few rows; the tear region shrinks to them. Where nearly everything moves (the morph), this does not help.
- **Keep render and wire decoupled where RAM allows**, so the write runs at wire speed: a full frame buffer (the S3 can hold one in PSRAM) makes the write time independent of rendering. That alone does not remove tearing; it makes TE sync possible and a rate-matched write feasible.
- **Fallback without TE: a rate-matched write**, only if the eyes test (4) says it works and the panel really is at 60 Hz: 80 MHz, bands of about 20 rows, 0x3C continuous writes, the first band started once enough bands are rendered ahead. Needs ring memory for about (render time minus write time) of band data (about 180 rows on the C6 for the morph, which it does not have).
- **Frame period = whole number of refreshes** (30 or 20 fps for a 60 Hz panel).
- **Do not count on a lower panel refresh** (no documented command) or on reading the panel back.

## For the S3 board

The S3 schematic shows the same as the C6: **LCD_TE goes to a test point, not to a GPIO** (display connector J4 pin 3). First checks when it arrives: (1) is the test point reachable with a fine wire, and which GPIO is free (the GPIO table on sheet 1)? Wire it, count its edges: the TE period and its jitter are then measured, not assumed, and so is the 60 Hz. (2) Run the read probe (`OPENSHRIMP_READPROBE=1`) on that board: the panel is the same family and the scan-line read may or may not work there. (3) If TE comes through, build T1 first: a GPIO interrupt on the rising edge notifying the render task, the write starting 2 to 9 ms later (or the TE pulse moved with 0x44), and repeat the tearing group. (4) For the product, route TE to a GPIO on the board, and ask for the panel's real vertical timing (blanking, scan direction) from the module maker. (5) The S3 has a faster CPU (240 MHz) and PSRAM for a full frame, which is what a paced or TE-synchronised write wants; both are expectations, not measurements.

## For the Rust renderer in wave 2: the morph

- Implement exactly this: per run a source choice (nearest larger baked size), scale and inverse scale in 16.16, glyph origin in 1/256 px, then for each destination row one vertical blend of two source rows into a small byte row (about the source width) and a 2-tap horizontal pass that composites into the band; skip empty taps early. Opacity is one extra multiply on the coverage. Positions stay fractional only while moving and snap to whole pixels at rest.
- The shrimp is the same blit on an alpha bitmap baked at two sizes (48 and 96 px here); colour and opacity from the state.
- The bar and pane edges would need sub-pixel coverage on their edges to avoid the one-pixel crawl (the rounded-rect code takes whole-pixel edges today); not done here.
- The budget limit is rendering, not the wire. Before a four-pane morph on the S3: redraw only what changed (an element's old and new box, not the whole region; the fills of a pane that only moves need no re-render of its text if the text band is cached), draw bands that contain no scaled text on the cheap path, and fall back to NN or to a snap when a frame would exceed 30 ms (the lab already knows how many panes move). The S3's clock (240 MHz against 160) should bring the full-screen case near 25 to 28 ms; that is an expectation, not a measurement.
- Keep kerning out of the scaled path until the baker handles GPOS (see #9); advances are scaled from the baked advance widths and rounded in 1/256 px.
- Baker: emit the whole type scale as the families and let the layout engine's step sizes be the sources; no morph-specific sizes. For big sizes consider digit-only sets.
- The font bitmaps live in flash and are read through the cache; the 8-bit alpha rows are small enough that it did not show up as a bottleneck here.

## What was not done

Not tried: scale ratios below 0.5 (a morph from the "strip" size to a "full" one with only the end sizes baked), other fonts or tracking, four panes morphing in the real loop (only the benchmark), power draw with the animation running, and anything on the S3 (the S3 board was only read about: its schematic).
