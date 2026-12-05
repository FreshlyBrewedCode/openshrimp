## Verdict: yes, the C6 can morph text. Draw in-between sizes by bilinear scaling from the nearest larger baked size, snap to the baked size at rest.

(Proposed final comment for #22, to be posted after the user has looked at the board. Code and raw numbers: [`spikes/c6-bringup/`](https://github.com/FreshlyBrewedCode/openshrimp/tree/spike/22-scaled-glyphs/spikes/c6-bringup) on `spike/22-scaled-glyphs`, never merges; demo, rerun recipe and limits in its README.)

**Answer.** A text run (and the shrimp glyph) can be drawn at any size between two baked sizes, at sub-pixel positions, with opacity, in fixed-point maths only. Scaled text costs about 1.3 to 2 times as much to draw as crisp text. A morph frame of two panes (the whole 480×424 area below a caption, with label, value, shrimp, bar and detail line all moving) takes **26.9 to 29.2 ms** with the recommended filter, against 24.7 ms for the same frame with content that jumps and 33.3 ms of budget. With the WebSocket link up and two messages a second arriving, the 1,590 morph frames of the recommended filter (fast and slow runs) were drawn at **p50 33.0 ms, p99 35.6 ms, max 38.4 ms, with 0.06 % of them more than 5 ms late**; all 4,939 frames of every filter except blend: p50 33.0, p99 35.3, max 38.4 ms, 0.02 % late. Where it does not fit: four panes all morphing across the whole screen cost 34 to 37 ms per frame (27 to 29 fps), and the "blend of two sizes" filter does not fit a two-pane frame at 30 fps at all.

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

**Needs the user's eyes (the display is write-only; nothing here can see it):**

1. Is the morph (A2 to A5) clearly better than the snap (A1)? Which filter looks best, and is NN too jagged in motion at 30 fps? The host zoom (`results-22/host-zoom-72px.png`, rows NN, bilinear larger, bilinear nearest, blend, baked 88) and the host compare page show what the code draws, not the panel's look.
2. Softness: in B1 to B4 (4 s) the text is scaled for a long time. Is it acceptable, and is the final snap to the crisp size at the end of each move visible as a jump or a flash of sharpness? Pause with BOOT mid-move to hold a frame.
3. Does the shrimp scaling from 48 to 96 px look right, and are the eye and the whiskers still readable at small sizes?
4. Does the text move against the pane edges (the box edges and the bar are whole pixels, the text is sub-pixel)? A slight crawl would show here.
5. Dark text on the warm-white pane (the ask) while the second line fades out: the same maroon-tint question as #9, now also during a fade.
6. Is 30 fps enough, and does A5 (blend, about 28 fps) look any different from A3?

**Buttons:** KEY short press = next part, BOOT = pause / resume, KEY held 0.7 s = screen off / on. The injected-event test does not exercise the physical buttons: that BOOT and a KEY short and long press arrive as intended is for the user to confirm.

## For the Rust renderer in wave 2

- Implement exactly this: per run a source choice (nearest larger baked size), scale and inverse scale in 16.16, glyph origin in 1/256 px, then for each destination row one vertical blend of two source rows into a small byte row (about the source width) and a 2-tap horizontal pass that composites into the band; skip empty taps early. Opacity is one extra multiply on the coverage. Positions stay fractional only while moving and snap to whole pixels at rest.
- The shrimp is the same blit on an alpha bitmap baked at two sizes (48 and 96 px here); colour and opacity from the state.
- The bar and pane edges would need sub-pixel coverage on their edges to avoid the one-pixel crawl (the rounded-rect code takes whole-pixel edges today); not done here.
- The budget limit is rendering, not the wire. Before a four-pane morph on the S3: redraw only what changed (an element's old and new box, not the whole region; the fills of a pane that only moves need no re-render of its text if the text band is cached), draw bands that contain no scaled text on the cheap path, and fall back to NN or to a snap when a frame would exceed 30 ms (the lab already knows how many panes move). The S3's clock (240 MHz against 160) should bring the full-screen case near 25 to 28 ms; that is an expectation, not a measurement.
- Keep kerning out of the scaled path until the baker handles GPOS (see #9); advances are scaled from the baked advance widths and rounded in 1/256 px.
- Baker: emit the whole type scale as the families and let the layout engine's step sizes be the sources; no morph-specific sizes. For big sizes consider digit-only sets.
- The font bitmaps live in flash and are read through the cache; the 8-bit alpha rows are small enough that it did not show up as a bottleneck here.

## What was not done

Not tried: scale ratios below 0.5 (a morph from the "strip" size to a "full" one with only the end sizes baked), other fonts or tracking, four panes morphing in the real loop (only the benchmark), power draw with the animation running, an 80 MHz panel clock, and anything on the S3.
