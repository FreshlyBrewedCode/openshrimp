# Design lab

`packages/lab`: the React design lab, the _design reference_ ([ADR 0001](../adr/0001-renderer.md)).
It draws widgets with the same rules the Rust core will follow and shows the design boards as
live pages.

## Run it

```sh
nix develop -c bun install      # first time
nix develop -c bun run lab      # Vite on http://127.0.0.1:7971 (7970 is the hub's)
```

Pages (hash routes): `#/r3-elements`, `#/r4-elements`, `#/r3-ladder`, `#/r4-outcome`,
`#/r4-handoff` (the boards), `#/sizes` (every element at the five sizes) and `#/scenarios` (the
scenario viewer; `#/scenarios?id=<scenario>` opens one). Query flags: `?bare` hides the
navigation, `?freeze` stops the clock (time values show the scenario's start). Everything is
offline: Space Grotesk is bundled (`packages/lab/fonts/`, OFL).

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

## Where things live

- `src/render/`: the renderer, separate from the pages.
  - `layout.ts`: widget + pane size → display list. Picks the step (`stepFor`), applies the drop
    table, the element cap and the space budget, sizes the value, places elements by type.
    Pure; text widths come from an injected `measure`. Tests: `layout.test.ts`.
  - `draw.ts`: the display list types (text runs, rects, glyphs, QR, edge gauge).
  - `WidgetPane.tsx`: `<WidgetPane widget size={{w, h}} now />` paints the display list. Also
    takes `corners` (the radii the pane sits in), `surface` (the OS's alternation) and `step`
    (catalog pages only).
  - `DeviceFrame.tsx`: the 240 square with its 46-unit corners, scaled.
  - `tokens.ts`: typed access to `packages/schema/tokens.json`; `Glyph.tsx` draws
    `packages/schema/glyphs.json`.
- `src/pages/`: the board pages and the scenario viewer. Pages only compose panes; the scene
  policy (focus, stacks, peeks) is the OS simulator's job.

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
