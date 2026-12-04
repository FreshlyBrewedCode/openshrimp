# Design lab

`packages/lab`: the React design lab, the _design reference_ ([ADR 0001](../adr/0001-renderer.md)).
It draws widgets with the same rules the Rust core will follow and shows the design boards as
live pages.

## Run it

```sh
nix develop -c bun install      # first time
nix develop -c bun run lab      # Vite on http://127.0.0.1:7971 (7970 is the hub's)
```

Pages (hash routes): `#/simulator` (the landing page, below), `#/r3-elements`, `#/r4-elements`, `#/r3-ladder`, `#/r4-outcome`,
`#/r4-handoff` (the boards), `#/sizes` (every element at the five sizes) and `#/scenarios` (the
scenario viewer; `#/scenarios?id=<scenario>` opens one). Query flags: `?bare` hides the
navigation, `?freeze` stops the clock (time values show the scenario's start). Everything is
offline: Space Grotesk is bundled (`packages/lab/fonts/`, OFL).

## The OS simulator

`#/simulator` (`#/simulator?id=<scenario>` opens one): the device at the panel's 480 × 480
pixels and at its real size (the screen is 39 mm wide, drawn in CSS millimetres: right only if
the monitor's DPI is what the browser assumes), scenes from `packages/os`, animated.

- **Buttons:** on the device's right edge (click; hold for a long press), or the keyboard:
  ↑ top, Enter (or →) middle, ↓ bottom; hold 500 ms for a long press. Space plays and pauses,
  `r` restarts. Touching a Choice button or a Toggle in a pane sends the `input`.
- **Playback:** pick a scenario (or **Sandbox**: nothing scripted), play / pause / restart,
  speed 0.25×–2×, the scrubber and the step list (with the steps' notes) seek. Seeking replays
  the scenario from the start; things done by hand are dropped. Time values in widgets tick
  with the scenario clock. Transitions run on their own clock, so they finish while paused;
  slow the speed down to watch one.
- **Poke:** add an agent in a status, change any widget's status, dismiss one. A hand-made
  agent that asks goes back to work when you answer it (the hub's job later).
- **Reduce motion:** follows `prefers-reduced-motion` (cuts instead of moving); the checkbox
  overrides it.

How it is built (`src/sim/`):

- `frame.ts`: motion as data. `frameOf(scene)` places the panes (rectangles in design units);
  `interpolate(a, b, t)` is the frame between two frames; `transitionMs`, `ease` (from
  `tokens.json` `motion`), `cornersOf`, `separatorsOf`, `layoutSize`. Pure, tested
  (`frame.test.ts`); the Rust core will follow it.
- `SceneView.tsx`: **the seam.** `<SceneView scene widgets now time onInput />` draws a `Scene`
  with the widget specs by id and animates whenever the scene changes (from wherever the panes
  are, also mid-transition). `useMotion` and `<FrameView>` are its parts (the page keeps the
  motion in its own state and draws one frame twice). It knows nothing about where scenes come
  from.
- `motion.ts`: what a view remembers to animate (the transition in progress, each widget's
  content with the spec before while it cross-fades): `startMotion`, `follow`, `frameAt`,
  `layersAt`. Pure, tested (`motion.test.ts`).
- `playback.ts`: the local scene source: a scenario played through the reducer as the clock
  runs (`advance`, `seek`), plus inputs and hand-made widgets (`send`, `put`, `remove`,
  `setStatus`). Tests: `playback.test.ts`. The hub will be another source: it sends `scene`
  and the widget specs; button presses and touches go to it as `event`s instead of `send`.
- `Device.tsx`: the case and the three buttons; `sandbox.ts`: hand-made agent widgets.

## Screenshots

With the lab running:

```sh
nix develop -c bun run lab:shots /tmp/lab-shots
```

`scripts/shots.sh` renders each board page with nix Chromium at 2× and the board's own size
(as `docs/design/rounds/render.sh` does), and puts it next to the board PNG
(`<Board>-vs-lab.jpg`, board left, lab right). Look at every pair yourself. For interactive
checks use the `playwright-cli` skill; on NixOS point it at nix Chromium with a config file
(`browser.launchOptions.executablePath`) and run it with `env -u LD_LIBRARY_PATH`. The current
comparisons are in [docs/design/lab/](../design/lab/).

Motion strips, with the lab running:

```sh
nix develop -c bun run lab:motion /tmp/lab-motion
```

`scripts/motion.sh` renders each motion (peek rising and settling, split to thirds, the
accordion opening, focus growing, dismissal) frame by frame in capture mode and puts the strip
under the matching motion-board frames (`<motion>-vs-boards.jpg`). Capture mode is
`?capture&bare#/simulator?id=<scenario>&seek=<ms>&play=<ms>`: the simulator seeks to `seek` at
rest, plays `play` ms in 10 ms steps and stops, so every frame is exact. With `?capture`,
`window.__sim` (`advance`, `seek`, `press`, `play`, `pause`, `scene`) steps it from playwright.

## Where things live

- `src/render/`: the renderer, separate from the pages.
  - `layout.ts`: widget + pane size → display list. Picks the step (`stepFor`), applies the drop
    table, the element cap and the space budget, sizes the value, places elements by type.
    Pure; text widths come from an injected `measure`. Tests: `layout.test.ts`.
  - `draw.ts`: the display list types (text runs, rects, glyphs, QR, edge gauge).
  - `WidgetPane.tsx`: `<WidgetPane widget size={{w, h}} now />` paints the display list. Also
    takes `corners` (the radii the pane sits in), `surface` (the OS's alternation), `step`
    (catalog pages only) and `onInput` (touch targets: the layout's `hits`, Choice buttons and
    Toggles, the rectangles the device will hit-test too).
  - `DeviceFrame.tsx`: the 240 square with its 46-unit corners, scaled.
  - `tokens.ts`: typed access to `packages/schema/tokens.json`; `Glyph.tsx` draws
    `packages/schema/glyphs.json`.
- `src/pages/`: the board pages, the scenario viewer and the simulator. Board pages only
  compose panes; the scene policy (focus, stacks, peeks) is `packages/os`, drawn by `src/sim/`.

Every number and colour comes from `tokens.json` and every shape from `glyphs.json`. A visual
constant that lives only in the lab is a bug: the Rust core reads the same files.

## Add an element

1. Catalog and props in `packages/schema/src/catalog.ts`; drop row (form per step) and metrics in
   `tokens.json`; any new shape in `glyphs.json`. Run `bun run generate` in `packages/schema`.
2. In `layout.ts`: give it a place in `COLUMN_ORDER` and a block in `columnBlocks` (full, half),
   and a slot in `layoutRow` if it shows at a third or below.
3. Add it to the cards in `src/pages/Elements.tsx` and a row in `src/pages/Sizes.tsx`, and a
   collapse test in `layout.test.ts`.
4. Render the pages, compare, and put the screenshots in the PR.
