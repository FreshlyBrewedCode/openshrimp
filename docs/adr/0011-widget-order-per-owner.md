# 0011: Widget order per owner, and ordering the agents by attention

- Status: accepted for the agents (2026-12-09, after the user's playtest on the desk: "the
  ordering looks right"; the default since then). Started as an experiment (2026-12-08, #86).
  Every other owner stays `fixed`.

## Context

Since the first scene policy, widgets keep their place: the stack order is the order they
arrived in, and nothing reorders on a status change ([architecture.md](../architecture.md#scene-policy-the-os),
"Stability"; round 5: "a tile keeps its place when its state changes"). That keeps the screen
calm and lets the hands learn where things are.

With several coding agents on the desk the user found the opposite wish: the agent that needs
them should be first, not wherever it happened to start. In the design review of 2026-12-08 they
decided that **widget order should depend on the app** (a per-app setting) and asked to **try
ordering by attention** for the agents, knowingly breaking the rule, to feel it on the device.
With several asks today's behaviour stays: the oldest ask keeps the focus and the top; new asks
queue below it.

## Decision

- **Order is a setting per owner** (`agents`, later `app:<id>`; owners as in
  [ADR 0006](0006-assistant-and-agent-roles.md)), held by the hub: `fixed` (by arrival, the
  default and the rule everywhere else) or `attention`. Only the agents can be set for now:
  `openshrimp serve --agents-order attention|fixed` (env `OPENSHRIMP_AGENTS_ORDER`), default
  `attention` since the playtest (`fixed` was the default while it was an experiment). An app's
  setting would be the same entry under its owner, `fixed` unless it asks.
- **The attention order** (`packages/hub/src/order.ts`): asks first, the oldest ask first; then
  news that went wrong (a notice with a cross: a failed agent); then other news (done), the newest
  first; then working; then calm. Within working and calm nothing moves: only a widget whose
  tier changed moves, so agents reporting progress never swap places. Ties keep their order. A
  notice that went quiet keeps its tier (nothing moves without news). An owner's widgets move
  only among the places they already hold; every other widget keeps its own.
- **The OS still does the moving and decides when** (principle 2): the hub sends the order as
  an `arrange` input after every input, in the same scene as the change that caused it (one
  transition, not two). The OS holds it while the user is on a widget: a widget full screen
  among others (also while a peek rises over it), a pane the user opened in the stack, and the
  1 s after a choice on the device (the got-it beat). Focus, the open pane and a peek name
  widgets by id, so they follow their widget; the position dots and left / right use the stack
  order, so they follow too.
- **Every hold ends by itself: the calm period** (#87's review). "The user is on a widget" (full
  screen, a pane they opened) holds the order only until **60 s after their last press**
  (`ORDER_CALM_MS`); a rising peek until it settles; the got-it beat for its second. The OS
  keeps when the user last pressed a button or chose (`touched`; a press that changes nothing
  does not count) and `orderHold` says when the hold ends; the hub ticks then and the order
  lands, without a touch on the board. So an ask answered in the terminal while the user had
  another agent full screen leaves the top within a minute of their last press, not hours later.
  Why a minute after the last press and not "when the screen dims": dimming is the device's
  (its own idle timer, tunable, 2 min by default) and the pure reducer can't see it; the last
  press is an input it already gets. A minute is long enough to read a widget full screen and
  shorter than the default dimming, so the order has landed before the screen dims. A focus
  nobody pressed for (a hint) holds nothing.
- **Asks are ordered by when they began asking**: the widget's own `since` (the agents keep it
  across a restart, #85), with when the hub saw it as the tie-break; news by the same time,
  newest first.
- **The motion is unchanged**: a reorder arrives as a new scene and the renderer morphs to it.

## Consequences

- The agents are ordered by attention unless the hub is started with `--agents-order fixed`;
  every other owner keeps its widgets by arrival.
- **Still open: the rising widget passes under the others.** The morph was built for panes that
  keep their order: a pane that moves against the others slides **under** them, and for a third
  of the move the place it is heading for is black (frames in #86's PR). The morph needs to draw
  the pane moving up over the others (and probably let the others make room first); the core
  and the lab both.
- A user who reads a widget full screen for more than a minute without pressing may see the
  order land under them: the full-screen widget stays, the dots and left / right follow the new
  order. The dots and the buttons always agree with what is on screen.
- **The verdict (2026-12-09):** the user playtested it on the desk and kept it: "the ordering
  looks right". Done with it: `attention` as the agents' default and the architecture's
  "Stability" rule rewritten as "a widget keeps its place unless its owner orders by attention".
  Still to do: the morph above and an owner setting on the phone.
- **What would remove it:** the moves feel jumpy or the hands lose their place after all. Then
  `--agents-order`, `order.ts` and the OS's `arrange` go, and this ADR is marked superseded with
  the reason.

## Amendment (2026-12-13): the agents' grid (#215)

With `serve --agents-view grid` the agents are one widget, an `Entities` grid, plus an ask
widget per open question (docs/agents/hub.md, "The agents grid"). The grid's items are ordered by
the hub too (the element's order is the sender's, ADR 0002 amendment 3), and four things the
design round does not settle were decided here:

- **12 shown for now, because of the device's memory; 32 once the firmware patches in place.**
  The element takes 32 items, but the firmware keeps the grid's JSON beside the parsed items
  and copies the widget on every patch and define: at a patch's peak 51 KB more heap for 12
  items, 75 KB for 18, 99 KB for 24 and 132 KB for 32, against 105 to 128 KB free on the
  ESP32-C6, where a failed allocation restarts the device. So the hub shows the 12 that need the
  user most (`GRID_SHOWN_MAX` in agents.ts); the others wait, kept and timed, with their asks
  shown, and move in as places free up.

- **The order inside the grid** follows round 5 ("among equals the older first"), not this
  ADR's widget order: news is older first too, not newest first. The tiers are the same
  (`attentionTier`), so the grid and the stack agree on what needs the user; within a tier the
  roster reads like a queue, and working agents still never swap. The asks beside the grid are
  widgets and keep this ADR's order (the oldest ask first). `--agents-order fixed` orders the
  items by arrival.
- **Waking:** a widget's new spec is news (its notice restarts, a quiet one wakes); for the grid
  that would make every working agent's new headline wake the screen. So only a newly finished
  agent is news for the grid (`Hub.show`'s `news`), and the grid wakes the screen at most as
  often as the agents' own widgets did.
- **Full screen:** a finished agent does not wait for the user to leave a full-screen grid (only
  its item goes); the grid's last agent does, as a widget did. Otherwise a grid alone on the
  screen, full screen by its first news, would keep every finished agent until another widget
  came.
