## Verdict: yes, the C6 can morph text: draw in-between sizes by bilinear scaling from the nearest larger baked size, snap at rest. The tearing on moving pane edges is write-versus-scan timing: the panel scans in columns along our x axis, right to left, while we wrote in rows. Writing in column strips against the scan, paced to it, gives a clean edge most of the time; a full fix needs the panel's TE signal, which is not wired to a pin on this board.

Code and raw numbers: [`spikes/c6-bringup/`](https://github.com/FreshlyBrewedCode/openshrimp/tree/spike/22/spikes/c6-bringup) at tag `spike/22` (branch `spike/22-scaled-glyphs`; spike code does not merge). Demo, rerun recipe and limits are in its README.

**Outcome after the user's second look at the board (this settles the open "eyes" questions below).**

- **Scan direction: confirmed by eye.** On a horizontal edge moving up and down, column strips written right to left and paced to the scan (mode E2r) were clearly the cleanest of all modes: the cut along the edge, with one half lagging, does not happen there. A second video at 60 fps also shows vertical brightness bands in white areas, which fits a column scan. The wipe-test clip (G1 to G4) was not filmed; the eye comparison of E2 against E2r stands in for it.
- **What remains in E2r:** occasionally, for about one frame, a saw pattern along the whole edge (the strips' own diagonals, when the scan does catch the write). The 60 fps video shows it as a single cut and looks worse than the panel does to the eye, so the videos are a weak witness here.
- **Vertical edges** looked fine in most modes, E2r included; no favourite.
- **Soft edges in motion (E3) did not help** and do not look good: the tear is as visible and the edge is plainly soft. Dropped; not a design-language rule.
- **The real morph in E2r is not clean:** the edge flickers at changing places, like noise running across it. The C6 renders that frame too slowly to keep the strips paced to the scan (about 28 fps, the write takes longer than one refresh), so the scan crosses it at many strips.
- **The user's overall judgement:** in the realistic UI the tearing is visible but subtle unless you look for it, probably fine in daily use. Frame-rate differences between 20 and 30 fps were not noticeable.

**Decision:** stop here on the C6. For wave 2: the renderer writes in column strips, right to left, paced to the scan; the S3 must render a full frame of strips inside one refresh for that to hold on real moves (to be measured); the TE wire from the test point to a GPIO is the experiment that would remove tearing outright, and a board that routes TE to a pin is worth preferring. Check the S3 panel's scan direction first with the E2/E2r pair.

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

### What the user saw

On the board, with the first set of modes (T0 to T6): tearing is visible in **every** mode, the modes differ only subtly, T5 (80 MHz, rows paced to the scan) was perhaps the most acceptable, and 30 against 20 fps made no noticeable difference. Tearing on text is largely unnoticeable; it stands out on **high-contrast straight edges**, above all the boundary between two panes while a split moves. In the better modes there is "one clear place where the edge has a diagonal cut, with about four more rows of pixels on the other side": the tear looks big, the two sides differ by a lot. In the realistic UI example it is visible but probably fine in day-to-day use. Soldering a wire to the panel's TE test point is off for now.

### Where the panel scans: probably along our x axis, right to left (finding; how sure)

I had assumed the panel reads its frame memory top to bottom, so a horizontal edge moving up and down "hardly tears". The user's report and a 30 fps phone video of the first round (the white edge moving up and down; 1,023 frames) say otherwise, and the video decides more than I expected:

- In 543 of the 1,023 frames the moving horizontal edge is shown at **two heights in the same rows**: the left part of the edge at one height, the right part at another. The step is **17.7 rows** at the median, which is one frame of the edge's motion (17 rows at 30 fps). A scan that reads rows can make at most one or two rows of such a step (the row it crosses), never 17; a scan that reads columns makes exactly this.
- The boundary between the two heights is on one side a sharp vertical line and on the other a **diagonal**. I measured the diagonals' slope on all frames: **0.73 rows per column** (quartiles 0.65 and 0.80; 228 diagonals). The calculation for a column scan: the write advances 50 µs per row (21.4 ms for 424 rows, measured), the scan one column per 34.7 µs (16.7 ms for 480, the datasheet's 60 Hz): 34.7 / 50 = **0.69 rows per column**. The measured slope matches the calculated one without any fitting.
- The direction fits a scan that runs **right to left** in our x (right columns are seen first, left later): the diagonal's lean agrees with the in-band row order, and most diagonals (161 of 228) lean the same way.
- The cut's position along x drifts smoothly from frame to frame (5 to 25 columns per frame): the panel's refresh and our 33.3 ms frame clock are close to, but not exactly, 2:1.
- The video cannot say that this is the panel and not the camera's own readout. Evidence against the camera: the edge's slight tilt has the same sign whether the edge moves up or down, while a column-wise rolling shutter would flip it, and the scan of 16.7 ms across the width is exactly what the panel should do. I do not call it proven.
- **Unexplained:** the sharp vertical side of each patch (I expected one gradual diagonal), and frames with two boundaries; the left/right pattern is not "new on the left" in every frame (65 against 61 cuts in the first round's T0r). The wipe test below is built to settle the geometry cleanly.
- **MADCTL (0x36):** the datasheet defines only MY (row address increment), MX (column address increment) and RGB for it. Our init sends 0x30, whose bits 5 and 4 are "don't care" in the table, so the init has no hidden rotation, and nothing in the documents turns the physical scan. The panel module is simply mounted so that its fast scan axis is our x. (Not tested: MX / MY may reverse the scan; not tried, because the picture would have to be mirrored to match.)

**How sure:** I'd bet on "scan along columns, right to left, 60 Hz" (quantitative match of the slope and the step size, plus the user's observation that edges moving up and down tear hardest). Not proven. The **wipe test** (G1 to G4) separates it from the row-scan idea by eye and in a camera clip, and E2 against E2r (below) is a second test the user can do without any filming.

What follows from it: **a write is never invisible**. Whenever the panel's memory changes while a pass is running (it always is, 30 times a second), the columns scanned before the change show the old picture and those after it the new one, so every frame has one old/new boundary across the moving edge. Its height is what the edge moved since the last frame, and its slant is the time the write took, in columns: 21 ms of writing is more than a whole pass; a one-millisecond burst makes a 34-column slant. Only a write that follows the scan (same direction, same speed) or a write in the vertical blanking removes it; the second needs TE.

### The wipe test (G1 to G4) and what to film

G1 to G4 change the lower 424 rows from black to warm white and back (800 ms each, so 1.25 changes a second, under the 3 Hz flash limit), written as a wipe in a known order over 40 ms: G1 rows top to bottom, G2 bottom to top, G3 columns left to right, G4 right to left. G5 and G6 are static white and mid grey.

| If the panel scans columns, right to left (my bet) | If it scans rows, top to bottom |
|---|---|
| G1: the boundary of the wipe is **tilted** (about 20 degrees from level): higher on the right, lower on the left | G1, G2: level |
| G2: tilted the other way (higher on the left) | G3: tilted (about 23 degrees from vertical), left-top to right-bottom |
| G3, G4: upright | G4: tilted the other way |

Film at the highest slow-motion rate of the phone (240 fps if there is one), straight on, board filling the frame, dim room, phone held still, **about 4 s per part** (three to five wipes): G1, G2, G3, G4 (the BOOT button holds a part as long as you like), then **G1 and G3 once more with the phone turned 90 degrees** (portrait against landscape), which separates the camera's own readout direction from the panel's: a tilt that stays fixed to the board is the panel's, one that stays fixed to the camera is the camera's. G5 and G6 about 3 s each at 240 fps: if the panel's emission is scanned, dark bands crawl across the white in one direction.

### What was built and measured (the edge group)

The demo's first 28 parts show the same moving edges with the modes below (white and black up and down, orange and black up and down, white left and right, and the real morph), 6 s each. All numbers: 1,050 frames per part, release build, **40 MHz unless stated**, [results-22/tearing/edge-table.md](results-22/tearing/edge-table.md). "Write span" is from the first byte of the first push to the last byte on the wire; "pacing" is the interval between frame starts (target 33.3 ms, 16.7 for 60 fps).

| Mode (white edge, up and down) | What it does | Pacing p50 / p99 / max, late | Busy (render + wire) p50 | **Write span p50 / p99 / max** | KB per frame | Chance per frame that the boundary shows (calculated), columns scan | rows scan |
|---|---|---|---|---|---|---|---|
| **T0** as today | whole 424 rows, top to bottom | 33.0 / 34.0 / 67.0 ms, 0.1 % | 22.6 ms | 21.4 / 21.4 / 21.4 ms | 397 | > 95 %, slanted across more than the whole screen | 44 % |
| **T5** rows paced, 80 MHz | the same, handed over at the speed of a row scan | 33.0 / 34.0 / 68.0, 0.2 % | 14.8 ms | 13.95 / 13.96 / 13.97 ms | 397 | > 95 % | about 0 % |
| **E1** burst | only the 22 rows around the edge's old and new place, one push | 33.0 / 34.0 / 67.0, 0.2 % | **1.5 ms** | **1.17 / 1.26 / 1.79 ms** | 19 | about 100 %, slanted over 34 columns | 11 % |
| **E1h** burst, 80 MHz (over spec) | the same at 80 MHz | 33.0 / 34.0 / 67.0, 0.2 % | 1.0 ms | 0.64 / 0.69 / 0.76 ms | 19 | about 100 %, slant 18 columns | 8 % |
| **E2** columns left to right, paced | the zone as 32-column strips, one every 1.1 ms (the scan's speed), starting at the left | 33.0 / 34.0 / 67.0, 0.4 % | 16.2 ms | 15.8 ms | 19 | about 100 % if the scan runs right to left (the strips run against it); 7 % if it runs left to right | 99 % |
| **E2r** columns right to left, paced | the same, starting at the right | 33.0 / 34.0 / 67.0, 0.2 % | 16.2 ms | 15.8 ms | 19 | **7 %** if the scan runs right to left; about 100 % if left to right | 99 % |
| **E3a, E3b, E3c** soft edge | E1, drawn as a ramp 1, 2, 4 steps long (a step is the 17 rows the edge moves per frame) | 33.0 / 34.0 / 68.0, 0.2 to 0.4 % | 2.6 / 3.7 / 5.8 ms | 2.05 / 2.92 / 4.57 ms | 36 / 53 / 85 | about 100 %; the cut is a luminance step of at most 100 % / 50 % / 25 % of the contrast instead of a 17-row notch (see the ramp maths) | 20 / 29 / 46 % |
| **E4** burst at 60 fps | E1 every 16.7 ms: the step halves to 8.6 rows | 17.0 / 18.0 / 51.3, 0.1 % | 1.0 ms | 0.78 / 0.88 / 1.58 ms | 12 | about 100 % at twice the rate, half the size | 7 % |
| **E34** 60 fps with a 2-step ramp | E3b at 60 fps | 17.0 / 17.0 / 49.9, 0.1 % | 2.1 ms | 1.65 / 1.65 / 1.97 ms | 29 | about 100 %, cut at most 50 % of the contrast over a ramp of 17 rows | 16 % |

(The orange edge gave the same numbers within 0.1 ms. The 0.1 to 0.4 % "late" frames are single skipped frames of 67 ms per 1,050; also in the old modes; the first moving frame after a redraw is among them. Cause not looked into.)

White edge moving left and right (a vertical edge; zone = 24 to 53 columns, full height): T0 22.1 ms busy, 21.4 ms write; **E1 2.3 ms busy, write 2.0 ms, 19 KB; E2 and E2r 1.4 ms write, 2.0 ms busy** (the strips are the zone's column pieces of 8 columns; they cannot be paced to the scan in a useful way because the zone is only 24 columns wide); E3b 4.5 ms busy, 3.7 ms write. By the column-scan calculation the boundary shows in 17 % of the frames for E1 (the scan is inside the 24-column zone while it is written) and 13 % for E2 and E2r; a vertical edge was not the bad case for the user.

The real morph (it rewrites everything, so there is no burst to speak of; the pane edges' rows go first, last or in order): T0 28.2 ms busy, write 23.9 ms; **E1f edge rows first** 29.3 ms busy, write 27.6 ms; **E1l edge rows last** 28.8 / 24.6 ms; **E2 and E2r column strips, 96 columns wide** (five strips; with 32 columns a glyph is rendered once per strip it touches and a frame took 55 ms), render 30.5 ms, frame interval 36.1 ms p50 (27.7 fps, 27 to 30 % of frames more than 5 ms late); T5 paced rows at 20 fps as before. The morph cannot follow the scan: the frame is render-bound at 22 to 30 ms. All morph modes cross the scan in every frame by the calculation.

**The ramp maths (E3).** An edge moves d rows per frame and is drawn as a linear ramp of L rows. At a given pixel the old and the new picture then differ by at most min(1, d / L) of the full contrast. A ramp of 1 step (L = d) does **not** reduce the worst-case step at all (it only spreads it); a ramp shorter than a step (0.5) leaves the worst-case step at 100 % too. That is why the demo has 1, 2 and 4 steps instead of 1 and 0.5 (1 is there to show that it does not help): from 2 steps on the cut becomes a luminance step of 50 %, from 4 steps 25 %. Cost: the edge is blurred over L rows (35 rows for 2 steps at 30 fps, 17 rows at 60 fps), and the zone to write is bigger (53 KB, 2.9 ms for 2 steps).

**Chances are calculated, not measured.** They assume 60 Hz, a scan pass of 16.7 ms, a uniform start phase and, for the column scan, one boundary per write that lands in a pass. What they say: bursts shrink the slant (34 columns instead of 615) and the data (19 KB instead of 397 KB) but do **not** remove the old/new boundary; only a write that follows the scan does (E2r, if the scan really runs right to left); soft edges and smaller steps only make the boundary smaller.

### Recommendation for the wave-2 renderer

1. **Write only what changed, as one burst (E1).** It is right whichever way the panel scans: 19 KB and 1.5 ms of busy time per frame instead of 397 KB and 22.6 ms. It frees the CPU for rendering and shrinks the write-versus-scan overlap from 21 ms to 1.2 ms (0.64 ms at 80 MHz). The renderer's dirty region (old and new box of every moved element) is the input; the hash search used here for T2 is a measuring device, not a design.
2. **Write the burst in the scan's direction (E2r) once the wipe test confirms a right-to-left column scan.** That is the only no-TE mode that can make the boundary mostly disappear (calculated 7 % of frames, strip-granular; a 16-column strip would halve that). It needs timed pushes (a spin wait or a timer: 1.1 ms per 32 columns), and the panel's real refresh period within about 1 %. The eyes decide.
3. **Soft edges in motion (E3) as a design-language rule** — "while an edge moves, draw it as a ramp at least twice as long as its per-frame displacement, crisp at rest" — only if the user sees E3b or E3c as better than E1 without minding the blur; the cost is renderer work (coverage per row, a bigger dirty zone) and a visible softness while moving. Until then keep it out of the design language.
4. **Frame rate:** 60 fps is affordable for an edge-only move (busy 1.0 ms, write 0.8 ms) and halves the step, so halves the visible notch: use it when a pane edge moves and the content is otherwise still. It does not apply to the real morph (render-bound).
5. **TE is the real fix.** With TE on a GPIO the write starts in the vertical blanking, so no pass sees a half-written zone: no boundary at all, for every content. Route it to a GPIO on the S3 board (or wire the test point) and repeat this group. Without it, items 1 to 4 reduce the tear, none removes it.
6. Keep **render and wire decoupled** (a ring of bands, or a full frame buffer on the S3 in PSRAM) so a burst can be started at a chosen moment.
7. The earlier advice (write top to bottom, never bottom to top; pace rows at the scan's speed) was based on a row scan and is **superseded**: the order that matters is along x, in the scan's direction.

### What rests on what

- **Measured:** every time in the table, the video's step (17.7 rows) and slope (0.73 rows per column), that the 80 MHz writes and the timed strip pushes run (no panic or reset in 34 parts, about 30,000 frames; one task-watchdog warning series in the morph's 32-column strips, which overran the frame, fixed by 96-column strips and not seen again).
- **Calculated:** the 60 Hz, the per-frame chances, the ramp maths, the tilt angles of the wipes.
- **Needs the user's eyes (and one clip):** whether E1 / E2r / E3 / E4 look better than T0; whether E2r is clearly cleaner than E2 (that alone tells the scan direction); whether 80 MHz stays intact (E1h); the wipe test (G1 to G4, G5, G6) in slow motion.
- **Not determined:** why every cut has a sharp vertical side; the true refresh period (60 Hz typical, never measured: no TE, no read-back); whether MX / MY reverse the physical scan.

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
