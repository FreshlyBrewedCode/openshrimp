# The Rust core

`crates/shrimp-core`: the _device truth_ ([ADR 0001](../adr/0001-renderer.md)). A compiled widget
(the protocol's `define`) plus a pane becomes a **display list** of flat draw commands; a scene
becomes pane rectangles, and two scenes a frame in between; the rasterizer draws any rectangle
of it into an RGB565 buffer. `no_std + alloc`: it runs on the ESP32-C6 and, later, as
WebAssembly in the lab. `crates/shrimp-render` (std) renders the shared scenarios on the host.

## How it is organised

| Module                        | What it does                                                                                     | Lab reference                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------ |
| `tokens`                      | Colours, surfaces, statuses, motion, the `square-240` profile, generated from the schema files   | `render/tokens.ts`                   |
| `font`                        | Space Grotesk advances and pair kerning per weight; `Measure`, `FontMeasure`, `EstimateMeasure`  | `render/measure.ts`                  |
| `time`                        | `$countdown`, `$elapsed`, `$progress`; ISO timestamps; `time_shape` (a time's widest form)       | `packages/schema/src/time.ts`        |
| `protocol`, `widget`          | Hub messages parsed from JSON (`define`, `patch`, `scene`, …), `hello` and events written        | `packages/protocol`                  |
| `layout` (`column`, `row`, …) | Widget + pane → which elements show, in which form, where (design units, keyed per element part) | `render/layout.ts`                   |
| `frame`                       | `frame_of(scene)`, `interpolate(a, b, t, ms)`, easing, corners, separators                       | `sim/frame.ts`                       |
| `display`                     | `compose(frame, widgets, now, measure)`: the screen as commands in 1/16 device pixels            | `render/WidgetPane.tsx`, `SceneView` |
| `input`                       | Which Choice a device's buttons answer (`button_choice`); numbered events until `ack` (`Outbox`) | `device/state.ts`                    |
| `buttons`                     | The one table: physical button → protocol name → navigates / answers; `to_hub` (see firmware.md) | `sim/Device.tsx` (the button row)    |
| `pace`                        | A device's motion speed and easing; `Timeline`: a move's absolute frame schedule                 | (device only)                        |
| `idle`                        | Dim and screen off: `Idle` (active → dimmed → off, fades), news between scenes, countdowns       | (device only)                        |
| `settings`                    | The `tune` settings a device keeps: parsed, clamped, written back as one `key=value` line        | (device only)                        |
| `raster` (feature `raster`)   | `draw(list, area, buf, opts)`: any rectangle of a display list into RGB565; `raster::baked` data | the browser's canvas                 |

The way through: `HubMessage::parse` → `Widget` / `Scene` → `frame_of` (or `interpolate`) →
`compose` → `DisplayList` → `raster::draw` per strip. Each `Cmd` knows its bounds, so a rasterizer drawing a column strip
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
- glyph names become `GlyphId`, `shrimpStates` becomes `shrimp_look(state)`.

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
- **Glyphs of `glyphs.json`**: bilinear from the nearest larger rung of their ladder, one colour
  per role, fitted and centred in the command's box like an SVG view box.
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
  (`REDUCED_CHARS`). Thresholds are constants at the top of `bake.rs`.
- **4-bit coverage**, two pixels to a byte (`baked::texel`).
- **Glyphs**: every glyph and colour role of `glyphs.json` at a ladder of four rungs per octave
  from 16 to 192 px (the view box's long side), drawn with a small vector rasterizer (arcs, paths
  with lines and curves, circles, rounded rectangles; 6×6 supersampling).

Flash: about 2.3 MB in total, 2.0 MB of text (the 144 px size alone is 346 KB) and 254 KB of
glyphs. `cargo run --release -p shrimp-render --bin bench` prints the table per size.

### Host renders and the lab

```sh
nix develop -c cargo run --release -p shrimp-render -- <scenario>|all --out /tmp/renders   # PNG per scene
nix develop -c cargo run --release -p shrimp-render -- split-in-motion --motion           # + half-way frames
nix develop -c cargo run --release -p shrimp-render --bin bench                           # time, stack, heap, flash
nix develop -c bun run lab &                                                              # then:
nix develop -c crates/shrimp-render/scripts/core-vs-lab.sh /tmp/core-vs-lab [scenario…]  # side by side
```

`shrimp-render` plays a scenario's fixture (the compiled widgets, the scene of every step and
the answer a device shows on a Choice, `tests/fixtures/`) through `compose` and draws each frame strip by strip (`--columns N`, default
32, or `--bands N`; `--nearest`). `core-vs-lab.sh` shoots the lab's simulator at the same moment
(`?capture#/simulator?id=…&seek=…`) and puts lab and core side by side per scene
(`<scenario>.jpg` per scenario). The lab shows a scenario at rest at a time, so of steps that
happen together only the last scene is compared. The bench's numbers are relative: compare
rows, and compare with the board (#34), not with the C6's budget.

## Add an element

1. `widget.rs`: a `Kind` variant, its props in `Kind::parse`, its type name in `type_name`, and
   the type in `DRAWN` (the `hello` list: the hub stops sending a fallback for it).
2. `layout/`: where it goes. In the column (full, half) a block in `column.rs` (its place in the
   visual order comes from `columnOrder` in the tokens); in a row (third, quarter, strip) its part
   of the line in `row.rs`; a shared draw in `parts.rs`. Its form at each size comes from the drop
   table; its sizes from its `metrics`.
3. `display.rs` only if it needs a new kind of command.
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
- `tests/elements.rs`: each element at every size class with the real font metrics; snapshots in
  `tests/snapshots/elements/`.
- `tests/scenes.rs`: every scenario's scenes as display lists (`tests/snapshots/scenes/`), list
  size, strips, a ticking value that keeps its layout for a whole minute, a surface cross-fade.
- Unit tests next to the code (time, fonts, protocol, text fitting, frames); `raster/tests.rs`
  and `raster/shape.rs`: strips against whole frames, the screen corner, clips, opacity,
  fractional edges, strokes, crisp and scaled text, the reduced character set, glyphs.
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
  exact (the goldens). Blending (alpha below 255) is still about 220 ns a pixel there.
- Keep the display list small: a full screen is tens of commands, a few kilobytes.
- The drawing paths (`raster`) stay integer only and allocate nothing; check with the bench.
