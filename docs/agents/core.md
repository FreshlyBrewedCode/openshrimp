# The Rust core

`crates/shrimp-core`: the _device truth_ ([ADR 0001](../adr/0001-renderer.md)). A compiled widget
(the protocol's `define`) plus a pane becomes a **display list** of flat draw commands; a scene
becomes pane rectangles, and two scenes a frame in between. `no_std + alloc`: it runs on the
ESP32-C6 and, later, as WebAssembly in the lab. No pixels yet (the rasterizer is #32).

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

The way through: `HubMessage::parse` → `Widget` / `Scene` → `frame_of` (or `interpolate`) →
`compose` → `DisplayList`. Each `Cmd` knows its bounds, so a rasterizer drawing a column strip
takes `list.touching(&strip)`. Clips nest: the screen's rounded corners, then each pane.

Units: layout and frames work in **design units** (`f32`, the 240 square); the display list is in
**1/16 device pixels** (`i32`, ×2 ×16). Text commands carry the line box; `TextCmd::baseline` and
`TextCmd::glyphs` give the baseline and each glyph's origin on the same pen the layout measured.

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
Which sizes get baked into bitmaps is #32's business
(`bakedFontSizes()` in `packages/schema` lists them).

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
- Unit tests next to the code (time, fonts, protocol, text fitting, frames).

The gate also runs clippy for `wasm32-unknown-unknown`: on the host, dev-dependencies pull `std`
into the build and hide a float method `core` lacks.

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
- Keep the display list small: a full screen is tens of commands, a few kilobytes.
