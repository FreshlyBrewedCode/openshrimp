# @openshrimp/os

The scene policy: what is on screen. A pure reducer (no DOM, no timers, no I/O; time comes in as
an argument) that the hub runs for each device and the lab's simulator runs in the browser, so
both behave the same. FSL-1.1-ALv2, like the rest of the project.

```ts
import { createState, reduce, sceneOf, nextDeadline, playScenario } from "@openshrimp/os";

let state = createState({ profile: "square-240" });
state = reduce(state, { type: "add", widget: "pasta", status: "calm" }, now);
state = reduce(state, { type: "add", widget: "fix-auth", status: "needs-you" }, now);
sceneOf(state); // focus on pasta, fix-auth peeking from the bottom
// at nextDeadline(state): reduce(state, { type: "tick" }, then) → a split of two halves
```

- `reduce(state, input, now)`: inputs are the scenario step kinds (`add`, `update`, `status`,
  `dismiss`, `put-away`, `bring-back`, `shelf`, `button`, `input`) plus `tick`. `put-away` (ADR 0017)
  dismisses a finished widget, hides one that is alive (the shelf: `hidden`, off screen, its
  place freed; back by itself when it rings, asks, finishes or fails) and spares a question
  (`putAwayAs`); `bring-back` puts it on screen, full screen; `shelved(state)` lists the shelf.
  `shelf` (#252) opens the shelf screen over what is on screen (`state.shelf`): the scene shows
  `os:shelf` (`SHELF_WIDGET`), the grid `shelfSpec(state, specOf, now)` composes (one item per
  hidden widget, its id `shelfItemId`); a `choose` on it brings that widget back, any other press
  or tap closes it, as do `ORDER_CALM_MS` and an empty shelf.
  `add` and `update` carry the widget's status and
  surface override after the change; that is all the OS takes from a widget, plus `news` on an
  `update` (the widget was replaced with a different one: a notice's five minutes restart).
  A Choice `input` records the answer (`answered`); a dismissal within `ANSWERED_MS` of it
  waits until then (`leaving`), so the device can show the answer. Returns the same object when
  nothing changed (an update without a status change never changes the scene). `arrange` (from
  the hub, for an owner that orders by attention, ADR 0011) puts the named widgets in that order
  among the places they hold; it does nothing while `orderHold(state, now)` says the user is on
  a widget (full screen among others, a pane they opened: until `ORDER_CALM_MS`, a minute, after
  their last press that changed something, which the state keeps as `touched`; while a peek
  rises over it; 1 s after a choice). Every hold says when it ends, so the hub ticks then.
- `sceneOf(state)`: the scene, plain JSON (`Scene`, a Zod schema defined in
  `@openshrimp/protocol` so the wire format stays Apache-2.0, re-exported here).
- `nextDeadline(state)`: when to tick next (a peek settling, a notice going quiet, an answered
  widget leaving), or null.
- `playScenario(scenario)`: a validated `packages/schema` scenario played through the reducer,
  `[{ at, step?, scene }]`.

A **scene** lists the panes in stack order, each with its widget id, size class (`full` …
`strip`, which drives collapse), exact length in design units and surface; one may be `open`
(accordion). A `peek` rises over a focused pane. `overflow` counts widgets with no room, `shelf`
those put away while alive. A
renderer animates from one scene to the next by matching panes by widget id.

The rules, the button mapping and why they are the way they are: [docs/architecture.md, Scene
policy](../../docs/architecture.md#scene-policy-the-os) and [docs/design/README.md, Presentation
modes](../../docs/design/README.md#presentation-modes-owned-by-the-os-never-by-a-widget).
