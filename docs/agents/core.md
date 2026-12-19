# The Rust core

`crates/shrimp-core`: the _device truth_ ([ADR 0001](../adr/0001-renderer.md)). A compiled widget
(the protocol's `define`) plus a pane becomes a **display list** of flat draw commands; a scene
becomes pane rectangles, and two scenes a frame in between; the rasterizer draws any rectangle
of it into an RGB565 buffer. `no_std + alloc`: it runs on the ESP32-C6 and, later, as
WebAssembly in the lab. `crates/shrimp-render` (std) renders the shared scenarios on the host.
The device link (Noise, the sign-in over the handshake hash, the pairing PAKE) is a crate of its
own, `crates/shrimp-link`: [link.md](link.md); the device's side of it (the plan, the sessions,
the pin in NVS) is `shrimp_core::link` behind the feature `link`, which the firmware turns on.

## How it is organised

| Module                                         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Lab reference                         |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `tokens`                                       | Colours, surfaces, statuses, motion, the `square-240` profile, generated from the schema files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `render/tokens.ts`                    |
| `font`                                         | Space Grotesk advances and pair kerning per weight; `Measure`, `FontMeasure`, `EstimateMeasure`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `render/measure.ts`                   |
| `time`                                         | `$countdown`, `$elapsed`, `$progress`; ISO timestamps; `time_shape` (a time's widest form)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `packages/schema/src/time.ts`         |
| `protocol`, `widget`                           | Hub messages parsed from JSON (`define` with `kind`, `mark`, `since`; `patch`, `scene`, …), `hello` (catalog 2) and events written                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `packages/protocol`                   |
| `layout` (`column`, `ask`, `row`, `byline`, …) | Widget + pane → which elements show, in which form, where (design units, keyed per element part); the byline the OS draws                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `render/layout.ts`                    |
| `frame`                                        | `frame_of(scene)`, `interpolate(a, b, t, ms)`, easing, corners, separators                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `sim/frame.ts`                        |
| `display`                                      | `compose(frame, widgets, now, measure)`: the screen as commands in 1/16 device pixels; every frame ends with the shelf's hint (`push_shelf_hint`, ADR 0017)                                                                                                                                                                                                                                                                                                                                                                                                                             | `render/WidgetPane.tsx`, `SceneView`  |
| `morph`                                        | `Morph`: a move with its content morphing between two layouts, prepared once, a list per frame                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `render/interpolate.ts`, `content.ts` |
| `input`                                        | Which Choice a device's buttons answer (`button_choice`); numbered events until `ack` (`Outbox`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `device/state.ts`                     |
| `buttons`                                      | The one table: physical button → protocol name → navigates / answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `sim/Device.tsx` (the button row)     |
| `pace`                                         | A device's motion speed and easing; `Timeline`: a move's absolute frame schedule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | (device only)                         |
| `idle`                                         | Dim and screen off: `Idle` (active → dimmed → off, fades), news between scenes, countdowns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | (device only)                         |
| `dots`                                         | The position dots (#81): the scene's `dots` drawn on the right edge; `Dots`, their clock (all for 2 s after a move or a wake, then only the asks); `DotsMode`                                                                                                                                                                                                                                                                                                                                                                                                                           | `sim/dots.ts`                         |
| `splash`                                       | The device's own moments (#147, design round 7, `R7Build`): the title card (`Card`, `card`), the pairing screens (`Pair`: P2 with the QR code, larger, checking, wrong, paused, the celebration, can't verify), `Qr` (version 6 at M, `qrcodegen-no-heap`), `Handover` (3 s, then "Here I am."), the empty state (`empty_step`, `push_empty`), `insert_under`; an update's cards (#265, design round 10, `R10Build`): `Card::Question` (the pills, `Ask`), `PlugIn`, `Updating` / `Checking` (`Progress`, the gauge `GAUGE` of 8 glyphs, `Under`), `Restarting`, drawn by `push_update` | `sim/splash.ts`, `Splash.tsx`         |
| `overlay`                                      | The shrimp overlay (#118): the hub's `talk` state as a state machine (`Overlay`: buttons, the device's timers), `DoublePress`, `fit` (17, the floor of 15, parts of three lines of 17), a reply's clock (`show_ms`, the bar, the hold), listening (the waves growing, the pale microphone, the cap's bar), the nod, `push` over the scene, `dim`                                                                                                                                                                                                                                        | `sim/overlay.ts`, `Overlay.tsx`       |
| `touch`                                        | Touch (#145): `Recogniser` (a tap, a flick in four directions, the top edge; no hold, the grip and palm rules), `target` (hit areas: options grown to 44, panes, the roster), `rules` (the scene, the tiles), `cst92xx` (the C6's touch controller's report and axes)                                                                                                                                                                                                                                                                                                                   | `sim/touch.ts`                        |
| `shelf`                                        | The shelf on the device (round 9, ADR 0017, #251): `put_away` (a widget, the hub's `shelf` level: "Dismiss" or "Hide", or nothing on a question), `looked_at` (the pane a hold acts on), the words and the mark's glyph; #252: `left_hold` (the ladder, or the shelf at once), `opens`, `mark_glyph`, `SHELF_WIDGET`. The hold's rules are `press::Hold::{Release, Ladder, Shelf}`                                                                                                                                                                                                      | `sim/hold.ts`                         |
| `audio`                                        | Voice on the link (#123): the binary audio frame (`encode_frame`), the level of the voice in dBFS (`Meter`), whether a listen hears speech (`SpeechGate`) and the overlay's `level` steps                                                                                                                                                                                                                                                                                                                                                                                               | `packages/protocol` `audio.ts`        |
| `boot`                                         | Safe mode (#105): the boot record kept over a reset (`Record`, 24 bytes with a CRC), the boot's stages (`Stage`), `decide` (reset reason + record → normal, safe mode or a halt), `healthy` and an update's `proven`, `Mode::on`, the serial commands, `Leave` (left + right)                                                                                                                                                                                                                                                                                                           | (device only)                         |
| `settings`                                     | The `tune` settings a device keeps: parsed, clamped, written back as one `key=value` line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | (device only)                         |
| `link` (feature `link`)                        | The encrypted link's device side (#132): the pinned hub in NVS behind a trait (`store`), which connection next and the migration from version 2 (`plan`), the `NK` and pairing sessions (`session`)                                                                                                                                                                                                                                                                                                                                                                                     | `device/client.ts`                    |
| `raster` (feature `raster`)                    | `draw(list, area, buf, opts)`: any rectangle of a display list into RGB565; `raster::baked` data                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | the browser's canvas                  |

**Two commands for round 7** (#147): `Cmd::Bits` (an `n` × `n` bit square of modules `module`
wide, crisp: the QR code is one command, not 600 fills; a pixel is set when its centre lies in a
set module) and `Cmd::Quad` (a convex quadrilateral, clockwise, 4 × 4 samples a pixel: the
celebration's turned confetti, the sleeping shrimp's "z"). Both are clipped like the others and
dimmed by the overlay's `dim`. `shrimp-render --bin splash <out-dir>` draws every state of round
7 (the title card, the arrival over it, the pairing screens, the hand-over, "This shrimp", the
forget question, the tiles with the device's name, the empty state, the trust question, and
the "Older hub" card with its question: `cc-hub-older`, `cc-hub-older-go-back`,
`cc-hub-older-cable-image`, `cc-hub-older-below-floor`, `cc-shrimp-older`,
`cc-hub-older-refused`); `--bin pairing <out-dir>`
draws what the firmware shows for each of its `Why`s through its own `screens::moment`. The QR
codes decode (`nix shell nixpkgs#zbar -c zbarimg -q <png>`). Baked for it: the shrimp, its eyes
and the battery at 176 px, the warning badge at 98, the heavy cut at 72 (`build/bake.rs`
`SPLASH_SIZES`).

The way through: `HubMessage::parse` → `Widget` / `Scene` → `frame_of` (or `interpolate`) →
`compose` → `DisplayList` → `raster::draw` per strip; in motion `Morph::new` once, then
`frame_at(t)` → `Morph::compose_into` per frame. Each `Cmd` knows its bounds, so a rasterizer drawing a column strip
takes `list.touching(&strip)`. Clips nest: the screen's rounded corners, then each pane.

Units: layout and frames work in **design units** (`f32`, the 240 square); the display list is in
**1/16 device pixels** (`i32`, ×2 ×16). Text commands carry the line box; `TextCmd::baseline256`
and `TextCmd::glyphs256` give the baseline and each glyph's origin (1/256 px, integers) on the
same pen the layout measured; `track` is the letter spacing in 1/256 px, so the rasterizer needs
no floats.

## How tokens and fonts get in

`build.rs` reads `packages/schema/tokens.json`, `packages/schema/glyphs.json` and
`fonts/*.ttf` and writes Rust into `OUT_DIR`; a change to any of them rebuilds. Nothing is
copied by hand, so a token change (design round 5) needs no Rust change unless the code reads a
token that is renamed or removed, which then fails to compile. Shapes map like this:

- every element's `metrics` become a struct (`metrics::BAR.height.get(step)`): a number is
  `f32`, a per-pane map is `PerStep`, a list is `&[f32]`;
- `type` styles become `type_scale::VALUE` and friends, `drop` becomes `drop_form(type, step)`,
  surfaces, statuses and panes become enums (`Surface`, `Status`, `Step`);
- glyph names become `GlyphId` (with `roles()`, the colour roles in order: a `Draw::Glyph`
  carries up to three colours in that order), `shrimpStates` becomes `shrimp_look(state)`.

The fonts are the lab's own faces (`packages/lab/fonts/*.woff2`, Latin subset, OFL), decompressed
to TTF (`woff2_decompress` from `nixpkgs#woff2`) so the build can read them. Widths are kept in
font units and scale with the size, like the browser's; digits are proportional, also in a time.
Bitmaps: below.

## Pixels: the rasterizer (`raster`, feature `raster`)

`raster::draw(&list, area, &mut buf, &Options)` draws the pixels of `area` (device pixels) into
`buf`, row by row, `area.w` per row, **wire order** (big-endian RGB565, as the panel takes it;
`from_wire` reads one back). It clears the area to black first. Any rectangle gives exactly the
pixels of the whole frame there (tested on every scene), so the firmware picks the cut:
`Area::screen().columns(w)` (column strips, **right to left**, the C6's way after spike #22) or
`.bands(h)` (rows, the fallback).

- **Integer only, no heap**: positions in 1/16 px (shapes) and 1/256 px (glyphs), scales in
  16.16. The clip stack (`MAX_CLIPS`) and the scaled blit's row live on the stack; peak about 2 KB
  on x86-64 (`STACK_BYTES` is the core's own bound). The bench counts zero allocations while
  drawing.
- **Shapes**: rounded rectangles with a radius per corner (the screen's 46-unit corner, pane
  corners, buttons, bars), filled or stroked, and nested rounded clips. Edges and corners are
  anti-aliased from the signed distance of a pixel's centre, only on edge pixels; rows between
  the corners (within the strip) are solid runs computed once. A fill of exactly its clip's
  shape is not anti-aliased twice.
- **Text**: at a baked size, each glyph is blitted crisp at whole pixels (snap at rest). Any
  other size is drawn **bilinear from the nearest larger baked size** at sub-pixel positions
  (`Filter::Nearest`: the cheaper fallback). A character the size lacks comes scaled from the
  nearest size that has it (larger first).
- **Glyphs of `glyphs.json`**: at a baked size crisp at whole pixels (the icons and badges at
  rest), else bilinear from the nearest larger baked size; one colour per role, fitted and
  centred in the command's box like an SVG view box.
- **Opacity** per command multiplies the coverage; blending is RGB565 with 5-bit alpha.
- Colours convert to RGB565 by rounding each channel (truncating tints the warm white pink).

### Baked bitmaps

`build/bake.rs` (run by `build.rs` with the feature) rasterizes with `fontdue` from the
committed TTFs and writes tables plus `.bin` files into `OUT_DIR` (`include_bytes!`: static
arrays, flash on the device). **Everything comes from the shared files**, so design round 5
changes the baked set by changing `tokens.json` or `glyphs.json`:

- **Sizes**: every (weight, size) of the profile's type scale, plus the `narrow` lists of a type
  style, ×2 (`pixelScale`).
- **Characters in three tiers**: below 64 px every character of the face (229, the lab's Latin
  subset); from 64 px printable ASCII plus German letters and the typographic marks widgets use
  (`LATIN_EXTRA`); from 160 px only digits and what time and number values use
  (`REDUCED_CHARS`; no size of catalog version 2 is that large: the value's 72 is 144 px).
  Thresholds are constants at the top of `bake.rs`. A character a size lacks (an "é" at 144 px)
  comes scaled from the nearest size that has it.
- **4-bit coverage**, two pixels to a byte (`baked::texel`).
- **Glyphs**: the glyphs the core draws, every colour role, at the sizes the layout draws them,
  from the tokens (`glyph_sizes` in `bake.rs`): the kind icons at `Icon.size` and `Icon.large`
  (44 and 112 px; the shrimp's heavy cut `kindAgent` only at 44, `kindAgentLarge` only at 112),
  the badges with their ring at `Badge.size` and `Badge.large` (30 and 63 px), and four rungs
  per octave between the two (a morph between a split and an outcome scales through them; spike
  #22's rule: drawn from the nearest larger size); the answered check at the button sizes.
  Glyphs the core does not draw (the shrimp and its eyes, the handoff glyph, the phone mark) are
  not baked. Drawn with a small vector rasterizer (paths with lines and curves, circles, rounded
  rectangles; 6×6 supersampling).

Flash: about 2.0 MB in total (catalog version 1: 2.3 MB): 1.9 MB of text (the 144 px size alone
is 346 KB) and 160 KB of glyphs (254 KB before). `cargo run --release -p shrimp-render --bin
bench` prints the table per size.

## The content morph (`morph`)

While a pane moves between two layouts (or its widget or surface changes in place), its content
morphs as in the lab ("morph is the rule", lab PRs #23 and #24; a port of `interpolateContent`
in mode `morph` and of `movingContent`):

- **Pairing** by key: the element's _key_ in the widget (not its index, so a widget that changes
  during the move still pairs) and the part. All lines of an element's text are one block (the
  lab's `TextDraw`); a text pairs with a text, a rectangle with a rectangle, a glyph with the
  same glyph.
- **Text** in both: its anchor (on the ink of its widest line, at the aligned side, `TextLine::
align`; the middle when the two ends align differently; on the first line's middle) travels in
  a straight line, and the glyphs scale with the line's width about it. The same text (same
  lines, and the same alignment when it wraps) is drawn from the old layout until halfway, then
  from the new one, both scaled to the same box. A text that reads differently (another string,
  a short form, other line breaks) cross-fades in that box: texts that mostly agree (`similar`:
  one is the other cut shorter) swap around the middle (k 0.4 to 0.6), others take turns
  (`FADE` = 0.55 each way). Colours of the same text mix by line, and so does its letter
  spacing (a headline is tighter than the small one: the tracking moves with the size, so the
  glyphs keep one size across the switch from the old lines to the new; width follows without
  measuring, as letter spacing adds the same after every character).
- **Shapes**: rectangle, radius, colours (fill, stroke) and glyph boxes interpolate. Draws in
  one end only fade out (over the first 0.55 of the move, centred in the moving pane as its
  layout was) or in (over the last 0.55).
- **Paint order** as the lab: what fades out first, then the new layout's matched shapes and
  texts on their way, then what is new and the opaque texts.
- **Timing**: on the move's eased progress (`Ends::k`, the pane's own), so pane and content
  arrive together. A widget that changes with a move is carried by it (the old widget is the
  old end); one that changes in place (its pane stays) morphs over `motion.durations.content`
  from the move's start, eased; a surface change alone follows the surface's cross-fade. For a
  change without a new scene, make a `Morph` from the frame to itself with
  `ms = motion::CONTENT_MS`. Colours follow a surface cross-fade while it runs; once it is over
  the old end counts as on the new surface (the lab lays it out again there), so its colours
  have arrived.
- **Pairing keys of the byline**: the icon, the badge and the time are keyed `byline` (element
  [`BYLINE`]) with parts `Icon`, `Badge`, `Time`, the name by its Label: the same at every pane
  size, so they morph. The shrimp's two cuts are two glyphs: between an outcome and a split
  the icon cross-fades instead of scaling, as in the lab.
- **Interrupted moves**: `Morph::snapshot(frame, t)` keeps what each morphing pane shows; the
  next `Morph::new(…, Some(snapshot))` starts those panes from that picture (the lab's `drawn`).
- **Panes that only shift** (same size and corners, same widget, same surface) keep the rest
  path: their one layout, centred, through the `LayoutCache`. The lab draws them as items; the
  picture is the same (the morph test checks it), the cost lower.
- **In pixels**: a text at an in-between size is an ordinary `TextCmd` at that size (line box,
  size and letter spacing scaled together): the rasterizer draws it bilinear from the nearest
  larger baked size (or nearest neighbour). At both ends every scale is exactly 1 and every
  position the layout's, so the first and the last frame of a move are the rest frames (tested
  for every transition of every scenario).
- **Ticking time values** during a move: both ends are laid out at the same clock, and again
  when a time value of a morphing pane ticks (`Widget::next_change`), so a ticking time morphs
  as one text and keeps its aligned edge (its box is its widest form, as at rest).
- **`Scope::Crisp`** (the cheap switch): no text scales; a text moves with its anchor as above
  but stays at its end's baked size (old until halfway, then new), so it costs what text costs
  at rest. Shapes and glyphs still morph. Its size changes at halfway in one step, which shows
  on a large value. `Morph::options` is read every frame, so a move can switch to it half-way.

The API, for the firmware:

```rust
let mut m = Morph::new(from, to, ms, &before, &after, now, &FontMeasure, Options::default(), snapshot);
// each frame:
let frame = m.frame_at(t);                 // interpolate(from, to, t, ms)
m.compose_into(&mut list, &frame, t, now, &before, &after, &FontMeasure, &mut cache);
```

`before` / `after` implement `morph::Content` (widget and device answer by id; `Lookup` wraps
two closures). Preparing lays out both ends of each changing pane (two layouts per pane);
a frame is arithmetic plus the list (a String per text line). Host numbers
(`bench`): prepare 23 to 43 µs, compose 0.5 to 0.8 µs a frame (about what the snapping
`compose_cached` costs), 5 to 10 allocations a frame (the texts), a prepared move holds 4 to
6 KB (`Morph::heap_bytes`, which the bench checks against a counting allocator).

**Cost of a morph frame** (bench, host, 48-column strips; the host overstates scaled text):
against the same frame snapping, a two- or four-pane morph costs 1.4 to 1.8 times with bilinear
and 1.2 to 1.4 times with nearest neighbour; `Crisp` 1.0 to 1.2 times. All of it is text: scaled
text costs 3 to 4 times crisp text on the host (on the C6, #22 measured 1.7 to 2.1 times
bilinear and 1.1 to 1.3 times nearest neighbour); fills and glyphs cost the same.

### The C6 estimate (`bench`)

Host timings rank C6 work wrongly (an x86 core has an FPU, wide stores, fast 64-bit division and
square roots), so `bench` starts with an **estimate of the board's busy time per frame**
(`shrimp_render::c6`; `cargo run --release -p shrimp-render --bin bench -- c6` prints only it):

- `raster::draw_counted` draws exactly what `draw` (or `draw_moving`, or `draw_in` with a memo)
  draws and counts the work by kind (`raster::Work`: pixels cleared, opaque run pixels, stored,
  blended and reused blends, edge coverage evaluations, square roots, rows through corners,
  crisp texels, scaled-blit columns and pixels, nearest-neighbour pixels, empty texels among
  them, characters walked, commands). The counting is a const parameter of the canvas: `draw`
  compiles without it.
- `c6::Weights::C6` gives each unit its cost on the C6, fitted to the board in three rounds:
  #35's `bench` of catalog 1 (clear 1.2 ms, an opaque full-screen fill 2.7, 7 ms for the 2,968
  square roots the corner table saved: 2.4 µs each, the scaled shrimp 10 / 7 ms), then #79's
  `bench` of this core (the split at rest: render 32.2 = fills 17.3 + text 12.4 + glyphs 2.9;
  an agent at full screen 24.4 = 8.6 + 13.8 + 1.9; a 50 % fill 44.6; fills under the screen's
  corners 6.3 to 8.5), then #79's second board run (`ac0226b`), whose `NUM|move` lines give
  each move's mean compose and render a frame:
  - **a reused blend 70 ns** (the 50 % fill went 44.6 → 21.8 ms with reuse; 218,028 of its
    pixels reused, its corner rows and curves at their own weights; 95 ns is the whole fill
    over every pixel);
  - **a text texel 480 ns in a frame of a move, 195 in `bench`**. The four moves' render was
    9 to 13 ms a frame above the model, and the gap is about 300 ns for every texel and nearest
    pixel walked, on all four (full-screen move 33.0 ms render, split 43.5, accordion of six
    17.6, ask leaving 39.5); nothing else fits it as well (a factor on all of render spreads
    ±5 %). `bench` draws the same list again and again; the guess is the masks sit in the flash
    cache there and not after a frame's compose. With 480 the four moves' mean render is within
    2 % (33.4, 42.9, 17.4, 40.2);
  - **compose 3.0 ms and 6.5 ms more a frame** (busy − compose − render on the board: 6.0 split,
    7.7 full-screen, 7.5 ask leaving, 4.9 accordion), not 2 and 12: the first round had put
    the missing render into the frame's overhead.

  `bench`'s re-render of what is on screen (`c6::whole`) uses `Weights::bench` (texel 195).
  At rest the model gives the split 29.5 against the board's 34.0 (fills 17.9 / 17.4, text
  11.8 / 13.1, glyphs 2.2 / 3.1; the board's whole is 2.8 ms more than its parts). **Least
  sure**: the text texel in a frame (one fit over four moves, cause not measured) and the split
  between rows and curves in a fill (within 20 %).

- A move is drawn on the firmware's schedule (`pace::Timeline`: 30 fps, 20 fps after two
  frames over 33 ms, each frame showing its slot's moment, so a slow frame moves the next
  ones), as `screen.rs` draws a frame (black fill left out, 48-column strips right to left,
  unchanged strips skipped, changed ones drawn in the rows that changed, two buffers, the wire
  at 105 ns a pixel) plus 2 ms of compose and 12 ms more per frame in motion (the last strip on
  the wire, the strip compares, the morph's frame: #35's snapping frames had 7, #79's morph
  frames 11 to 14), and with the firmware's steps down (`c6::Run::BOARD`: `draw_moving`, then
  crisp, over `budget` 55 ms; `Run::BUDGET_50` is `tune budget=50`, `Run::CRISP_ONLY` is
  `tune floor=off`, `Run::AC0226B` the firmware before the memo).
  `c6::board_moves` are the board's moves with the widgets of #79's second run (agents with
  project, headline and detail; an ask through MCP): a full-screen move, the split settling, an
  accordion of six, the ask leaving, a peek rising. `c6::by_command` costs each command of a
  frame (the frame without it, subtracted); `bench -- c6` prints it for the split's heaviest
  frame.

**Its error against the board** (#79's second run, `ac0226b`, 12 runs a move; the model as
`Run::AC0226B`), fps and busy ms per frame:

| Move             | Model                                                         | Board                                                            |
| ---------------- | ------------------------------------------------------------- | ---------------------------------------------------------------- |
| full-screen move | 21.2 fps, p50 43.3, max 48.9                                  | 21.5 fps, 44 / 52                                                |
| split settling   | 18.7 fps: 49, 49, 48, 46, **77**, 55, then crisp from frame 7 | 18.7 fps: 49, 49, 48, 47, **71–74**, 52, then crisp from frame 7 |
| accordion of six | 25.7 fps, p50 24.5, max 50                                    | 26.0 fps, 25 / 49                                                |
| the ask leaving  | 19.2 fps: 52, 54, 54, then crisp from frame 4 (53, 67, 50 …)  | 19.2 fps: 59, 56, 57, then crisp from frame 4 (53, 63, 45 …)     |
| a peek rising    | 30.9 fps, p50 18.9                                            | about 30 fps, 17                                                 |

Within 1 ms on the split's first four frames, 3 to 6 ms high on its spike (+4 to 8 %) and on
the frame after, 2 to 7 ms low on the first frames of the ask leaving; it steps down at the
same frame as the board on both. Before the refit (second round) it was 9 ms low on every frame.

**What it led to** (#79; everything below is pixel-exact for `draw`: every scene and every
morph frame of every scenario and board move, `all` and `crisp`, bilinear and nearest, hashed
before and after):

- **Square roots on corners** were most of a split's frame (the ask's two pill strokes and its
  fading primary button: 38 ms of 80 half-way): a coverage needs the distance only within half
  a pixel of the arc, and then it lies in a 16-value window found by four halvings; a row's
  corner insets are computed only for the corners that reach the strip (`RRect::row_in`), once
  for both sides when they are alike, and a row's lower inset is the next row's upper one
  (`Insets`, a small cache in the canvas).
- **Nearest neighbour reads one texel per pixel**: no vertical pass into a row buffer first.
- **A text run's walk ends** at the first glyph past the strip (glyphs only step right: the
  face's smallest step, `FaceMetrics::min_step`, beats the tightest letter spacing; a run with
  a combining mark walks to its end), and the pen's division is 32-bit (`place_fx_while`; the
  C6 calls a library routine for a 64-bit one; not counted by the estimate).
- **A blend is reused** when the pixel, the colour and the strength are those of the blend
  before (`blend_run` for translucent fills: one blend a row over a pane's flat colour; `put`
  for glyph interiors at partial opacity). Text fading in or out is mostly that.
- **Corner insets are remembered across strips and frames** (`raster::Memo`, `draw_in`; the
  firmware's `Screen` keeps one, 3 KB): an inset depends only on the radius and the row, so it
  is never stale. Four ways per row's set, so a stroke's outer and inner edge do not evict each
  other (a direct-mapped cache did: no hits at all). A button's pill, its outline and the
  "Yes" fill took about 1,500 square roots a frame of the split, the same rows in every strip
  they cross; now about 260 (−3 ms a frame). Pixel-exact (`tests/memo.rs`).

**The split's spike** (frame 5, t 0.45) is the moment where everything fades at once (the
lab's rule: what changes takes turns over `FADE` = 0.55 each way, overlapping between 0.45 and
0.55). With a headline it is mostly **the headline's line change**: "Fix the login redirect"
breaks into three lines at full screen and two in the half, the same text with other breaks,
so it cross-fades, and at t 0.45 all five lines are drawn at 71 px (scaling 88 → 56 px, so no
line can be cached across frames): the new two at 14 % (9.2 + 6.0 ms) and the old three at 4 %
(5.9 + 5.1 + 3.7 ms), **30 of the frame's 68 ms of render**. Without a headline (the older agent
shape) the board never stepped down on this move.

**After the spike** (t 0.56 to 0.87) the frames render 40 to 45 ms: the new headline's two
lines (11 ms), the two pill outlines and the "Yes" fill (11 ms, 3 ms less with the memo), the
pane fills (7), the question (6), the name, time and glyphs (5). Nothing in them is fainter than
`FADE_FLOOR`, so `draw_moving` changes no pixel there and saves nothing.

**The firmware's steps down** (`crates/shrimp-firmware/src/motion.rs`): two frames in a row over
`budget` at 20 fps switch the rest of the move to `raster::draw_moving`, two more to crisp
(`tune floor=off` goes straight to crisp, as before). `budget` is a kept setting, 55 ms by
default (the user's choice on #79; it was 50, the 20 fps period, up to `8e03d13`): a frame of 50
to 55 ms runs late on the absolute schedule instead of stepping down. `c6::Run` carries it
(`budget_ms`; `Run::BUDGET_50` is `8e03d13`). The estimate, as the firmware draws now (memo and
steps):

| Move                                     | `budget=50` (`8e03d13`): frames (busy ms; ~ `draw_moving`, * crisp) | `budget=55` (now)                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| split settling                           | 49, 49, 48, 46, **74**, 52, 50~, 50~, 49~\*, 46\*; 19.2 fps         | 49, 49, 48, 46, **74**, 52, 50, 50, 50, 46; 19.2 fps, **no step down**               |
| the ask leaving                          | 49, 51, 51, 52~, 51~, 49~\*, 42 …; 21.1 fps, max 52                 | 49, 51, 51, 52, **67**, 47 …; 19.8 fps, no step down: the spike stays one late frame |
| full-screen move, accordion of six, peek | no step down                                                        | unchanged                                                                            |

**What is left for the split**: its frames 6 to 8 sit 0 to 2 ms over 50 (by an estimate that is
3 to 6 ms high on the frames around the spike), and the spike itself is 24 ms over. Pixel-exact
work left on the table: empty texels are 36 % of what the text blits walk (zero-runs could be
skipped; what an empty texel costs on the board is not known: `Work::empty` counts them for a
fit), the rows through corners of fills and strokes (4.7 µs a row, fitted, not taken apart).
The next lever is not pixel-exact and is a decision: see #79.

### Host renders and the lab

```sh
nix develop -c cargo run --release -p shrimp-render -- <scenario>|all --out /tmp/renders   # PNG per scene
nix develop -c cargo run --release -p shrimp-render -- split-in-motion --motion           # + morph frames (t 0.25, 0.5, 0.75)
nix develop -c cargo run --release -p shrimp-render -- split-in-motion --move 7 0,480,960  # one move at those ms
nix develop -c cargo run --release -p shrimp-render --bin bench                           # time, stack, heap, flash
nix develop -c cargo run --release -p shrimp-render --bin dots -- /tmp/dots                 # the position dots, against Cc2eDots
nix develop -c cargo run --release -p shrimp-render --bin overlay -- /tmp/overlay           # the shrimp overlay in every state, against R5dStage / R5dTalkFlow
nix develop -c cargo run --release -p shrimp-render --bin grid -- /tmp/grid                 # the grid through `Hub`: steps, an item opened (#222), touch on the roster (#223, `touch.png`)
nix develop -c bun run lab &                                                              # then:
nix develop -c crates/shrimp-render/scripts/core-vs-lab.sh /tmp/core-vs-lab [scenario…]  # side by side
nix develop -c crates/shrimp-render/scripts/morph-vs-lab.sh /tmp/morph-vs-lab            # moves, frame by frame
```

Scenes in focus with two or more widgets get the position dots as they show right after a
move (all of them; the lab shows a seeked scene so). **The position dots** (`dots`, #81): the
column is pushed after the composed frame (`Dots::push`, `dots::push`), one opaque fill per dot
and also for a hidden one (an empty rectangle in its place), so their coming and going changes
commands in place and the firmware redraws only those rows in the rightmost strip (`bench -- c6`
costs each frame of the shrink). `Dots` is their clock: `scene` (a move or arriving in focus
starts the 2 s), `wake`, `scale`, `next_change`.

`shrimp-render` plays a scenario's fixture (the compiled widgets, the scene of every step and
the answer a device shows on a Choice, `tests/fixtures/`) through `compose` and draws each frame strip by strip (`--columns N`, default
32, or `--bands N`; `--nearest`; `--snap` draws motion frames snapping, as before the morph;
`--crisp` with `Scope::Crisp`). `morph-vs-lab.sh` draws nine frames each of a split settling
(three thirds into a split), an accordion opening, a peek rising and settling, under the lab's
frames of the same moments. `core-vs-lab.sh` shoots the lab's simulator at the same moment
(`?capture#/simulator?id=…&seek=…`) and puts lab and core side by side per scene
(`<scenario>.jpg` per scenario). The lab shows a scenario at rest at a time, so of steps that
happen together only the last scene is compared. The bench's numbers are relative: compare
rows, and compare with the board (#34), not with the C6's budget.

### What it draws

Catalog version 2: Label (the byline's name), Headline, Value, Detail, Bar, List (#95), Choice, and the
byline from the root (`kind`, `mark`, `since`; the OS adds the question badge to an ask). The
hub sends fallbacks for the rest (Steps becomes a Bar, ShortCode a Value; Unit, Celebrate and
ScanCode have none and drop), so those scenarios differ from the lab on purpose.

**Cost of round 5** (bench, host, 32-column strips, at rest, against catalog version 1 on the
same panes): a full-screen agent 0.24 ms (0.25), two panes 0.24 (0.23), four 0.30 (0.21), an
accordion of six 0.40 (0.23). The extra is content: every pane draws a name, a time and a
headline (three text runs, longer than "Working") and an icon with its badge, and an ask keeps
its two stroked buttons down to a third (0.09 ms of the six's). Glyphs at a baked size take the
crisp path; a stroke walks only its ring.

### The shrimp overlay (`overlay`, #118)

Talking with the shrimp: the hub's `talk` message (`protocol::Talk`) drawn over the scene. The
firmware keeps one `Overlay` and one `DoublePress`:

```rust
if let Some(e) = overlay.hub(talk, now, &FontMeasure) { send(e) } // a `talk` from the hub; `listen-start` when it listens again
if double.second(t_down) { if let Some(e) = overlay.listen(now) { send(e) } }  // middle down within 250 ms of a single press; None while covered
if let Some(e) = overlay.press_from(button, presses.began(button), now) { send(e) }  // a short press while overlay.open(), with when it went down
if let Some(e) = overlay.touch_from(&gesture, finger_down, now) { send(e) }            // a gesture on the overlay, with when the finger landed
if let Some(e) = overlay.poll(now) { send(e) }           // 8 s without speech; a reply's and an error's clock (`shown`, `hold`); the link's 10 s
overlay.finger(down, now);                               // a finger came down on the glass / the last one left: it holds a reply
if let Some(e) = overlay.cover(screen::cover(&panel), now) { send(e) }  // every round: can the overlay be seen (below)
overlay.stop(reason, now, &FontMeasure);                 // the hub's `stop`: a listen ends (`cap`, `busy`: the dots at once)
overlay.lost(now, &FontMeasure);                         // the link dropped: listening or thinking, "I lost the connection. One moment."
overlay.welcome(talk, now, &FontMeasure);                // `welcome`'s talk state (#100): the truth; None from an older hub
if overlay.shows(now) { overlay::dim(&mut list); overlay.push(&mut list, now); }  // after compose (and the dots)
overlay.next_at(now)                                     // the next frame: rise / sink at 30 fps, a dot step, a bar step, a part
```

- **The dim** is `dim`: every colour of the composed scene's commands at `Overlay.dim` (half),
  so no pixel blends; a scene that does not change keeps the same commands, and the firmware's
  partial redraw draws only what the overlay changes. Opening and closing redraw the scene once
  (its colours change), as a cut.
- **What changes after the entrance:** the shrimp's eye (listening is wider), the thinking dots
  (one dot's 10-unit box every 300 ms; two commands change), the level, the reply's bar (a step
  every 100 ms, snapped to whole pixels so a step changes one column strip's rows), a part.
- **A reply's clock** (design round 8, `R8Reply`): `show_ms` (1 s + 70 ms a character, at
  least 2 s) for each part of `fit` (parts of three lines of 17, at most three, cut at a
  sentence's end when the rest fits); `bar` how far it has filled; `held` whether a finger
  (`finger`) or the middle button holds it. `poll` turns the parts and closes a reply that ends;
  to a hub that sent `paced` it says `shown` at the end and `hold` once a hold has lasted a tap's
  length. The same words again (a new `rev`, `mine` changing) keep the bubble and its clock.
  Icons in a bubble follow `icon_y` (centred between the top edge and the bar's top).
- **An error** (`R8Errors`): the warning mark (`badgeWarning`, `Overlay.warn`) leads the words
  (fit in `errorTextW`), a bar under them on the same clock as a reply's (at least
  `ERROR_MIN_MS`, 3 s), the shrimp's eye a cross (two strokes). `poll` closes it at its end with
  no event; left and right close it, middle listens again (`begin`) unless it is a refused
  listen, voice not set up or the link still down. A `talk` may carry a `note` (the dim line
  under the words: where the fix is).
- **Listening again** (the first spoken playtest): `hub` returns `ListenStart` when the hub turns
  a reply that awaits to listening in the exchange this device owns (`mine`: it opened it or
  sent the last sentence); the firmware then captures and streams as after its own double
  press. A device that only shows the exchange starts nothing. `last` remembers who sent the
  last sentence past the overlay closing: a reply that opens a closed overlay (the hub's "reply
  first, then the work", after the person closed the first bubble) is `mine` again on that
  device. A `listening` or `thinking` the device did not cause (another device's listen, a
  typed sentence) clears both. `stop(Cap)` turns listening into thinking (no event: the hub
  transcribes what it has); `lost` shows `LINK_LOST` while it listens or thinks (and waits:
  `LINK_WAIT_MS`, 10 s, then `poll` shows `LINK_DOWN` with its bar), else closes.
- **Whose exchange** (#100): a `talk` with `mine` (a hub that says so) is believed: `mine` and
  `last` follow it, no guessing, and a listen of this device the hub gives to another device is
  not `mine` any more (the firmware's capture stops). `stop(Busy)` ends a listen of this device
  as the cap does (the dots; never the silence's `dismiss`). The middle press on a `listening`
  that is not this device's (`mine: Some(false)`) asks to listen (`begin`, `listen-start`), never
  `listen-end`. Answers carry the hub's revision (`hub_rev`, from the last `talk` with `rev`) in
  `Event::Talk { rev }`; `ButtonChoice::rev` is the widget's rev when the choice was picked, for
  `Event::Choose { rev }` (the firmware names it only to a hub whose `welcome` carried `talk`).
  `welcome(talk)` shows the hub's state at once (over a bubble left from before a hub restart),
  turns the waiting link-lost bubble into the device's own `LINK_BACK` (a reply that awaits; at
  its end `poll` returns `ListenStart`, left closes it with no event) when the hub says idle or
  is older (None), and closes everything else for an older hub. The lab's `sim/overlay.ts` mirrors all of it (`welcome`, `stop`), and its
  `overlay.test.ts` has the same cases.
- **The link drop's one automatic listen** (the review of round 8): `armed` is set by the
  person's own `begin` and listen-ending middle press, and spent by any answer of the hub (a
  reply, an approval, an error), by losing the exchange (`mine` false) and by the automatic
  listen itself (`poll` on `LINK_BACK`; the 35 s cap keeps it as it was). `lost` remembers
  `back = mine && armed`; `welcome` gives `LINK_BACK` only then, and otherwise closes the
  waiting bubble when the hub is idle.
- **The vectors** (`tests/overlay-vectors.json`): `overlay_vectors` runs round 8's rules as
  scenarios (the reply's clock and parts, the hold, the question guard and got it, a question
  cut in, the header with its cutting and the detail's pages, a cut question whose Yes waits
  for the detail's last page, questions without an id, a question in parts, the link drop with
  its one automatic listen, an error's time) and the times (`show_ms`, `error_ms`). The lab
  replays every step (`sim/vectors.test.ts`: the same event, state, drawn words and whether Yes
  is on) and the hub checks the times and its backstop's (`bubble-time.test.ts`). A deliberate change:
  `SHRIMP_WRITE_OVERLAY_VECTORS=1 cargo test -p shrimp-core vectors`, then make the lab follow.
- **"Update?"** (`update::ask`, #265, design round 10): the device's question about its own
  hub's offer (`origin` `auto`), with no message of its own (Update: the first `pull`; Later:
  `refused` `approval`). `Question` holds the offer and its stage (waiting, shown, chosen,
  approved), opens after a calm, quiet minute (`may_open`, `QUIET_MS`), takes a hold or a tap
  begun `GUARD_MS` after it was seen (`accepts`, the trust question's guard), wears the check
  `GOT_IT_MS`, keeps Later for that image until the next local day (`local_day`, else
  `LATER_MS`), and hands the transfer the owner's Yes (`due`: `origin` `approved`). `assess` is
  `check_offer` without the checks a Yes and a wait can change (idle, power, memory), so a held
  offer is checked again when it starts. `Around` is the one rule for calm (the scene, no ask,
  the shelf closed) and quiet (no button down, no finger on the glass); `left_hold` takes the
  shelf's hold away while an update runs. Host tests in `update/ask/tests.rs`; the lab mirrors
  it in `device/update.ts`.
- **After an update** (`update::after`, #266, design round 10's moments 3 and 4): what the
  shrimp says once it restarted or gave up, with no message of its own. `line` is the round's
  reason table (`Ended` and the protocol's `Reason` to "Went back" / "Stopped" and the line, or
  `None` for what the hub sorts out by itself); `splash_version` names the firmware on the boot
  after an update ("Connected · 0.3.0"); `strip_words` and `strip_widget` make the strip
  "Updated to 0.3.0" (`STRIP`, its fallbacks where it does not fit). `Moments` holds the card
  ("Went back", "Stopped": `may_open` on a calm lit panel, `seen` / `unseen`, `press` after
  `GUARD_MS`, `offered` / `started` drop a "Stopped" after `gap`, which waits `RETRY_MS`) and the
  strip (`proven`, `strip_seen`, `STRIP_MS` from when it is seen). The card is
  `splash::Card::Told`, the strip goes over the hub's scene with `splash::with_strip`. Host tests
  in `update/after/tests.rs`; `update/after-vectors.json` (`SHRIMP_AFTER_WRITE=1 cargo test -p
shrimp-core after_vectors`) is what the lab's `device/after.ts` replays.
- **The question guard** (`QuestionGuard`, the review of round 8): an approval takes an answer
  only from an input that began `QuestionGuard::MS` (400) after the question was on screen (the
  rise's end when it opens the overlay, else when it cut in). `press_from` and `touch_from` take
  that start (`Presses::began`, the finger's landing); `None` answers nothing, and `press` /
  `touch` (the start = now) are for tests and the simulator. The middle button (more) is no
  answer. While "got it" shows (`GOT_MS`) no press acts. `Presses` cancels a held button when a
  second goes down before anything acted. The guard is its own small type so the OTA
  questions' guard can become the same one later. **Covered:** see below; the question counts
  as on screen only from when it shows again: a press or a touch begun on what covered it
  never answers it.
- **Whether the overlay can be seen** is one decision, `screen::cover(&Panel)` (`screen.rs`):
  the panel's card (every splash card: boot, Wi-Fi, connecting, asleep, too old, low battery,
  not set up, ready to pair; safe mode; "Update?" and "Plug me in"; "Updating", "Checking" and
  "Restarting", the last three above approvals), a pairing screen, the
  control centre and its questions (such as the trust question), the hold's screens, a
  preview, a dark panel. `Cover::Seen` draws it; `Hidden` and `Above(Safe | Update)` cover it.
  The firmware builds the `Panel` every round and hands the answer to `Overlay::cover`, which
  does everything the privacy rule needs: a listen this device holds ends (`talk` `dismiss`),
  `listen`, the hub's listen and the link's listen again start nothing (the last waits), no
  press, touch or finger reaches it (nor, afterwards, one begun while it was covered or before
  it opened: `seen_from`), a paced reply's clock waits (`hold` once, no run-on) and
  runs at least 1 s more once seen, and under `Above` an approval says `unshown` once (`why`), then `shown` (naming it) once it is
  seen. An approval in parts counts no part as seen while covered (its cycle restarts once seen);
  `LINK_BACK`'s automatic listen lapses unless it is seen within `LINK_WAIT_MS` of the link's
  return (`listen_by`); after a dark panel the firmware calls `visible_from(idle.visible_from(t))`
  right after `Idle::shown`, so a guard and the parts count from the end of the fade up.
  The order of who holds the screen (`screen::Layer::ORDER`) is written there too, once, and
  who takes a press, a hold's set-up or a touch (`screen::takes`): the control centre whenever
  it is open (the trust question over an open overlay takes its Yes), else the overlay, else
  the scene.
- **An approval's words** (`Ask`): the header cut with `cut_mid` (the tool keeps both ends),
  the question under it cut to its head and tail (`fit_ends`), and the detail's rows: every
  `detail` value as received, wrapped, then the cut question whole, four rows a page.
  `Ask::cut` (the bubble cut the question, or a question past three parts ended in …): the
  bubble's bar counts the bubble and the detail's pages (`seen_pages`), and `seen_all` (which
  turns the Yes pill on) waits for the detail's last page. A new question (`asks` in `set`) is
  another id, other words or one after any other state.
- **The microphone, then the waves:** listening draws the glyph `mic` (`Overlay.mic`, 30 units,
  baked at its one size, centred in the level's bubble at whole pixels) until the first
  speech; `hear(true)` then returns true once (the picture changes) and the level shows from
  there on (`level` keeps its reading meanwhile and says nothing changed). A new listen starts
  with the microphone again.
- **The level** (#123): `Overlay::level(q)` takes the microphone's step (`audio::level`, 0 to
  `audio::LEVEL_STEPS` = 8, from −60 to −30 dBFS RMS) and says whether the picture changed (only
  while listening, only on a new step); each bar stands at `levelBar` plus its share of the
  design's height. Without a reading (the simulator) the bars are flat in silence and full while
  speech is heard, as before. `push` draws the same commands in the same order while nothing
  changes (tested).
- **Speech** (`audio::SpeechGate`, one per listen; playtest 1 on the desk: room sound at −50 dBFS
  counted as speech at 515 ms against the old fixed −52, so the 8 s silence close never ran).
  No model: the gate measures the room. Its readings (the firmware's, every 100 ms) during the
  codec's first `SETTLE_MS` (500) are ignored. The **floor** is the 10th percentile of the last
  `FLOOR_READINGS` (40: 4 s) readings: a quiet moment lowers it at once; a noise that goes on
  fills the window and becomes the floor, so steady noise stops counting. For the first
  `EARLY_MS` (1.5 s) after the settling the floor is at most −45 dBFS (a person who speaks from
  the first moment is not taken for the room). **Speech starts** after `SPEECH_ON_READINGS` (2)
  readings in a row above floor + `SPEECH_ON_DB` (6 dB), never below `SPEECH_MIN_DBFS` (−55: a
  silent room does not make a breath speech), and **ends** after `SPEECH_OFF_READINGS` (3) in a
  row at or below floor + `SPEECH_OFF_DB` (3 dB, the hysteresis). A loud reading is judged
  against the floor before it. `hear(speech, at)` gets the gate's answer, and when it ends `at`
  is `last_speech()`: the 8 s close runs from the last reading that counted as speech. The
  constants are first guesses from spike #88 (night room −62, speech −42 RMS, peaks −28) and
  the desk's −50: the board run in firmware.md ("Speech: what a board run should measure") sets
  them. Host tests (`audio.rs`) play synthetic traces through the gate and the overlay's
  silence rule:

  | Trace (a reading every 100 ms)                                                              | First speech | Last speech                  | The listen closes |
  | ------------------------------------------------------------------------------------------- | ------------ | ---------------------------- | ----------------- |
  | a quiet room, −62 ± 1                                                                       | never        | —                            | 8.0 s             |
  | the desk: a steady hum at −50 (also after a loud settling)                                  | never        | —                            | 8.0 s             |
  | a fan, −45 ± 2                                                                              | never        | —                            | 8.0 s             |
  | a click (one reading at −20) in −60                                                         | never        | —                            | 8.0 s             |
  | a keyboard burst, 2–3 s, −38/−48                                                            | 2.1 s        | 2.9 s                        | 10.9 s            |
  | a voice 1.5–5.5 s (syllables, dips, pauses) at −45, −38, −28 in −62; −40 in −50; −36 in −45 | 1.6 s        | 5.4 s                        | 13.4 s            |
  | a voice 4 dB over a fan                                                                     | never        | —                            | 8.0 s             |
  | a voice from the first moment (−36 in −60)                                                  | 0.7 s        | 4.9 s                        | 12.9 s            |
  | a noise from 3 s on that never ends (−42)                                                   | 3.1 s        | 6.6 s (then it is the floor) | 14.6 s            |
  | a noise as loud as a voice from the start (−38)                                             | 0.7 s        | 1.9 s                        | 9.9 s             |
  | a television (loud and quiet in turns, all along)                                           | 0.7 s        | 34.9 s                       | the 35 s cap      |

  The simulator needs no gate: it hears the typed sentence (`hear(sentence !== "")`, the same
  `hear` contract).

- **The shrimp** is the glyph `assistant` baked at its one size (112 units, 224 px, 25 KB at
  4 bits), placed at whole pixels while it rises, so it is blitted crisp; its eye is a filled
  circle. The tail is the glyph `talkTail` (30 units) between the bubble's black ring and its
  fill.
- **Events** (`protocol::Event`): `ListenStart { audio }` (the firmware names
  `AudioFormat::PCM16`: `pcm16` at 16000 Hz, then streams `audio::encode_frame`s), `ListenEnd {
text }` (the firmware sends no text), `Talk { answer, approval }` (`dismiss`, `yes`, `no`). The outbox keeps the
  listen events and a dismiss like a press (10 s), an answer like a choice.
- **Tests:** `overlay/tests.rs` (the state machine, the button map, the double press's window,
  the timers, the rise, the text fit and paging, what is drawn, the dim, listening again, the
  cap, the link lost, the microphone before the first speech); the lab's
  `sim/overlay.test.ts` checks the same numbers.

### Receiving checklist edits (#363)

The [firmware](firmware.md#shared-checklists-369), [paired simulator](lab.md#paired-checklists-367)
and core implement the
[receiver contract](../../packages/protocol/README.md#checklist-edits). The
[focused layout and touch path](#focused-checklist-in-the-core-365) below wrap steps 3–4.

1. In the verified encrypted `Connect::finish` callback, build and sign `Hello::for_link`
   as usual. A ready caller uses `to_json_with_rows()` to get the text and an optional
   single-use `RowLink`. After sending that hello, pass the receipt to `Hub::begin_rows`
   before this connection’s welcome. Ordinary `to_json()` always omits the echo.
2. Feed every current-link frame through `Hub::receive(json, still)` in order. The
   separate `HubMessage::parse` path reads ordinary display messages only. Reconnect
   for full definitions on `Effect::Resync` or frame loss. Call `Hub::reset` on disconnect
   even when the last picture stays visible. Ignore frames from previous connections.
3. Capture `Hub::row_render()` before drawing the resting frame. Pass that receipt
   with the presented frame to `Hub::settled_rows` in place of `settled`. Report local
   covers (including sleep) with `cover_rows(true)` and their end with `cover_rows(false)`.
   Redraw on wake. An unused offer can survive a local cover, but every press and
   render receipt from before the cover is invalid. Hub talk is automatic.
4. For a visible hit, pass the widget ID and original `Part::RowText(i)` or `RowDot(i)`
   index to `row_down`. Call `cancel_row` on movement off the target, gesture cancellation
   or navigation. Hit test again for `row_up(widget, i, &mut outbox)`. Send the returned
   text once on this connection. The number shares the outbox sequence but the edit
   never enters its queue. Use `row_timeout(n)` if confirmation times out.
5. Drain `take_row_result()` after each message, timeout or disconnect. Only `Saved`
   confirms a commit. For `Stale` and `Unavailable` use the protocol’s feedback.
   A bare ack, timeout or link loss gives `Unknown`. Resync if needed. Leave the checks
   as drawn until the hub supplies new rows, even if the result arrives first.

`hub/rows.rs` holds at most eight drawings (the hub’s active display limit), one
offer, one press and one pending number. The shared [recording](../../packages/protocol/checklist.json)
is checked by the protocol tests and replayed in `tests/checklist.rs`.

### Focused checklist in the core (#365)

[Geometry and gestures](../design/README.md#focused-shared-checklist) follow Round 7.
To reproduce the five 480 × 480 PNGs and run the receiver and touch tests, from the
repo root run

```sh
nix develop -c cargo run -p shrimp-render --bin checklist -- docs/design/builds
nix develop -c cargo test -p shrimp-core --test checklist
```

The host uses the protocol recording with synthetic labels and the core rasterizer
in column strips. The signed hello fields are stand-ins. No connection is opened.

Keep one `touch::rows::RowTouch` per input stream and use the same monotonic clock for
presentation and input. Firmware sends the recogniser’s samples and decisions together
from the driver to the main loop.

1. Before input and whenever screen ownership changes, call `Hub::cover_rows` with
   the combined condition. Include `screen::cover(&panel).covered()`, dim or asleep,
   any layer above the scene, local overlay animation and any transition. Consume
   wake contacts. On uncover, clear the cover and request a fresh resting frame even
   if the hub sent nothing. Hub talk also revokes the offer and needs a new one.
2. At rest try `Hub::compose_rows(&frame, &measure, feedback)`. This captures
   `row_render()` before layout and returns a `RowFrame` with its `display` and the
   hit boxes from the actual keyed dots. Draw it directly, bypassing the ordinary
   List cache and content morph. Keep normal position dots. After the last strip,
   call `page.present(&mut hub, &frame, now)` with that frame. It calls
   `settled_rows` and installs hits only for a matching receipt. A page turn
   invalidates the receipt even on a round trip with identical geometry. A redraw
   of the same view keeps its rest clock. For `None` use the ordinary composition
   and `settled_rows(&frame, None)` at rest.
3. For scene input pass **every** sample and `recogniser.feed(sample, now)` to
   `rows.feed(&mut hub, sample, touch, now, &mut outbox)`, even when `touch` is
   `None`. Forward a polled cancellation with `Sample::up()`. A tap reports its
   start, so the adapter checks every point and the last position before lift.
   `RowAction::Pass` continues ordinary routing including flicks. Stop on
   `Consumed`. For `Send(n, text)` send once and handle timeouts as above. Cancel
   a press when another input takes over. Route short presses and `Action::Step`
   through `Hub::press` as for grids. Redraw when taken locally. A page turn
   changes no widget revision and needs no hub event.
4. Drain results as in step 5 above. While the same list remains visible, pass
   the result as `feedback` for a short interval, then redraw with `None`. The
   caller owns the timer and can use `RowResult::feedback()` elsewhere if the
   list has gone away. The page stays readable between offers, with taps blocked
   until the new drawing and offer settle.

### Touch (`touch`, #145)

Design round 7's B · direct, as flicks ([the design README](../design/README.md#touch)). The
firmware's task feeds `Recogniser::feed(sample, ms)` with each report (contacts and the first
point, in design units: `cst92xx::Map::sample`) and `poll(ms)` when no report comes; it says
`Touch::Down`, then exactly one `Touch::Gesture` or `Touch::Cancel` per contact. The main loop
then asks `rules::scene` (the hub's scene: `Action::Tap`, `Answer`, `Step`, `Dismiss`, `Tiles`),
`rules::control` (the tiles) or `Overlay::touch` (the overlay), and `Idle::touch` for the wake
(None: asleep by the Sleep tile, only a button wakes). `target::at` is what a point hits;
`target::option_areas` grows an ask's buttons to the 44 of a target that acts. Every number is
`metrics.Touch`. Tests: `touch/tests.rs` plays `packages/schema/touch-gestures.json` (the lab's
`sim/touch.test.ts` plays the same file), the report and the axes, the hit areas per pane size,
the rules per screen, the wake. `control::push_hold_word` draws the hold's word ("Dismiss" or
"Hide", `shelf::PutAway::word`) and `control::push_mark_glyph` its mark; a sideways flick puts
away what `shelf::put_away` allows for the hub's level (`Scene::shelf`); from the left edge band
(`SHELF_BAND`) a flick right opens the shelf where `shelf::opens` (`Action::Shelf`) and is
nothing elsewhere (a swipe from the band never puts away), and on the shelf a tap on the hero or
the pointed icon is `Action::Bring`. Where the hold only opens the shelf, `control::push_mark_word`
draws the mark with "Shelf" (`shelf::mark_word`). `shelf::InUse` paces the in-use event (every
`IN_USE_EVERY_MS` at most while the device steps the open shelf); a `roster` grid keeps its
pointer by item id across patches (`widget::carried`).

The control centre's tile **Clear** (#255, `control::Tile::Clear`, where Speed was) reads its
counts from the hub's scene: `Scene::on_screen` (a focus's dots, else the panes and a peek, never
`os:shelf`, plus `overflow`) and `Scene::clearable` (absent from an older hub),
through `control::Status::of_scene`. Lit, middle (or a tap) gives `Effect::Clear` and closes the
tiles; the firmware sends `protocol::Event::Clear`. Muted (`clearable` 0: no hub, an older hub,
nothing to clear) a press is `Effect::None`. Its glyph is `clear` (`glyphs.json`), baked on the
device ladder in place of `speed`, which the device no longer draws. The lab's twin of the counts
is `sim/clear.ts`.

## Add an element

1. `widget.rs`: a `Kind` variant, its props in `Kind::parse`, its type name in `type_name`, and
   the type in `DRAWN` (the `hello` list: the hub stops sending a fallback for it).
2. `layout/`: where it goes. In the column (full, half) a block in `column.rs` (its place in the
   visual order comes from `columnOrder` in the tokens); in the ask or the outcome (`ask.rs`) if
   the lab's `layoutAsk` / `isOutcome` take it; in a row (third, quarter, strip) its part of the
   line in `row.rs`; a shared draw in `parts.rs`. Its form at each size comes from the drop table;
   its sizes from its `metrics`.
3. `display.rs` only if it needs a new kind of command; `build/bake.rs` (`glyph_sizes`) if it
   draws a glyph of `glyphs.json`.
4. Add it to `CORE_ELEMENTS` in `packages/lab/src/core-fixtures.ts`, run `bun run core:fixtures`,
   and give it a widget in `tests/elements.rs`.

## Tests

```sh
nix develop -c cargo test -p shrimp-core                     # just the core
UPDATE_SNAPSHOTS=1 nix develop -c cargo test -p shrimp-core  # accept changed snapshots (read them first)
nix develop -c bun run core:fixtures                         # rewrite the lab fixtures
```

- `tests/lab.rs`: every shared scenario's scenes and the frames in motion between them, against
  what the lab computes (`tests/fixtures/`, written by `packages/lab/src/core-fixtures.ts` with the
  lab's estimate measure on both sides, so it checks the logic, not the fonts). Differences on
  purpose are listed in `KNOWN` with the reason; the test fails when one matches again. A lab test
  fails when the fixtures are stale (scenarios, tokens or the lab's layout changed).
- `tests/morph.rs`: the content morph against the lab: every transition of every scenario at
  t 0.25, 0.5 and 0.75, each pane the lab draws as items (which items, in which order, opacity,
  every text line's place, size and colour, every rectangle and glyph); a pane the core keeps on
  the rest path must draw the same. Then: an element that drops out, a status change during a
  size change, a ticking time during a move, an interrupted move, the first and last frame of
  every move against the rest frames, and morph frames as display lists
  (`tests/snapshots/morph/`).
- `tests/elements.rs`: agents (working, waiting, asking, done, failed) and a timer at every size
  class with the real font metrics: the byline, the hero, the ask down to a third, the outcome;
  snapshots in `tests/snapshots/elements/`.
- `tests/scenes.rs`: every scenario's scenes as display lists (`tests/snapshots/scenes/`), list
  size, strips, a ticking value that keeps its layout for a whole minute, a surface cross-fade.
- Unit tests next to the code (time, fonts, protocol, text fitting, frames); `raster/tests.rs`
  and `raster/shape.rs`: strips against whole frames, the screen corner, clips, opacity,
  fractional edges, strokes, crisp and scaled text, a character a size lacks, glyphs.
- `crates/shrimp-render/tests/golden.rs`: six scenes against PNGs in `tests/golden/`
  (`UPDATE_SNAPSHOTS=1` rewrites them; look at them first), and every scene of every scenario
  drawn the same in 32- and 13-column strips, bands and one piece, bilinear and nearest.

The gate also runs clippy for `wasm32-unknown-unknown` (all features): on the host,
dev-dependencies pull `std` into the build and hide a float method `core` lacks.

## Rules

- `no_std + alloc` only; float helpers `core` lacks are in `num.rs`.
- Every size, gap and rule from the tokens. A rule the lab hard-codes that round 5 might change
  goes into `tokens.json` and both renderers read it.
- **Time values follow the lab's rule** (`docs/design/README.md`, "Time values are fitted in
  their widest form"): a time is measured as its shape (`time_shape`: `3m 5s` is `#m ##s`) with
  every digit place at the style's widest digit, so its size, its cut and the box it is placed in
  hold every second; the shape grows only at 10 s, 1 min, 10 min, 1 h, …. It is **drawn with its
  own digits** (proportional, no tabular cells). A time is one word (it never wraps), and a text
  ending in one is cut before it, keeping the separator (`Bash · git pu… · 3m 30s`). A
  right-aligned time (a row's value) keeps its right edge and the mark beside it stays put; a
  left-aligned one keeps its left edge.
- **An answered Choice** (`Pane::answer`, or `compose_answered` for a whole frame): the device
  sets it when a button answers (device-local; the scene carries no answer). The chosen button is
  filled with a check, the other dimmed, and the Choice has no touch targets. A `Hit` carries the
  option's index for it.
- **Moves reuse layouts:** `compose_cached(…, &mut LayoutCache)` keeps pane layouts between
  frames, keyed by widget and rev, size, corners, surface, answer and the next tick of its time
  values (a `$progress` bar holds still between its redraw steps, `Progress::next_change`, as at
  rest). A `patch` keeps the rev: the caller clears the cache when a widget changes. The firmware
  does (compose went from 7 to 9 ms a frame to about 2 on the C6).
- **Rasterizer costs on the C6** (no FPU, no unrolling of `[u16]::fill`): opaque runs are filled
  with unrolled 32-bit stores (`fill_px`), and the rows of a corner with the screen's radius take
  their insets from a table (`SCREEN_INSET`) instead of a square root per row. Both are pixel
  exact (the goldens). Blending (alpha below 255) is still about 185 ns a pixel there (reused
  when pixel, colour and strength repeat), a square root about 2.4 µs (avoid them per pixel and
  per row: see the C6 estimate above).
- Keep the display list small: a full screen is tens of commands, a few kilobytes.
- The drawing paths (`raster`) stay integer only and allocate nothing; check with the bench.
