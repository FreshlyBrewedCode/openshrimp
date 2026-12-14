# 0017: The shelf: put away, hide or dismiss, and bring back

- Status: accepted (2026-12-14, epic #249, task #250). Builds design round 9's decisions of
  2026-12-12 ([round-9-widgets.md](../design/rounds/round-9-widgets.md), "What the user decided").
  Tasks 2 and 3 of the epic add the device's side and the shelf screen, and close the points left
  open below.

## Context

After two days of real use, widgets piled up on the desk, and the screen had to be cleared by
asking the assistant several times a day. Design round 9 asked what "send this away" should mean
for a widget whose job still runs: a timer, an agent at work, an app's standing count. The user
decided that **a dismissal never ends a job** (point 2, option C). A widget that is still alive
goes to **the shelf**, below the screen, where it can be found and brought back. A finished widget
never goes there: it is dismissed for good.

For the assistant the user did not want three verbs. "Clear the screen", "hide this" and "get rid
of this widget" should all be the same call. The hub picks dismiss or hide by each widget's state.
The assistant still knows the difference, so it can filter ("put away everything that is done").

Several things had to be settled before building: where the shelf's state lives, whether it is
per device or per owner (next to [ADR 0011](0011-widget-order-per-owner.md)), whether it survives
a restart, what "finished" means before widgets have a leave time, and what goes over the wire.

## Decision

- **The words.** _Put away_ is the act, on the device and in the tools. It **dismisses** what is
  finished (gone for good) and **hides** what is alive (to the shelf; its job runs on, its owner
  hears nothing). An open question is **spared**: never hidden, never dismissed (its holds are its
  answers). Stopping a job stays the owning app's own act, never part of putting away.
- **Finished or alive, for now.** A widget is finished when its status is `notice`, quiet or not
  (an outcome, a notice, a settled answer). `calm` and `working` are alive. `needs-you` is a
  question. A widget the hub knows to be over from the start is finished whatever its status (an
  app's preview, shown by `app_test`). Round 9's rule 6 names the real field, a widget's time to
  leave. Once that exists (the life epic: the Timer app, ageing), it replaces this rule in one
  place: `putAwayAs` in `packages/os`.
- **The state lives in the hub's scene policy** (`packages/os`, principle 2: the OS owns where
  things are). A widget's entry gets `hidden` (the rank it had when it went), a place beside
  `parked` (live, but waiting for room). A hidden widget is never on screen, frees its place for a
  waiting one, and is skipped by focus, the open pane, the peek, the dots and stepping. The device
  decides nothing about it. It sends `dismiss` as it always has and draws the scenes it gets.
- **Per device, not per owner.** Hiding is about one screen's room (round 9, "What was left
  out"). The hub has one scene for every connected device today, so for now hiding on one shrimp
  hides on all of them; when scenes become per device, `hidden` is per device with them. ADR
  0011's order per owner is untouched: an owner that orders by attention still orders its widgets
  among the places they hold, hidden or not.
- **Not kept across a hub restart.** The OS state is in memory. After a restart everything alive
  is on screen again, so nothing gets lost from view (principle 5). If daily use finds this
  annoying (a deploy brings back five hidden agents), the hidden set can be saved with the agents'
  state later.
- **Coming back by itself.** A hidden widget comes back when it wants you more than when you hid
  it: its rank rises above the rank it had (a working agent finishes or fails, anything starts to
  ask), or it gets news while it wants attention. It arrives as any widget does: a peek over a
  focus, the open pane in a stack.
- **Bringing back on purpose.** It comes back full screen (focus), and middle then gives the stack
  with the widget in it (round 9, point 4). With six on screen, the lowest-ranked widget goes to
  wait, as it does for a newcomer that needs attention.
- **The device's `dismiss`** becomes a put-away in the hub. On a notice that is a dismissal, as it
  was. On a living widget it hides (devices send that from task 2 on). On a question nothing
  happens. The owner hears `dismiss` only for a dismissal.
- **On the wire:** one additive field in the `scene`, `shelf`: how many widgets are hidden (absent
  at 0). Firmware that does not know it ignores it.
- **The hint.** Round 9 first recommended no mark; the user asked for a small hint. It is a short
  handle on the screen's left edge, half-way down, on the side the shelf will be pulled from (task
  3's edge swipe). It is drawn in the dim ink of the pane under it, and never as a number. It shows
  while anything is below the screen: hidden, or waiting for room (`shelf` or `overflow`), also on
  the empty screen. Its geometry is a token (`shelf.hint`), so the lab and the core draw the same.
- **The assistant's tools.** `put_away` replaces `dismiss`. It takes `ids`, or `all` narrowed by
  `only` (`finished` or `alive`) and `kind` (the byline's kind: `agent`, `timer`, …). It answers
  with what it dismissed, hid and spared. `bring_back` takes one `id`. `list` says where each
  widget is: on screen, on the shelf, or waiting for room. A `dismiss` call from a client holding
  an older tool list runs as `put_away` of that one id. An app's functions keep `screen.dismiss`
  for their own widgets: an owner taking its own widget off is a dismissal, not a put-away.

## Consequences

- The scene policy has a third place for a live widget: on screen, waiting for room (`parked`),
  and on the shelf (`hidden`). Task 5 of the epic puts what waits for room on the same shelf.
- The device needs nothing new to hide a widget; tasks 2 and 3 only add words, a release rule and
  the gestures that open the shelf. The hub stays the one place that knows what is hidden.
- The assistant loses a verb and gains a selection. Instructions explain the two words, so it can
  filter, but the user's choice of word does not matter.
- Until widgets have a leave time, a result the assistant showed as `calm` (the weather) counts as
  alive and is hidden, not dismissed. The life epic fixes this by giving results a time to leave.
- Open, for task 3: how the shelf opens (the `shelf` event, the ladder's second step, the edge
  swipe), what it shows (the grid "Hero and roster" labelled "Shelf"), and the ways out.
