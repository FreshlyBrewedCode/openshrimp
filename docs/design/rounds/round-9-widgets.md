# Round 9: widgets (their life, dismissing, clearing, getting back, piling up)

> A design round for the widget screen, after two days of real use. What the use showed, in
> neutral words: widgets pile up; the screen had to be cleared by asking the assistant, several
> times a day; a timer that ended left two widgets where one "done" thing was expected; any widget
> should be dismissable, all of them at once too, and a dismissed widget that is still active
> should be reachable again. Six points, each with options where there is a real choice and one
> recommendation, checked against the [principles](../../principles.md) (earlier ones win) and
> against what the small board can afford.
>
> **Decided on 2026-12-12: see [What the user decided](#what-the-user-decided).** The boards
> are **not yet reworked** for the user's changes; where the decisions and the boards differ,
> the decisions win. The shelf is being built in epic #249 (ADR 0017); the rest of the round is
> not implemented yet. The questions the user answered are at the
> [end](#for-the-user-to-judge).

## What the user decided

2026-12-12. Most of the recommendations stand; the shelf and the assistant's tools change. **The
boards below are not yet reworked for these changes.** The rework of the boards and the build are
planned for the next iteration, not this one.

| Point                | Pick                                                               | Changes against the recommendation                                                  |
| -------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| 1 · Life             | **yes**: one job, one widget, one ending; the Timer app            | none                                                                                |
| 1 · A ringing timer  | **orange with "Again" and "Done"** until answered                  | none (question 5)                                                                   |
| 1 · Reminders' check | **the check card goes** after "Done"                               | none (question 6)                                                                   |
| 1 · Flick on an ask  | **yes**: it folds the ask to its strip                             | an ask can never be dismissed, but it can be moved out of the way                   |
| 2 · Dismissing       | **C**: hold left or a flick hides, hold right stops                | none (question 1)                                                                   |
| 3 · Dismiss all      | **A**: the tile "Clear" in the control centre, and B               | "Clear" takes the place of "Speed", Speed moves to the phone (question 3); no C     |
| 4 · Getting back     | **A**: the shelf                                                   | **reached differently, labelled, never holds a finished widget, and hints** (below) |
| 5 · Piling up        | **yes**: ageing first, six rows, the roster strip from the seventh | **ten minutes** for endings and for results (question 2)                            |
| 6 · The assistant    | **yes** to the rules                                               | **one put-away tool with a selection** instead of separate verbs (below)            |
| With the phone app   | **yes**, as the section says                                       | none                                                                                |

The shelf, changed:

- **Getting there:** a swipe rightwards from the left edge of the screen, or holding left longer.
  Holding left is a ladder: let go at the first step (about 0.8 s) and the widget you look at is
  dismissed or hidden; keep holding and the shelf opens. **Not past the last pane:** right past
  the last pane does not lead to the shelf; the stepping rule stays as it is in force (past the
  end, back to the even split).
- **The shelf has a label, "Shelf",** at the top.
- **A finished widget never goes to the shelf.** It is dismissed for good, also by Clear (which
  already dismisses what is finished). A "Past" or "History" section on the shelf may come later;
  not now.
- **A small hint for what you hid,** instead of no mark (question 4): the screen shows that
  something is on the shelf.
- **Clear stays the tile and the voice only.** Keeping left held longer was briefly wanted as a
  third way to clear (C) and then given to the shelf instead.

The assistant's tools, changed (rules 5 and 6):

- **One state-aware put-away tool, with a selection,** instead of separate tools for hiding,
  dismissing and clearing. The user's word does not matter ("clear the screen", "hide this",
  "get rid of this widget" mean the same call); the hub picks by each widget's state: a finished
  one is dismissed, a living one is hidden (goes to the shelf). The selection is what the
  assistant chooses: one widget, all of them, all that are done, all running agents, and so on.
  The assistant still knows the difference between hiding and dismissing, to filter by it.
- **Stopping stays the owning app's own action,** not part of the put-away tool.
- The words matter: **dismiss** is for what is finished (gone for good), **hide** is for what is
  alive (to the shelf, its job runs on). The device and the docs should make that very clear.

Open for the designer, in the rework:

- **Holding left on a question:** the hold answers a question, so the ladder to the shelf needs
  another way there, or a rule.
  _Decided in #252: a question keeps its holds; the way to the shelf from it is the edge swipe,
  or the hold of left from the stack (an even split, below)._
- **Holding left on the even split,** with no pane pointed at: presumably the hold opens the
  shelf at once.
  _Decided in #252: it does, at 0.8 s (also on the empty screen), while something is on the
  shelf._
- **The edge swipe against a flick to the side:** a swipe from the left edge opens the shelf and
  a flick to the side hides or folds a pane; the two must be told apart reliably.
  _Decided in #252: by where the flick starts. A flick right that starts in the left 24 units
  (where the hint is) opens the shelf; any other sideways flick puts away._
- **The hint for what you hid:** what it is and where it sits, so the screen stays calm.
  _Decided in #250 (epic #249): a short handle on the left edge, half-way down, in the pane's
  quiet ink, never a number; see the design README, "The shelf and its hint"._
- **The ladder's second step:** how long, and what the screen shows between the first step and
  the shelf.
  _Decided in #252: 1.6 s (twice the first). After 0.8 s the ring runs a second time, the mark
  with the shelf's glyph (the left edge, an arrow out of it); the word stays "Hide", what letting
  go does._
- **Leaving the shelf and the roster strip:** the ways in changed, so the ways out and the tap on
  the roster strip need redrawing to match.
  _Decided in #252: the shelf is a grid in the hero-and-roster form under the caption "Shelf".
  Middle, or a tap on the hero or the pointed icon, brings that widget back; another icon points.
  Any other press (past the roster's ends), holding middle, 60 s or an empty shelf leave it. See
  the design README, "The shelf and its hint"._

What follows is the round as drawn and recommended, kept as the record.

## The boards

Generated by `r9-boards.cjs` (`render.sh` runs it) from the pieces of the earlier rounds, so every
frame is the language as it is today. Three device frames to a row, 920 wide. **Blue is the
boards' annotation colour and never on the device:** an arrow is a flick, a ring is a tap, a
label at the top edge is a press and sits under its button (left, middle, right).

| Board                                | Shows                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| [`R9Life.png`](png/R9Life.png)       | a widget's life: the timer today and as proposed, the other kinds, the table         |
| [`R9Dismiss.png`](png/R9Dismiss.png) | dismissing what is alive: three options on one timer, the consequences, the rules    |
| [`R9Clear.png`](png/R9Clear.png)     | clearing the screen: three places, the tile step by step, what it spares             |
| [`R9Shelf.png`](png/R9Shelf.png)     | where hidden widgets go: three places, the shelf step by step, what the screen shows |
| [`R9Pile.png`](png/R9Pile.png)       | piling up: the same afternoon twice, ageing, limits, what the grid has to change     |

## The recommendations in short

| Point              | Recommendation                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| 1 · Life           | **One job, one widget, one ending.** The ending is the same widget, and an ending leaves by itself     |
| 2 · Dismissing     | **C · left hides, right stops.** A dismissal never ends a job; stopping is its own act                 |
| 3 · Dismiss all    | **A tile "Clear" in the control centre** (in the place of "Speed"), and the sentence as one tool       |
| 4 · Getting back   | **A · the shelf**, one step below the stack: the grid "Hero and roster" with widgets as its entities   |
| 5 · Piling up      | **Ageing first.** Six rows stay the limit; from the seventh widget the sixth row is a roster strip     |
| 6 · The assistant  | Update, never show again; the hub keeps the clocks; one `clear` tool; hide, dismiss and stop are three |
| With the phone app | The phone is the full list and the history; the device keeps the glance and the three acts             |

Two words used all through. A widget is **alive** while its job goes on (a session at work, a
timer that runs, an app, a standing count). It is **finished** once its job has ended and it only
tells you so (an outcome, a notice, a result, a settled answer). An **open question** is neither:
it waits for you.

# 1 · A widget's life

![A widget's life](png/R9Life.png)

## What happens today

A timer is not one thing today. The assistant shows a countdown widget and, in the same minute,
sets a reminder: two owners for one job. When the time is up the reminder arrives as a second
widget and asks; the countdown stands at zero above it. After "Done" two widgets are left: the
dead countdown, which nobody removes, and the reminder's check, which stays ten minutes (the
board's first row). The same shape shows elsewhere: an answer the assistant showed an hour ago is
still there, and asking for tomorrow's weather puts a second weather under the first.

## The rule set

1. **One job, one widget.** A job has one widget from its start to its end. It changes in place:
   it never spawns a second widget for its ending, and showing the same thing again replaces the
   first.
2. **The ending is the same widget.** When the job ends the widget becomes its ending, in its
   pane. The owner decides which kind: an ending that **needs you** (a timer rings: orange, two
   options) or one that is **news** (an agent is done: white, the check).
3. **An ending leaves by itself.** News is white until you have seen it or five minutes have
   passed, then quiet, then gone ten minutes after the job ended. It never leaves while you look
   at it (full screen or its pane open). An answered question shows "got it" for one second and
   goes, unless its owner keeps it as a settled line (an agent does, quietly, for its ten
   minutes).
4. **Time only removes what has ended.** Nothing alive is aged out. An open question never times
   out on the screen's side: only an answer, or its asker giving up, removes it.
5. **A result is an ending from its first second.** What the assistant shows once (the weather,
   an answer, a list) is news, then quiet, then gone ten minutes after it was shown or last
   replaced. Longer only if that was said ("leave it there today": up to a day). "Keep this" makes
   it a standing widget, which is an app's job.
6. **One field tells the two apart.** A widget that has a time to leave is finished; one without
   stays with its job. That one field drives the ageing and the word the hold shows
   ([point 2](#2--dismissing-a-widget)). The hub keeps the clocks, not the model (principle 4:
   the model writes a widget, it does not run it).

## The table

Who may remove a widget: **time**, **its owner** (the app or agent integration whose job it is),
**the assistant**, **you**.

| Widget                                     | Time                                  | Its owner                               | The assistant                               | You, on the device                         |
| ------------------------------------------ | ------------------------------------- | --------------------------------------- | ------------------------------------------- | ------------------------------------------ |
| agent session at work                      | only when silent for 6 hours          | the integration, when the session ends  | may hide it; cannot end it                  | Hide                                       |
| agent that finished or failed              | 10 min after it ended                 | the integration (a new turn revives it) | on request ("clear the screen")             | Dismiss                                    |
| open question (an agent's, an app's)       | never                                 | the asker, by withdrawing it            | only its own                                | answer it; a flick folds it ("not now")    |
| answered question                          | 1 s; an agent's stays quiet to 10 min | the asker                               | only its own                                | Dismiss                                    |
| notice                                     | 10 min after it arrived               | its owner                               | its own; any on request                     | Dismiss                                    |
| running timer                              | never: it rings                       | the Timer app                           | stops it with the app's action              | Hide, Stop                                 |
| timer that rings                           | never                                 | the Timer app                           | answers it only when told to                | "Again" or "Done"; a flick folds it        |
| fired reminder                             | never                                 | Reminders                               | answers it only when told to                | "Later" or "Done"; a flick folds it        |
| result (weather, an answer, a list)        | 10 min after shown or replaced        | the assistant                           | replaces it, dismisses it                   | Dismiss                                    |
| standing widget of an app (unread mail)    | never                                 | the app, when its job ends              | stops the app with its action, when told to | Hide; Stop where the app has one           |
| running app with its own buttons (a round) | never                                 | the app                                 | the app's own actions                       | its buttons; Hide by a flick; Stop its own |

## The worked example: the timer

The board's second and third rows. **It runs** as one widget with one owner. **It rings in
place:** the same widget in the same pane turns orange and asks "Again" or "Done"; it wakes the
screen as every ask does and peeks under a widget that is full screen. **"Done"** fills and wears
the check for one second, then nothing of the timer is left. **"Again"** restarts the same
widget. A flick to the side folds it to its orange strip: not answered, not hidden.

- **Buttons:** left and right open a pane from the even split, the middle button shows one widget
  full screen (as built). On the ringing timer: hold left "Again", hold right "Done".
- **Touch:** a tap on an option answers it; a tap on a pane is the middle button on it; a flick to
  the side folds the question.

Two things this needs that are not there today:

- **One owner for the timer.** Proposed: a built-in **Timer app** beside Reminders, started with a
  duration or a time ("15 minutes", "until 18:30"). It owns the countdown, the ringing and the
  ending, and it can be stopped. The assistant starts it with one action instead of composing a
  countdown and a reminder.
- **Reminders' "Done" removes the card.** Today a check stays for ten minutes after "Done". Under
  rule 3 the answer is the ending: "got it" for a second, then gone.

## The other kinds

The board's lower half draws each kind as three states: lives, ends, leaves.

- **An agent session** lives as a grey pane, ends as a white outcome, goes quiet when seen and
  leaves ten minutes after it finished. As built; nothing changes.
- **An agent's question** is orange until answered, settles into a quiet line and leaves with its
  ten minutes. As built.
- **A fired reminder** asks "Later" or "Done"; "Later" brings it back in thirty minutes, "Done"
  ends it. Changed: no check card afterwards.
- **A result** is news, then quiet, then gone at ten minutes. New: today it stays until someone
  dismisses it. A second result of the same kind replaces the first.
- **A running app** (Pomodoro) keeps one widget through its rounds; its question between rounds
  is that same widget turning orange, as the app's guide already does.

## Against the principles

- **1 · Glanceable:** one widget per job keeps the count on screen equal to the number of things
  that are really going on.
- **2 · The OS owns layout** and now also the leaving: the owner says "this has ended", the OS and
  the hub take it from there.
- **4 · The model writes, it does not run:** a result leaves without a model call.
- **5 · Safe by default:** a model that forgets to clean up leaves nothing behind for longer than
  ten minutes.
- **On the board:** nothing new to draw. Every state is a form the device already has; the hub
  sends the scene without the widget when its time is up.

# 2 · Dismissing a widget

![Dismissing a widget that is still alive](png/R9Dismiss.png)

Today only what is finished can be sent away (hold left on a notice, or a flick to the side). For
a widget whose job still runs, the question is what a dismissal means. Three options, each drawn
on the running timer as the gesture, the moment after, and twelve minutes later.

## Three options

- **A · Dismiss stops it.** One word for everything. The owner is told and must end the job. An
  accidental flick costs the timer, with no way back. And it cannot be honest for an agent:
  nothing at the desk can stop a session, so its dismissal would be refused, or the widget would
  be back at its next report.
- **B · Dismiss hides it.** The owner hears nothing; the widget waits below the screen
  ([point 4](#4--getting-things-back)) and comes back when it wants you. An accident costs
  nothing. The price: a timer set by mistake still rings, and to cancel it you have to say so.
- **C · Left hides, right stops.** B on the left button and the flick; stopping is its own act on
  the right button, offered only where the owner can stop the job.

| What it means for            | A · stops                               | B · hides                             | C · hides; right stops                      |
| ---------------------------- | --------------------------------------- | ------------------------------------- | ------------------------------------------- |
| a running timer              | cancelled                               | runs on, rings from below the screen  | Hide keeps it, Stop cancels it              |
| an agent at work             | cannot be stopped: refused, or back     | hidden until it finishes, fails, asks | Hide only; no "Stop" shows                  |
| a running app (Pomodoro)     | the app stops (as today on its ask)     | runs on; its next question comes back | Hide, or Stop: the app's own stop           |
| the owner app or agent       | gets a dismissal it must treat as "end" | hears nothing                         | hears nothing on Hide; `stop` on Stop       |
| an accidental flick or brush | loses the job                           | loses nothing                         | loses nothing: no flick stops anything      |
| what you have to learn       | one word                                | one word, and "say it to cancel"      | two words, each shown before it takes place |

## Recommended: C

**A dismissal never ends a job.** That keeps the flick harmless (round 7's rule: the worst a
brush of the glass does is something you can take back), it is honest for agents, and it matches
what was asked for: dismissed widgets that are still active stay reachable.

The rules, as the board's last rows draw them on each kind:

| On                                | Hold left (0.8 s)                             | Hold right (0.8 s)                     | Flick to the side              |
| --------------------------------- | --------------------------------------------- | -------------------------------------- | ------------------------------ |
| what is finished                  | **"Dismiss"**: gone for good                  | nothing                                | dismisses                      |
| what is alive                     | **"Hide"**: below the screen, the job goes on | **"Stop"**, only if the owner can stop | hides                          |
| an open question                  | answers with the left option                  | answers with the right option          | folds it to its strip: not now |
| a widget with its own two buttons | its left button                               | its right button                       | as its kind: hides or folds    |

- **The word comes before the act.** As built for "Dismiss": from 0.3 s the word stands in the
  byline's time slot and the hold mark fills under the button; letting go before 0.8 s does
  nothing. The mark's glyph is a check for Dismiss, an arrow down for Hide, a square for Stop.
- **A hold acts on the widget you look at:** the one that is full screen or whose pane is open.
  From the even split nothing is pointed at and a hold does nothing, as today.
- **A question is never hidden and never dismissed.** Its holds are its answers, which is its
  guard. A flick to the side folds it to its orange strip: it keeps its place, shows no buttons,
  and the OS does not open it again by itself until it changes. A tap or a step opens it.
- **A hidden widget comes back by itself** when it wants you more than when you hid it: a timer
  rings, an agent finishes, fails or asks, a count has news. It arrives as every widget does.
- **Stop is the owner's own act.** An app declares that it can be stopped; the device then sends a
  `stop` event and the app ends the job (the Timer app cancels, Pomodoro ends its run). Agents
  declare nothing, so no "Stop" shows on them.

Not drawn: asking "hide or stop?" on every dismissal. A question for each widget you send away is
the noise this round is meant to remove.

## Against the principles

- **1 · Glanceable:** one word, shown before it happens, says which of the two it will be.
- **5 · Safe by default:** nothing a brush of the glass or a too-long press does ends a job.
  The one act that does (Stop) needs the right button held for 0.8 s on a widget that offers it.
- **7 · One protocol:** the device keeps sending what it sends today (a dismissal, an answer) and
  one new event, `stop`. Hiding is the scene policy's business; the owner is not involved.
- **On the board:** two more glyphs in the hold mark and two more words. No new screen.

# 3 · Dismiss all: clear the screen

![Clear the screen](png/R9Clear.png)

With the rules of point 1 this should be needed less. When it is, it should be one press and
never cost a running job.

## Where it lives

- **A · A tile in the control centre.** Hold the middle button (or flick down from the top edge),
  then the tile "Clear". The tile carries the number of widgets on screen; the line under the
  tiles says how many it will take ("5 of 6").
- **B · Spoken only.** "Clear the screen" stays possible in every option, as one tool call. Alone
  it costs a double press, a sentence and the assistant's seconds, every time: what the use
  already showed to be too much.
- **C · Keep holding left.** At 0.8 s the widget you look at goes, held on to 1.6 s the rest
  follows. Nothing to find it by, it cannot be used on a question (the hold answers it), and it
  has no place when no pane is open.

## Recommended: A, with B kept

The control centre is where the device's own acts live; by touch it is one flick and one tap;
and a tile can be found without being told. **The price is a tile:** the six are full. "Speed"
(Calm, Normal, Snappy) is set once and gives its place; it moves to the phone's page for this
shrimp and stays a firmware setting.

## What it does, what it spares

| Clear                                                          | does                                | why                                              |
| -------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------ |
| what is finished (notices, outcomes, results, settled answers) | dismisses it, read or not           | it was over, and you are looking at the screen   |
| what is alive (timers, sessions, apps, standing widgets)       | hides it; it runs on and comes back | clearing is not stopping                         |
| an open question, a timer that rings                           | spares it                           | orange is never cleared away: it still needs you |
| the shrimp overlay, the device's own screens                   | not touched                         | they are not widgets                             |

The board's middle rows walk through it: six widgets, the control centre, the ring on "Clear",
after it the question alone and full screen, and once that is answered the empty state of
round 7. With nothing to clear the tile is muted and a press does nothing. There is no "are you
sure": nothing Clear does ends a job, and everything it hides can be fetched back.

| How                     | Buttons                                                | Touch                        |
| ----------------------- | ------------------------------------------------------ | ---------------------------- |
| open the control centre | hold middle 0.8 s                                      | flick down from the top edge |
| Clear                   | left or right to the tile (three presses), then middle | tap the tile                 |
| by voice                | double press, then "clear the screen"                  | the same: the `clear` tool   |

**On the board:** one glyph and a number in a tile. The clearing is one new scene, and the panes
leave together in the move the OS already has.

# 4 · Getting things back

![Where hidden widgets go](png/R9Shelf.png)

A widget you hid is still alive. So is one the screen has no room for: today it waits unseen,
counted but not drawn. Both need one small place where you can find them.

## Three places, and the phone

- **A · The shelf, below the stack.** The stack goes on below the screen. One step past the last
  pane shows what is there: the decided grid, "Hero and roster"
  ([round 5](round-5-grid-overlay.md#g2--hero-and-roster)), with widgets as its entities. Nothing
  is drawn while you are not there.
- **B · A row under the tiles.** The control centre gets a seventh row. No new screen, but the
  control centre is full to the edge, and it is the device's own: it would have to learn the
  hub's widgets.
- **C · A strip that stays.** The roster as a last row, always. Honest, and never calm: a cleared
  screen still shows a row of icons, and hiding one widget only swaps its strip for an icon.
- **D · The phone and the voice only.** The full list belongs on the phone in any case. Alone it
  means taking the phone out for a timer you hid a minute ago.

## Recommended: A

It needs no new place in the head: the stack already runs downwards, right already means "the
next one", and the screen is simply the top of the pile. It costs nothing while you are not
there, and it gives the grid that was picked in round 5 its first use.

The board's middle rows, step by step:

| On the shelf            | Buttons                                                                         | Touch                                           |
| ----------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------- |
| get there               | right, one step past the last pane (in full screen: past the last widget)       | flick up on the last pane; tap the roster strip |
| choose a widget         | right and left move the bar                                                     | tap an icon (the nearest wins)                  |
| bring it back           | middle: full screen; middle again: the stack, with the widget in it             | tap the hero                                    |
| send it away from there | hold left on a finished one: "Dismiss"; hold right on one that can stop: "Stop" | flick to the side: dismisses a finished one     |
| leave                   | right past the last icon, left from the first                                   | flick down on the first                         |

- **Left from the even split still opens the last pane.** The shelf is only ever below; the
  wrap-around of the stepping rule does not pass through it.
- **One shelf for two reasons.** A widget you hid and one that found no room sit in the same
  roster, in the order of attention (failed, done, at work, calm). The difference is who comes
  back: one that found no room returns as soon as a place is free, one you hid only when it wants
  you more, or when you fetch it.
- **What the screen shows of it.** For what you hid: no mark. You put it there, it comes back
  when it matters, and the screen stays as calm as you made it. For what has no room: from the
  seventh widget the sixth row is the roster as a strip, five icons and "+N"
  ([point 5](#5--piling-up)).
- **No questions down there.** An open question is never hidden and never loses its place to a
  newcomer, so nothing orange waits out of sight.

**On the board:** the shelf is one text block and up to eighteen icons, less than an accordion of
six; stepping onto it is the move to full screen the OS has. The roster strip is five icons and a
number.

# 5 · Piling up

![Piling up](png/R9Pile.png)

Most of what piled up was already over. The board's first row is the same afternoon twice: as
built, four of the six widgets on screen are finished and a seventh would wait unseen; with the
rules of point 1, what is left is what is alive.

## Ageing

| Kind                 | On screen                                          | Leaves                                 |
| -------------------- | -------------------------------------------------- | -------------------------------------- |
| agent that finished  | news until seen (5 min at most), then quiet        | 10 min after it finished (as built)    |
| a result             | news until seen (5 min at most), then quiet        | 10 min after shown or replaced (new)   |
| an answered question | "got it" for 1 s; an agent's then settled, quiet   | at once; an agent's at 10 min          |
| a timer              | runs as long as its job, then rings until answered | 1 s after "Done" (new)                 |
| a session, an app    | as long as its job                                 | with its job; a silent agent after 6 h |
| an open question     | until it is answered or its asker gives up         | the screen never times it out          |

## Limits

**Six rows stay the limit.** Up to four widgets share the screen as equal panes, five and six are
the accordion (as built). New: from the seventh widget the sixth row is the roster strip, so what
has no room is shown as icons instead of being invisible.

Who goes below when there is no room:

| Goes below | Who                                                     | Why                                          |
| ---------- | ------------------------------------------------------- | -------------------------------------------- |
| first      | quiet endings (a finished agent you saw, an old result) | they leave within ten minutes anyway         |
| then       | calm standing widgets, the oldest first                 | nothing happens to them while they are away  |
| then       | widgets at work, the oldest first                       | they come back the moment they finish or ask |
| last       | news you have not seen                                  | only for something that needs you            |
| never      | an open question, the widget you look at, the open pane | as built                                     |

## The grid "Hero and roster"

Should the grid be built first? **No: ageing first, the grid second.** The rules of points 1 and 2
stand without it and are what empties the screen; until the shelf exists, a hidden widget comes
back by itself, by a sentence, or from the phone. The shelf is the grid's first and smallest use:
build the roster once and the agents' grid gets it for free.

What the shelf takes from the grid as decided, and what must change:

| In the grid as decided                                | For the shelf                                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| hero and roster, icons of 22, six to a row            | the same                                                                                          |
| sorted by attention, "+N" last                        | the same order; no asks in it, because a question never goes below                                |
| left and right step the bar, fall through at the ends | the same; the shelf is entered from above only                                                    |
| middle opens the entity full screen                   | the same press; here it also gives the widget its pane back                                       |
| entities are one integration's items                  | **changes:** an entity may be a whole widget of any kind; the hero is that widget's own half form |
| one to three: rows with state shrimps                 | **changes:** hero and roster from the first widget, so the bar is always there to step            |
| below a half: a count and badges                      | **adds:** the roster as a strip, five icons and "+N"                                              |

# 6 · The assistant's side

What the instructions and the tool descriptions should say, in words. Today the tools are `show`,
`update`, `ask`, `dismiss`, `list` and `guide`; nothing tells the model how long a widget should
live, and nothing ties an ending to its job.

1. **One job, one widget.** To change what is on the screen, update the widget that is there.
   `show` takes a `key`: showing under a key that exists replaces that widget in place. The
   weather for tomorrow replaces the weather for today.
2. **Results age by themselves.** A widget the assistant shows is a result and leaves after ten
   minutes; the hub does that, and the model is told so, so that it neither cleans up nor
   re-shows. A longer life is an argument, used only when the user asked for it. "Keep this" is
   an app, not a longer timer.
3. **A job that runs belongs to an app.** A timer is the Timer app's action; a countdown composed
   by hand beside a reminder is the mistake this round started from. The tool description says so
   where the model looks when it reaches for a countdown.
4. **An ending is the same widget.** An app's widget ends with its job; a template shown under
   the same key replaces in place. Validation warns when an app shows an ending beside the widget
   of its job instead of in its place.
5. **"Clear the screen" is one tool.** `clear` does what the tile does and returns what it
   dismissed, what it hid and what it spared. Clear is never stop: "clear the screen and stop the
   timer" is two calls.
6. **Three verbs, as on the device.** `dismiss` is for what is finished. Hiding (and bringing
   back) is for what is alive. Stopping is the owning app's own action, never a dismissal.
7. **`list` tells the truth about where things are.** For each widget: on screen or below, whose
   it is, and when it leaves. "What is on my screen" and "bring back the timer" can then be
   answered without guessing.
8. **Do not clear what you did not put there** unless the user asks. An agent's widget and an
   app's widget are not the assistant's; a user's "clear" covers them, the assistant's own
   tidiness does not.
9. **Never answer for the user.** A ringing timer or a due reminder is answered by the assistant
   only when the user says so.

# How this grows with the phone app

No boards: the phone's screens are their own round.

**The phone is the full list.** Everything the hub holds, in three groups: on screen, below the
screen (what you hid and what has no room), and gone. Each row carries the widget's owner and
when it leaves, the same facts `list` gives the assistant.

**The phone is the history.** An ending that aged out leaves the device after ten minutes and
stays readable on the phone: which agent finished and with what, what the weather answer was,
which reminder was done when. That is what makes short lives on the device affordable: the
device shows what matters now, the phone remembers.

**The phone can do everything the device can, and choose.** Hide, bring back, dismiss, stop where
the owner can stop; clear with choices (only what is finished, everything but the questions, one
app's widgets); answer a question that is waiting.

**Settings that left the device live there:** "Speed" for this shrimp; how long results stay; per
app, whether its widget may come back by itself; later, the order of the stack (ADR 0011).

**What stays on the device only:**

- the glance itself, and answering what waits, with a button or a tap;
- Hide, Dismiss and Stop on the widget you look at;
- the shelf, as the small way back for what is alive;
- Clear, as one press.

The device never needs the phone for any of these, and never shows history: a thing that is over
and aged out is not on the desk any more.

# What it would change, if accepted

Nothing here is built. If the recommendations are picked:

- **The design README:** the Buttons table (hold left is "Dismiss" or "Hide", hold right may be
  "Stop"), the Touch table (a flick to the side hides what is alive and folds a question), the
  control centre (the tile "Clear" for "Speed"), the grid (its changes above), and the life of a
  widget as its own section.
- **The architecture document:** the scene policy gains "below the screen" as a place a widget
  can be, with the two reasons and who returns when; the hub gains the leave time and the clocks.
- **An ADR** for the life cycle and for "a dismissal never ends a job" (the next free number),
  because it binds the protocol (`stop`), the apps (declaring that they can be stopped) and the
  assistant's tools (`clear`, the key, the leave time).
- **Apps:** a built-in Timer app; Reminders without the check card.

A build order that gives relief early: first the ageing of results and the Timer app (the hub
only), then Hide and Stop with the hold's words, then Clear, then the shelf with the roster.

# For the user to judge

Each can be answered in a sentence.

1. **Hide or stop:** is C right (hold left or a flick hides what is alive, hold right stops where
   the owner can stop), or should a dismissal end the job (A)?
2. **Ten minutes:** is ten minutes right for an ending and for a result, or should a result (the
   weather, an answer) stay longer, say thirty?
3. **Clear for Speed:** may "Clear" take the place of the tile "Speed", with Speed moving to the
   phone?
4. **No mark for what you hid:** is it right that a widget you hid leaves no trace on the screen
   until it wants you, or do you want a strip that says something is down there?
5. **The ringing timer:** orange with "Again" and "Done" until answered (recommended), or white
   news that leaves by itself after ten minutes?
6. **Reminders' "Done":** may the check card that stays ten minutes after "Done" go?

# What was left out

- **Sound.** A ringing timer is drawn as a screen that wakes; whether the device makes a sound is
  hardware and its own question.
- **The phone's screens.** Only what the phone does is listed, not how it looks.
- **The overlay.** Talking to the shrimp is unchanged; Clear does not touch it.
- **The agents' grid itself.** Only what the shelf needs from it is listed; the grid for one
  integration's sessions stays as decided in round 5.
- **The order of the stack per app** (ADR 0011 beyond agents) and any per-app lifetime setting.
- **Two shrimps on one hub.** Whether hiding is per device or for all of them is not answered
  here; the recommendation would be per device, since it is about one screen's room.
- **Motion.** A widget going below should leave downwards and one being dismissed to the side;
  the frames here are stills.
