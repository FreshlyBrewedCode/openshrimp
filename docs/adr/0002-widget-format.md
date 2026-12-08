# 0002: Widgets are json-render specs with a strict device catalog; the OS owns layout

- Status: accepted (2026-12-04)

## Context

An LLM must describe widgets for a tiny screen; the hub stores them, the design lab and later a
phone app render them, and the device needs a compact form it can draw without evaluating
anything. The design system today is strict (flat, 18 elements), but it will evolve, and other
screen shapes may come (a wide desk bar, a round face, e-ink).

Options considered:

- **Our own flat schema:** smallest and fully ours, but as needs grow (grouping, phone screens,
  bindings, prompt generation, renderers) we would slowly rebuild json-render.
- **json-render unconstrained:** nested layouts are freedom the LLM would use to lay things out
  for one screen shape, which breaks on the next shape and fights the collapse model.

## Decision

- **Envelope:** json-render's spec format and catalog mechanism
  ([vercel-labs/json-render](https://github.com/vercel-labs/json-render), Apache-2.0, pinned to
  an exact version, `schemaVersion` stored with each widget).
- **Device catalog:** the 18 elements, each with Zod props, a drop size and a fallback.
- **Strict rules on top:** a `Widget` root with a flat, ordered list of elements; `status`,
  `surface` and keep-order as root props; per-element limits. Loosening rules later is a schema
  change, not a format migration.
- **Layout belongs to the OS**, via form-factor profiles (first: `square-240`). Widgets carry
  content only, so they survive new screen shapes.
- **Live data uses json-render's mechanisms:** `$state` bindings resolved by the hub into
  patches; time bindings as custom directives (`$countdown`, `$elapsed`, progress) that the
  device implements natively.
- **The hub compiles** a validated spec into a compact, resolved form for the device. The device
  never sees expressions beyond the typed time bindings.
- Phone screens (PWA, later Expo via `@json-render/react-native`) use a richer phone catalog in
  the same envelope.

## Consequences

- We get catalog-generated prompts, validation, and React / React Native renderers for free, and
  one format across all surfaces.
- Dependency on a pre-1.0 library: pin it; it's Apache-2.0, so we can fork the core if needed.
- The hub carries a compile step and the validation rules; the device protocol stays small.

## Amendment 1 (2026-12-04): what building `packages/schema` settled

- **Keep-order is the order of the root's children**, not a separate list. One list can't drift
  from the elements, and it carries no visual order: the OS places elements by type
  (principle 2). The root props are only `status` and `surface`.
- **`schemaVersion` is a top-level field** of the spec, next to json-render's `root`, `elements`
  and `state` (json-render has no version field of its own).
- **Elements whose parts form one thing are one element with data props**, still flat: List
  holds its rows, Choice and PhoneOption their two options, Trend its values, Detail up to three
  parts joined with " · ". PhoneOption is a Choice variant with one `phone: true` option and
  falls back to Choice. Label and Value take an optional `short` text for small panes.
- **Bindings:** any top-level prop may be `{ "$state": "/path" }`; the time bindings are
  json-render custom directives `$countdown`, `$elapsed` and `$progress` (Value text and Detail
  parts take the first two, Bar and EdgeGauge values the last), with absolute ISO 8601
  timestamps. No other json-render expression (`$cond`, `$template`, `$computed`, `$bindState`,
  `visible`, `repeat`, `on`, `watch`) is allowed on the device.
- **Validation is `validateWidget()`, not `catalog.validate()`.** json-render's catalog
  validation can't check per-type props (see below), and its messages aren't written for a model
  to act on. `validateWidget()` uses json-render's `validateSpec` for the structural checks
  (root, dangling children) and adds the device rules, each error with a JSON Pointer and a
  sentence that says what to change.
- **The prompt is our own `promptTemplate`.** json-render's default template teaches web UI
  (JSONL patch streams, `repeat`, `visible`, `pushState`, form validation), which the device
  catalog forbids. `catalog.prompt()` still is the entry point; it formats props from their
  JSON Schema so the limits (lengths, counts, ranges) are in the prompt.

### Friction with json-render 0.23.2 (for a later look)

- A spec schema built with `s.propsOf("catalog.components")` validates props only when the
  catalog has exactly one component; with more it falls back to `record<string, unknown>`, so
  `catalog.validate()` and `catalog.jsonSchema()` say nothing about props. We generate JSON
  Schema from our own discriminated union instead.
- `formatZodType` (used by prompt templates) drops all limits and prints tuples as `unknown`.
- Directive resolvers get no clock in the resolution context; `timeDirectives(now)` binds one.
- Nothing in the envelope forbids nesting or web-only fields; the strict flat model lives
  entirely in our validation, as this ADR expected.

## Amendment 2 (2026-12-08): catalog version 2, the byline and the headline

Design round 5 ([#27](https://github.com/FreshlyBrewedCode/openshrimp/issues/27),
`docs/design/rounds/round-5.md`, "Refined direction") changed what a widget says and in which
order. On 240 units the big state word ("Working", "Done") repeated what the surface colour
already said, the name took a lot of room, the shrimp came and went with the length of the
name, and with apps and the assistant on one screen nothing said what kind of thing a pane was.
The answer is a **byline the OS draws** (a kind icon with a state badge, the name, the time)
over a **headline in plain words** or a value. That is a catalog change, so the catalog goes to
**`schemaVersion` 2**.

- **Root props:** `status` and `surface` as before, plus `kind` (which icon: `agent`, `timer`,
  `reminder`, `mail`, `battery`, `device`, `app`; default `app`; more kinds come as icons are
  drawn), `mark` (`check`, `cross`, `warning`, `info`; optional) and `since` (the byline's time:
  an `$elapsed` binding or a short text such as `now`). The root is still the only place for
  things that are about the whole widget; the OS draws them, the widget only names them.
- **`mark` is validated against `status`** (round 5's table): a working widget never wears a
  mark (grey means "not finished"); a check is news (`notice`), never `needs-you`; a cross and a
  warning are news or need you; an info is calm or news. A notice the OS lets go quiet keeps its
  mark on the calm surface, but a widget cannot ask for calm with a check, a cross or a warning.
  `question` is not settable: the OS draws it on a `needs-you` widget whose Choice (or
  PhoneOption) asks a question (its headline ends in `?`). A failure on black, as the boards
  draw it, is a notice with `surface: "black"` and the cross.
- **Elements:** `Headline` is new (a phrase of up to 40 characters, the hero of a widget without
  a `Value`; it never drops, it steps down its sizes and is cut last). A widget has a `Headline`
  or a `Value`, not both. `Label` becomes the byline's name, cut, never swapped: `short` goes.
  `Value` is for numbers, times and one-word measurements (up to 12 characters; no questions,
  no state words): `short` goes. `Detail` shows at full screen only. `Choice` and `PhoneOption`
  show down to a third. `Shrimp` goes (the agent is `kind: "agent"`; the state shrimps wait for
  the multi-entity grid) and `Result` goes (it is `mark`). 18 elements become 17.
- **Version 1 is refused with a message that says what to change** (`schemaVersion` 1, a
  `Shrimp`, a `Result`, a `short`, a state word as the `Value`), because the model-facing prompt
  is generated from the catalog and a model that learnt version 1 will keep writing it for a
  while. Scenarios are version 2.
- **On the wire:** a defined widget carries `kind`, `mark` and `since` next to `status` and
  `surface` (optional fields, so `PROTOCOL_VERSION` stays 1). The device announces the catalog
  version it draws, and the hub refuses any other one, so a device on version 1 is told to update
  instead of drawing version-2 widgets wrongly.
- **Layout stays the OS's:** the order inside a pane (surface, kind icon with badge, headline or
  value, name, time, detail), the drop order and the ask forms are rules in `tokens.json` and the
  layout (`docs/design/README.md`), never props.

Consequences: every widget writer (the hub's agent widget, the apps' templates, the MCP guide,
the scenarios) moves to version 2 in one step; the Rust core and the firmware read the same
tokens and glyphs and follow; a device and a hub must agree on the catalog version.
