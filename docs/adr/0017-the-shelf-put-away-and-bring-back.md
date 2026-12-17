# 0017: The shelf: put away, hide or dismiss, and bring back

- Status: accepted (2026-12-14, epic #249, task #250; the device's side added with task 2, #251,
  the shelf screen with task 3, #252). Builds design round 9's decisions of 2026-12-12
  ([round-9-widgets.md](../design/rounds/round-9-widgets.md), "What the user decided").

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
  finished (gone for good) and **hides** what is alive (to the shelf; its job runs on). An open
  question is **spared**: never hidden, and dismissed only when its owner withdraws it (below).
  Stopping a job stays the owning app's own act, never part of putting away.
- **Finished or alive, for now.** A widget is finished when its status is `notice`, quiet or not (an
  outcome, a notice, a settled answer). `calm` and `working` are alive. `needs-you` is a question. A
  widget the hub knows to be over from the start is finished whatever its status (an app's preview,
  shown by `app_test`). An owner may say the opposite: the agents' grid is **alive while an agent in
  it is not finished**, even when its status is `notice` because one of them is done (`show`'s
  `alive`). Put away, it is hidden, never dismissed: the hub tells the owner first (`hidden`,
  below), the grid lets its finished agents go and is drawn again without them, and only then goes
  to the shelf, as `working`. A grid of only finished agents is dismissed. (Before this, "clear the
  screen" dismissed a grid holding one done agent, and the agents at work in it were on no screen,
  no shelf and no list until their next report.) The selection filters (`only`) go by the same rule
  (`putAwayOf` in the hub), previews and the grid included. Round 9's rule 6 names the real field, a
  widget's time to leave. Once that exists (the life epic: the Timer app, ageing), it replaces this
  rule in one place: `putAwayAs` in `packages/os`.
- **The state lives in the hub's scene policy** (`packages/os`, principle 2: the OS owns where
  things are). A widget's entry gets `hidden` (when it went), a place beside
  `parked` (live, but waiting for room). A hidden widget is never on screen, frees its place for a
  waiting one, and is skipped by focus, the open pane, the peek, the dots and stepping. The device
  decides nothing about it. It sends `dismiss` as it always has and draws the scenes it gets.
- **Per device, not per owner.** Hiding is about one screen's room (round 9, "What was left
  out"). The hub has one scene for every connected device today, so for now hiding on one shrimp
  hides on all of them; when scenes become per device, `hidden` is per device with them. ADR
  0011's order per owner is untouched: an owner that orders by attention still orders its widgets
  among the places they hold, hidden or not, and a widget brought back is in the place its
  owner's order gave it (tested in `reduce.test.ts`).
- **Not kept across a hub restart.** The OS state is in memory. After a restart everything alive
  is on screen again, so nothing gets lost from view (principle 5). If daily use finds this
  annoying (a deploy brings back five hidden agents), the hidden set can be saved with the agents'
  state later.
- **Coming back by itself.** A hidden widget comes back only for what round 9 lists: it rings,
  asks, finishes or fails (its status becomes `needs-you` or `notice`), or it gets news that wants
  attention. Starting work again (`calm` to `working`, an agent starting a turn) and calm news
  keep it on the shelf. It arrives as any widget does: a peek over a focus, the open pane in a
  stack. (A first version compared ranks, which let calm to working bring it back.)
- **The shelf never holds a finished widget** (round 9, point 4). A hidden widget that finishes
  comes back, also as a quiet (settled) notice: its ending is there to be seen, and the user
  dismisses it as any finished widget. The reducer keeps the rule: hiding a notice or a question
  does nothing, and `normalize` brings back any hidden widget that is one.
- **Bringing back on purpose.** It comes back full screen (focus), and middle then gives the stack
  with the widget in it (round 9, point 4). With six on screen, the lowest-ranked widget that
  nobody looks at goes to wait, but **never one that wants attention** (a question, news): with
  only such widgets on screen, the widget brought back waits for room itself, and `bring_back`'s
  answer says so.
- **Withdrawing a question.** The caller that showed a question may take it back: when it names
  the id of a widget it owns, putting away lets a question go (as `dismiss` did before). A sweep
  (`all`) and a caller who is not the owner always spare questions, and the device's `dismiss`
  never removes one.
- **The device's `dismiss`** becomes a put-away in the hub. On a notice that is a dismissal, as it
  was. On a living widget it hides (devices send that from task 2 on). On a question nothing
  happens. The owner hears `dismiss` for a dismissal, and `hidden` just before a hide (so it can
  reshape the widget, as the grid does); apps ignore `hidden`.
- **On the wire:** one additive field in the `scene`, `shelf`: how many widgets are hidden (absent
  at 0). Firmware that does not know it ignores it.
- **The hint.** Round 9 first recommended no mark; the user asked for a small hint. It is a short
  handle on the screen's left edge, half-way down, on the side the shelf will be pulled from (task
  3's edge swipe). It is drawn in the dim ink of the pane under it, and never as a number. It shows
  while anything is below the screen: hidden, or waiting for room (`shelf` or `overflow`), also on
  the empty screen. Its geometry is a token (`shelf.hint`), so the lab and the core draw the same.
- **The assistant's tools.** `put_away` replaces `dismiss`. It takes `ids`, or `all` narrowed by
  `only` (`finished` or `alive`) and `kind` (the byline's kind: `agent`, `timer`, …). It answers
  with what it dismissed, withdrew, hid and spared. `kind` goes by the catalog's default (a widget
  without one is an `app`). `bring_back` takes one `id`; `show`'s description sends a widget on
  the shelf there (not a second `show`), and its answer names `update`, `put_away` and
  `bring_back`. `list` says where each
  widget is: on screen, on the shelf, or waiting for room. A `dismiss` call from a client holding
  an older tool list runs as `put_away` of that one id. An app's functions keep `screen.dismiss`
  for their own widgets: an owner taking its own widget off is a dismissal, not a put-away.

## The device's side (task 2, #251)

- **Hold left, or flick to the side,** on the widget you look at (the only pane or the open one;
  nothing on an even split) puts it away. The device sends `dismiss` for both acts; the hub
  dismisses or hides as above.
- **The word comes before the act:** from 0.3 s the byline's time says "Dismiss" (finished) or
  "Hide" (alive), and the hold mark carries the check or an arrow down (a new glyph, `holdHide`,
  baked only at the mark's 14 units).
- **The first step acts on the release.** Holding left is a ladder (round 9, "The shelf,
  changed"): from 0.8 s the hold is armed (the ring whole, the word stays) and letting go acts.
  Letting go between 0.3 and 0.8 s does nothing. This now holds for a notice too (it was
  dismissed at 0.8 s while held), so the ladder behaves the same on every widget. The next step
  (the shelf, task 3) comes after the first. In the core, `press::Hold::Release` beside
  `Hold::Now`.
- **What changed for living widgets** (to be judged in daily use): before #251 a hold of left on
  a calm or working widget meant nothing, so its release was a short press however long it took.
  Now, to a hub that hides:
  - a slow left press (0.3 s or more) no longer navigates in a focus or an open pane, and no
    longer steps the grid's pointer;
  - from 0.8 s it hides the widget;
  - a sideways flick (more sideways than vertical) on a working widget hides it too.

  What was hidden by mistake comes back from the shelf.

- **Not on an agent opened from the grid** (#244): while one of the grid's agents is open on
  the device, the hold of left and the sideways flick put nothing away (no word, no ring). The
  hide would take the whole grid away under a word drawn over one agent, so the way is back to
  the grid first (`Hub::put_away`).
- **The word's place:** the byline's right end, where the time sits on most forms. On the
  outcome form, where the time follows the name, the time is covered there and the word still
  stands at the right end. A long name can still run up to the word; the outcome form's byline
  is #253's.
- **An open question keeps its guard:** its holds answer at 0.8 s while held, and a flick on it
  does nothing (folding an ask is the life epic's).
- **Finished or alive on the device** is the widget's status from its `define` (a notice is
  finished, calm and working are alive), with one addition so the word does not lie on the
  agents' grid: a widget with an `Entities` element is alive while one of its items is not a
  notice (the hub's `alive` for the grid). No new field. Known gap: an app's preview
  (`app_test`) is finished for the hub whatever its status, so a calm preview says "Hide" and is
  dismissed.
- **Checked again on the release:** the device sends `dismiss` only if the widget would still go
  the way the word said (it did not go, become a question, or change between finished and alive
  under the hold).
- **Compatibility, both ways.** `welcome` gains `shelf` (a level, `1` from #251); a device sends
  `dismiss` for a living widget only to a hub that said it. To an older hub (none, before #251)
  the device sends only a notice's `dismiss`, which every hub since #145 takes, and shows no hold
  on what is alive. Older firmware ignores the field and sends what it always sent (a long `top`
  at 0.8 s on a notice), which the hub's OS still takes. The lab's simulator follows the same
  rule (`sim/hold.ts`).

## The shelf screen (task 3, #252)

- **Three ways in,** each only while something is on the shelf (the scene's `shelf`) and the hub
  opens it (`welcome`'s `shelf` at 2):
  - **Hold left on the widget you look at:** the ladder. Letting go between 0.8 and 1.6 s puts it
    away, as in task 2. Held on, the ring runs a second time and the shelf opens at 1.6 s while
    held; the release after that does nothing.
  - **Hold left where nothing is looked at** (an even split, the empty screen): there is no first
    step, so the shelf opens at 0.8 s. Nothing on screen says what this hold does, so the mark
    says it: its disc grows into a pill with the word "Shelf" beside the glyph
    (`control::push_mark_word`, `shelf::mark_word`).
  - **A rightward flick from the left edge** (it starts within `touch.shelfBand`, 24 units, where
    the hint sits). **A swipe from the band never puts anything away:** with nothing on the shelf,
    or a hub below 2, it does nothing. The hint also shows while widgets only wait for room, and a
    flick there must not take the pane under the finger away. Any other sideways flick puts away
    as before.
- **The mark says where the ring goes.** The word stays what a release does ("Hide"); while the
  ring runs towards the shelf, the mark carries a new glyph, `holdShelf` (the left edge and an
  arrow out of it, the edge swipe's picture), baked only at the mark's 14 units.
- **On the wire:** the device sends a new event, `shelf`. The hub's OS opens the shelf as an
  overlay on what is on screen (`OsState.shelf`): focus and the pane underneath stay as they were.
  While the shelf is open the same event says it is in use (see "Ways out"); with `open: false`
  it says the device covered it with its tiles, and the hub closes it.
- **The scene is shared.** As every scene, the shelf's is one for all of the owner's devices:
  opening the shelf on one device opens it on all of them, and a press on any of them closes it.
- **What it shows:** a widget the hub composes from the OS state, `os:shelf`, full screen on black.
  It is one `Entities` grid in the "Hero and roster" form from the first item on (a new prop,
  `roster`), under a dim caption, "Shelf" (a new prop, `title`). One item per hidden widget, the
  most urgent first, then the last hidden:
  - its id is `w<seq>`: a grid item's id and a choice's value have length limits a widget id may
    exceed;
  - its name is the widget's Label;
  - its headline is the widget's Headline. Else, for a Value: a countdown shows its end as a
    clock time the hub works out once when it composes the shelf, "until 18:12", in the hub's
    time zone as every clock time (`utcOffset`); an elapsed value shows its start, "since 17:40",
    and runs in the item's `since` (the byline); any other value is its text with
    its unit. Else its Detail, else what its other elements say in words (#327: "1 of 3 done",
    "60%", "On"), and only then the name. A time value never falls back to its Detail (a
    timer read "of 20 minutes"), and a running time is not copied as text: on the shelf it would
    stand still. A clock time has no day, so an end that has passed, and an end or a start a day
    or more away, is left out and the next of these is said;
  - an agents' grid (#327) is named by its `name` and says its counts by state, "1 asking, 2 done,
    3 at work", from its `count` (all it stands for). `count` tells questions, failed and done
    only, so the other states ("1 warning", "at work", "quiet") are counted from the items sent,
    and "2 more" are those not sent; a grid of one
    says its agent's headline and `since`;
  - its kind, its `since` and its mark are the widget's.

  The caption stands at the top, at the pane's top padding, whatever the item count (round 9);
  the hero and the roster are centred in the room below it. The scene carries no `shelf` count
  while it shows, so no hint is drawn over it. The hub defines the widget only while the shelf is
  open and forgets it when it closes: closed, it costs the device nothing. While it is open the
  hub patches it when a hidden widget changes, and only when an item changed (a change the shelf
  does not show sends nothing), at most once in 500 ms for what the items say. Ids starting `os:` are the OS's; `show` refuses them.

- **Choosing.** Left and right step the pointer on the device, as on every grid. Middle, or a tap
  on the hero or on the pointed icon, chooses: the device sends `choose` on `os:shelf` with the
  item's id, and the hub brings that widget back full screen (`bring-back`). A tap on another
  icon points at it.
- **The pointer stays on its item.** A patch moves a grid's pointer to the item that changed; on
  a `roster` grid (the shelf) it is kept by the item's id instead, as the shelf changes under it
  whenever a hidden widget reports. If its item is gone, the pointer goes to the first item, and
  a middle press under way (pressed before the change) does nothing rather than bring back an
  item that was not chosen.
- **Ways out:**
  - choosing;
  - any press or tap the device does not take itself (a step past the roster's ends, a short
    press elsewhere); a long press does nothing;
  - holding middle, or the flick down from the top edge: the tiles open, and opening them over
    the shelf closes it (the device sends `shelf` with `open: false`). Of the two fixes the
    review offered (make it true, or stop saying it) this is the small one: one field and one
    branch in the hub;
  - 60 s after the last press or step on it (the order's calm time). The device's own pointer
    steps do not reach the hub, so while it steps the device tells the hub the shelf is in use
    (the `shelf` event again while it is open) at most once every 10 s
    (`shelf::IN_USE_EVERY_MS`), and the hub restarts the 60 s. Someone stepping slowly through
    many items is not thrown out mid-choice;
  - the last hidden widget leaving the shelf.

  **Nothing orange waits out of sight** (round 9). While the shelf is open, the most urgent open
  question (or approval) shows as the peek strip over it, whether it arrived before or after the
  shelf opened (`shelfPeek` in `packages/os`); a question on screen when the shelf opens (an edge
  swipe on it, a hold on an even split with an orange pane) peeks at once. The shelf keeps its
  bar and its choice under the peek (`Scene::alone_full`): left, right and middle still work the
  shelf, and a tap on the peek closes the shelf and looks at the question. A notice rises over
  the shelf as a peek and settles underneath; the shelf stays.

- **Under the shrimp's own screens** (the one order, `shrimp_core::screen::Layer::ORDER`, ADR
  0015 section 6): the shelf is not a layer of its own. The open shelf and the hint are the
  hub's scene, the order's last step, so every card of the shrimp's own stands over them and
  covers the hint, "Update?" and the update's progress included.covers the hint, "Update?" and the update's progress included ("Went back" and "Stopped" too, and
  they open only with the shelf closed; the strip "Updated to 0.3.0" goes over the open shelf). "Update?" never opens while the
  shelf is open or a hold of left (or a finger, the edge swipe) is under way, and every press or
  touch of the shelf's restarts its quiet minute (`update::ask::Around`). While an update runs a
  hold of left and the edge swipe do nothing but "Buttons pause for now" (`update::ask::left_hold`).

- **Compatibility, both ways.** `welcome`'s `shelf` becomes 2:
  - Firmware sends `shelf` only to a hub at 2. To a hub at 1 the hold is task 2's (no second
    step) and the edge flick does nothing; to an older hub, as in task 2.
  - The in-use event is the opening event again, so it needs no new level, and `open` is
    optional: no hub at level 2 predates either. Firmware that sends neither leaves the calm
    time counting from the opening and the shelf open beneath the tiles, as before.
  - Older firmware never sends `shelf`, so it opens no shelf itself. If another device or the lab
    opens one, it is drawn as a grid: text rows up to three items, the new props ignored. Its
    middle opens the pointed item as on any grid; its presses at the roster's ends reach the hub,
    which closes the shelf.
- **Memory** (host bytes, 64-bit; the C6 pays less): an open shelf of 18 widgets holds 8 KB and
  32 holds 11 KB; reading the define peaks at 7 KB and 10 KB. The realistic worst case, an open
  shelf of 32 beside a held agents' grid of 32, both CJK at the limits, holds 21.1 KB (the grid
  11.6, the shelf 9.5). The shelf's define is 9.7 KB of text and peaks at 31.1 KB with all that
  is held. A patch of the shelf re-sends the whole `items` array (a prop is replaced whole):
  9.6 KB of text, a peak of 54.0 KB with everything held and the morph's lean before (26.0 KB
  held until the frame takes it). Sending only the item that changed would take a new patch form
  (a merge by item id) in the protocol, the core, the lab and a compatibility level; not worth it
  at these numbers.

## Clear, the tile in the control centre (task 6, #255)

- **The tile** (design round 9, point 3) is a put-away of everything, the same sweep as the
  tool's `all` (`sweep` in the hub): finished widgets are dismissed, living ones hidden, open
  questions spared. The device sends one additive event, `clear`, only while the hub's scene
  carries the count `clearable` (what it takes; absent at 0). An older hub never sends that count,
  so it never gets the event. An older device ignores the field.
- **What the owners hear:** Clear is the person acting on the device, so a widget it dismisses
  tells its owner `dismiss` (then `gone`) as the device's own dismissal does (an app's
  `on["<template>.dismiss"]` runs); a hidden one hears `hidden` as always. The assistant's
  `put_away` (also with `all`) stays as it is: no `dismiss`, only `gone` (the driver's decision
  in the review of #299).
- **One scene:** a sweep, from the tile or the tool, reduces all its inputs first and sends one
  scene at the end: the panes leave together (round 9: "the clearing is one new scene").
- **Every shrimp:** the scene is shared today, so Clear on one device clears every device's
  screen.
- **Never resent:** an unacknowledged `clear` is not sent again after a reconnect and is dropped
  after a press's 10 s: later it would sweep widgets that came meanwhile, never seen.

## Consequences

- The scene policy has a third place for a live widget: on screen, waiting for room (`parked`),
  and on the shelf (`hidden`). Task 5 of the epic puts what waits for room on the same shelf.
- The device needs nothing new to hide a widget; tasks 2 and 3 only add words, a release rule and
  the gestures that open the shelf. The hub stays the one place that knows what is hidden.
- The assistant loses a verb and gains a selection. Instructions explain the two words, so it can
  filter, but the user's choice of word does not matter.
- Until widgets have a leave time, a result the assistant showed as `calm` (the weather) counts as
  alive and is hidden, not dismissed. The life epic fixes this by giving results a time to leave.
- The shelf screen is a widget the hub composes, not a screen of the firmware's own. It is drawn
  by the code every grid uses, and the lab shows it as the device does. What it can show is what
  a grid item holds.
