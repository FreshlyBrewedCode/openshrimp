# 0001: Our own Rust renderer behind a display list, plus a React design lab

- Status: accepted (2026-12-04)

## Context

The device must draw 18 flat elements with smooth collapse and stacking transitions on a 480×480
QSPI AMOLED, first on an ESP32-C6 (512 KB SRAM, no PSRAM: a full frame doesn't fit), then on an
ESP32-S3 (8 MB PSRAM). The browser must preview widgets faithfully, and the design language is
still evolving.

Options considered:

- **LVGL (C):** proven on ESP32, fonts, animation, drivers; also compiles to WebAssembly. But it
  brings a large widget set and a flex/grid layout we would fight; our collapse model is ours
  either way; its Rust bindings are immature, so the core would be C or a hand-made bridge.
- **Slint (Rust):** line-by-line renderer suits low RAM, but its MCU path is documented for
  boards with PSRAM, and an open-source firmware would have to take the GPL.
- **embedded-graphics alone:** no anti-aliasing, compositing or animation.
- **Our own renderer:** only what the catalog needs (anti-aliased rounded rects, text from
  Space Grotesk glyphs baked at a few sizes, a few pre-drawn glyphs, QR blocks, confetti);
  roughly 1,500–3,000 lines with crates such as tiny-skia and build-time font rasterization.

## Decision

- A Rust core takes widget + pane size → layout → a **display list** (flat draw commands) → a
  rasterizer that renders **any rectangle of the screen into a buffer**: bands on the C6, full
  frames on the S3. Same code on both.
- The core compiles to WebAssembly and draws into a canvas in the browser: the device's exact
  pixels.
- Alongside it, a **React design lab** is the _design reference_ where the design language and
  motion evolve fast. Rust is the _device truth_. One shared tokens file and shared scenario
  files keep them in step; later a check compares screenshots of both.
- React comes first (fastest to useful output); the Rust core starts alongside it.

## Consequences

- Two renderers to keep in step; mitigated by shared tokens, scenarios and screenshot checks.
- If our rasterizer proves too slow on hardware, **LVGL can become the backend** behind the
  display list without touching layout or collapse logic.
- Fonts are baked at fixed sizes; the type scale must be a small, fixed set.
