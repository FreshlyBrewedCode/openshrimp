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
