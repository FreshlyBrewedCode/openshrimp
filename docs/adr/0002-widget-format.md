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

## Amendment 3 (2026-12-13): `Entities`, the multi-entity grid (#215)

Round 5's grid (G2 · Hero and roster, [round-5-grid-overlay.md](../design/rounds/round-5-grid-overlay.md))
needs one widget that holds several entities. It is a new element, **`Entities`**, not a new
root: the rest of the format (flat, keep-order, the root's status, compile, patch) holds as it
is. Adding an element is additive, so the catalog stays **version 2**: a widget valid before is
valid now, and a device that does not draw `Entities` says so in its `hello` (the element has no
fallback; the hub sends such a device one widget per agent instead).

- **`items`: 1 to 32 of `{ id, name, headline, status, mark?, since?, kind? }`**, each a widget
  folded to its fields, in the same words: `name` as a Label, `headline` as a Headline (≤ 40, no
  state word), `status`, `mark`, `since` and `kind` as on the root (`kind` defaults to the
  root's, `mark` is checked against `status` by the same table). Round 5's table spelt the
  quiet status `quiet`; it is the root's **`calm`**, so an item is the root's vocabulary word
  for word: the OS opens an item full screen as the ordinary widget without a round trip, and
  the hub ranks items by the rule it ranks widgets by (`attentionTier`). The five states of the
  order: asks `needs-you`, failed `notice` + `cross`, done `notice` + `check`, at work
  `working`, quiet `calm`.
- **`id`** (1 to 36 letters, digits, `-`, `_`; unique in the element): stable for the life of the
  entity. The OS keys an icon's morph by it and finds by it which item changed last (the pointer
  starts there), so the hub need not name the item.
- **The cap is 32.** The roster shows 18 places (17 icons and "+N"); the rest are reached by
  stepping right through the hero. 32 keeps that walk worth taking; past it, one grid per
  project is the better form. A full grid with every text at its limit in CJK measured 10,538
  bytes for the define (#218's review), well inside the link's 64 KB message, so the count is
  the bound, not the bytes.
- **The order is the sender's.** The hub sorts by attention (asks, failed, done, at work,
  quiet; among equals the older first); the OS draws the items in the order they come.
- **`Entities` stands alone:** it is the widget's only element (the hero, the byline and the
  roster come from its items); the root never asks (an item that asks has its own ask widget
  beside the grid) and sets no `mark`, `since` or `surface` (the pane is always black).
- Left out of the `show` tool's brief (`BRIEF_SKIPS`): the grid is the agents integration's
  widget, not one an assistant writes, and the guide still describes it.

## Amendment 4 (2026-12-16): an agent is an entity; subagents are a count (#305, #306)

Epic #305 decided that integrations bring data and the assistant brings the view. For the
agents that means a fixed shape for what an integration says about one:

- **An agent is an entity** with fixed metadata, `id`, `source` (the integration: `claude-code`),
  `project` and `parent` (the agent that started it), and live fields (`state`, `headline`,
  `detail`, `question`, `since`). No free tags yet. The agents API takes `source` and `parent`
  as optional fields of a report, so an integration from before keeps working and a hub from
  before ignores them.
- **Top-level agents only, by default.** An agent with a `parent` (for now Claude Code's own
  subagents) never has a widget or an item of its own, never wakes the screen and never asks; its
  parent's byline counts those at work. **No new element and no new prop for the count:** it is
  part of the `Label` (the byline's name), after the project, **"openshrimp +2"**, the
  project cut to 12 characters first so the count shows whole in a half pane's byline. So an item
  of `Entities` stays the root's vocabulary, the firmware draws it as it is, and every surface
  (device, lab, phone) shows the count without a change. Considered: a number in the `Headline`
  (the hero is what the agent is doing, not how many help it), the `Detail` (full screen only),
  "openshrimp · 2 agents" (clearer alone, but the byline of a half pane cut it to "openshrimp ·
  2 a…" in the lab: the count is what must survive). "+2" sits right of the shrimp, the kind
  icon, and reads as two more of them.
- **Compatibility in both directions.** A subagent's report may leave out its project (the
  parent's is taken); a hub from before refuses a report without one, so a newer integration's
  subagents never appear there as agents of their own. A subagent's stored document is format 2,
  which the release before skips rather than shows.

## Amendment 5 (2026-12-16): views are filters; one grid per project (#307)

The other half of #305: the assistant brings the view. A view of agents is a **filter**, stored
and spoken of as `{ kind: "agent", where: { project?, parent?, source? } }`; the hub keeps every
view's widget current from the agents it knows, and no integration knows views exist.

- **With the setting `grid`, one grid per project.** Each project's top-level agents share one
  `Entities` widget, `{ where: { project } }`; the single grid of Amendment 3 and the reserved
  value `grid-per-project` are gone (the setting refuses the old value with a hint). Its id is
  `agents-p-` and 16 hex digits of the project's SHA-256, so any name (odd characters, CJK, long,
  two that share a start) gives a valid, stable id that names nothing. Order, waking, the
  pointer hold, patches and the put-away state are per grid, as they were for the one grid; an
  ask stays its own widget beside its project's grid. The setting `each` is unchanged.
- **A grid of one stays a grid.** In a full or half pane the grid of one agent reads as that
  agent's widget (the hero is the item), so swapping forms as a second agent comes and goes
  would only move things around. In a third or smaller it is drawn as that agent's own widget
  too (#316), not "1 agent".
- **A grid says which it is (#316).** Two new optional props of `Entities`, additive (the
  catalog stays version 2): **`name`** (≤ 24), the grid's name in the one-line form below a
  half, and **`count`** `{ n, question?, cross?, check? }`, what the grid stands for there (all
  the agents the hub knows of it: its shared cap may send fewer items). The line reads "webapp 4"
  with a badge and a number per state, the name cut first, the count and the badges never; a
  grid that stands for one agent is drawn there as that agent. `title` stays the shelf's
  caption. Considered: reusing `title` (no new prop); #320's review rendered the fixtures with
  v0.4.0-pre.13's core, which draws any title as a caption over the hero and, in a half pane,
  pushed the icons and the pointer out of the pane. A device ignores props it does not know, so
  new props leave an older board's drawing as it was, and the board updates minutes after the
  hub (or is rolled back).
- **Views an assistant asks for: `show_agents`.** A filter the setting does not already show
  (a session's subagents, a source, a project in the setting `each`) becomes its own grid, id
  `agents-v-` and a digest of the filter, stored beside the agents so it survives a restart.
  It stays current, leaves like any widget (dismissed, it ends), and once put away it never comes
  back by itself: an agent that finishes or fails in it does not wake it. It ends when its last
  agent goes (a view of a session's subagents: when the session goes; between two subagents it
  shows the session), and 24 hours after it was asked for. **At most 3**: a fourth replaces the
  oldest on the shelf, else the oldest not on the screen, never one on the screen (then it is
  refused), and the answer says so. They are a lens, not a second home for agents, so they must
  never crowd out the projects (#307's review: twelve of them once took every place). A filter
  that matches nothing is refused with the projects the hub knows, so a misspelling gets a
  useful answer; a project's case is forgiven. An empty filter in the setting `grid` is refused
  (the project grids show every agent). In the setting `grid`, a filter of a project alone is
  that project's grid, brought back if it was put away.
- **Ranking needs nothing new.** A grid's root status is its most urgent item's, so the OS's
  attention order ranks grids as it ranks widgets, and a grid with only agents at work is the
  first to wait when the screen is full: several projects do not push a question or a fresh
  notice off.
- **One cap over all grids: 12 items shown in all.** The asked views on the screen get their most
  urgent agent first, then each project's grid its first, then the rest go by attention; a view
  on the shelf takes no places (it keeps one agent, so it can be brought back, 3 at most); an
  agent past the cap is still known
  and comes on when one leaves. The hub sends every live widget to the device, the shelf
  included, so grids add up in the ESP32-C6's heap: by ADR 0015's and #285's figures, four
  uncapped grids of 12 could leave 35 to 60 KB free at a burst's low, under the 90 KB the
  firmware wants; with the shared cap the cost stays that of one full grid. This is calculated,
  not measured; [hub.md](../agents/hub.md#memory-several-grids) lists what a board run checks.
- **Compatibility.** An asked view's document is named `agents-v-…`, which a hub from before
  does not read; a hub from before, started on data from this one, shows its one grid again.
  A device sees only ordinary `Entities` widgets: no firmware change.

## Amendment 6 (2026-12-18): a waiting agent asks in its project's grid (#317, #371)

[Round 12](../design/rounds/round-12-questions.md) changes amendments 3 and 5 for an explicit
waiting question. The first step defines the hub's private lifecycle. Reporting and drawing
follow separately in #318.

- **One widget.** The project's `Entities` root may ask (`needs-you`). ShrimpOS draws the
  question on an orange head and keeps the roster black with its usual colours. A lone agent
  has just the head. Start on the oldest waiting question. Middle opens the short text, one
  question at a time in the order sent. The only action here is **Later**. Keep the shared
  **12 agents across grids** (amendment 5, #285). The hub keeps the batch, sending display
  detail only on opening. A display limit never ends a wait.
- **The harness says when.** Only a top-level agent actually waiting in its question tool
  (such as `AskUserQuestion`) opens an ask. Prose, a finished turn, a generic notification and
  a permission prompt cannot open one. Permissions keep their ordinary status and every
  decision stays in the terminal. The terminal must remain usable throughout.
- **One invocation.** Bind the authenticated reporting authority, session and agent to a fresh
  generation. Number transitions at the source before dispatch. The opening number identifies
  the whole immutable batch. Retries reuse it, a replacement gets a new one even for identical
  words. Resolution names the opening, progress closes through its sequence number, and session
  end closes the generation. Keep the high-water mark after close so a delayed open cannot
  bring anything back. A newer invocation invalidates its predecessor even if its own batch is
  unusable. Accept one to four questions, up to four options each, whole or none.
- **No expiry.** The ordinary six-hour silence rule cannot resolve a question. Losing a reply
  route leaves it readable, even when the disconnect arrives before the opening report.
  That disconnect supersedes older asks. If the integration loses track of the wait, show uncertainty and
  withhold attention until it confirms the same invocation. Later quiets that invocation for
  **30 minutes**. When due, seek fresh confirmation before restoring attention. Progress wins
  over every timer and pending check. A restart loses the batch and Later. Only a fresh
  registration and current harness snapshot can establish a wait again.
- **Private display.** Forwarding full questions to the owner's hub needs its own explicit
  opt-in, off by default. Headline consent alone is insufficient and headline-off still wins.
  Keep text and options in memory only for this wait, available for private display on a
  trusted paired device over the encrypted link. Never copy them into agent documents, logs,
  ordinary widget data, MCP screen listings, model inputs or notifications. No answering or
  permission relay in this lifecycle.
- **Older peers.** Require explicit support before sending the new form. Older firmware keeps
  the separate status widget beside the grid (individual widgets without `Entities`), with no
  private batch or new actions. A newer device still draws the ordinary widgets from an older
  hub. A reporter uses the existing status path with an older hub and withholds the full batch.
