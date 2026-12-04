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
