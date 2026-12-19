# @openshrimp/schema

The widget and [page](pages.md) formats, shared by OpenShrimp. Apache-2.0
([LICENSE](LICENSE)), so integrations and other firmware can use them freely.

## Files other languages read

Plain JSON, no comments, no TypeScript-only constructs:

- [`tokens.json`](tokens.json): colours, surfaces, status → surface, motion (easing and
  durations between scenes), and per form-factor profile
  (`square-240`) the canvas, pane sizes, stack limits, type scale (sizes, weight, tracking, line
  height), narrow-pane sizes, drop table and element metrics (sizes, gaps, paddings).
- [`glyphs.json`](glyphs.json): the shapes lifted from the boards (the kind icons `kind*`, the
  five badges `badge*`, the shrimp and its eyes, the answered check, handoff glyph, phone mark)
  as arcs, circles, rects and SVG paths (moves, lines and curves: no arcs, the Rust baker draws
  none), each painted with a colour role the renderer maps to the surface.
- [`scenarios/*.json`](scenarios/): widgets plus a timeline both renderers play.
- [`generated/`](generated/): JSON Schemas for widgets, pages, app manifests (`app.schema.json`), scenarios, tokens and glyphs, and the LLM prompt
  (`prompt.md`). Generated from the Zod schemas by `bun run generate`; a test fails when they are
  stale, so they are always committed and current.

## TypeScript API

Everything is exported from `@openshrimp/schema`:

- `validateWidget`, `formatIssues`: check an LLM-written widget; errors say what to change.
- `PageSchema`, `parsePageMarkdown`, `pageDestination` check a static page and prepare its text
  and links for a reader. See [Writing a page](pages.md) for examples and limits.
- `catalog`: the json-render catalog; `catalog.prompt()` is the system prompt.
- `widgetBrief()` / `widgetGuide()`: what the hub's MCP tools teach, generated from the catalog: the
  brief in `show`'s description (elements, props, text limits, the main rules) and the whole
  prompt plus examples that `guide {"topic": "widget"}` returns.
- `ELEMENTS`, `ELEMENT_TYPES`, `DROPS_BELOW`: the 18 elements with props, description, fallback,
  events and limits; `KINDS`, `MARKS`, `MARK_STATUSES`: the root's icons and badges, and which
  mark goes with which status.
- `evaluateTime`, `timeDirectives`: `$countdown`, `$elapsed`, `$progress` (reference version).
- `resolveWidget`: a widget with bindings and time values resolved at a moment (for the lab).
- `validateScenario`, `applyStep`, `scenarios`: the scenario files, checked and playable.
- `checkManifest`, `AppManifestSchema`, `checkParams`, `paramsJsonSchema`, `usedTools`: app
  manifests ([docs/agents/apps.md](../../docs/agents/apps.md)): the format and every check that
  needs no sandbox (shapes, templates, wiring, action params, grants derived from the code).
- `tokens`, `profile`, `bakedFontSizes`: `tokens.json`, typed.
- `glyphs`, `GlyphsSchema`: `glyphs.json`, typed.
- `WidgetSpecSchema`, `ScenarioSchema`, `TokensSchema`, `jsonSchemas`: the Zod schemas and the
  JSON Schemas generated from them.

## A widget

```json
{
  "schemaVersion": 2,
  "root": "widget",
  "elements": {
    "widget": {
      "type": "Widget",
      "props": {
        "status": "working",
        "kind": "agent",
        "since": { "$elapsed": "2026-12-04T09:12:30Z" }
      },
      "children": ["headline", "name", "detail"]
    },
    "headline": { "type": "Headline", "props": { "text": "Fixing the login redirect" } },
    "name": { "type": "Label", "props": { "text": "fix-auth" } },
    "detail": { "type": "Detail", "props": { "text": ["Edit", "auth/redirect.ts"] } }
  }
}
```

json-render's flat spec: a `Widget` root whose `children` list every element, **most important
first**. That order is the keep-order: as the pane shrinks the OS keeps the first elements and
drops the rest. It says nothing about where things go; the OS places elements by type: the
byline (the kind icon with the mark as its badge, the Label, `since`) first, the Headline or
Value under it.

## Scripts

- `bun run generate`: rewrite `generated/`.
- `bun run prompt`: print the prompt an LLM gets (`catalog.prompt()`).
