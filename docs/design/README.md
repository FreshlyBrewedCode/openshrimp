# Design language: Ember

> From five rounds of design exploration (rounds 1–4 on 2026-12-04, round 5 "information
> hierarchy" on 2026-12-07/08, [round-5.md](rounds/round-5.md)). The rendered boards in
> [rounds/png/](rounds/png/) are the reference: for how a pane is laid out, round 5's refined
> boards (`R5b*.png`, not `R5bGrid*`) win over the earlier rounds. Where this text and a board
> disagree, the board wins unless it is listed under "Superseded". Sources are in [rounds/boards/](rounds/boards/)
> (`*.dc.html`: colours, sizes and SVGs, including the shrimp glyph, can be lifted from there)
> and [rounds/html/](rounds/html/) (standalone pages). `rounds/render.sh` re-renders the PNGs
> (needs node and nix chromium, see `LOCAL.md`).

## Constraint

The device sits on a desk, a shelf or a bedside table and is **not held**. Everything must be
readable at arm's length, which makes the 39 mm screen effectively even smaller. One hero
element per screen.

## Foundation

- True black background (AMOLED), warm white text, **one orange accent**. Clean, minimal, flat.
- Monochrome plus orange. No second bright colour (a bright blue next to the orange was
  rejected). No green or red, not even for success and error.
- UI font: **Space Grotesk**. Content padding ≈ 30 units, to clear the rounded corners.
- Canvas: a 240 × 240 design-unit square with a 46-unit corner radius (rendered at 2× on the
  480 × 480 panel).

### Tokens

The machine-readable source is [`packages/schema/tokens.json`](../../packages/schema/tokens.json)
(colours, surfaces, type scale, drop table, element metrics); this table is the summary.

| Token           | Value     | Use                                                                     |
| --------------- | --------- | ----------------------------------------------------------------------- |
| black           | `#000000` | background, calm                                                        |
| warm white      | `#F4EFE8` | text; the "notice" surface                                              |
| orange          | `#FF6A3D` | the accent; the "needs you" surface                                     |
| dim             | `#8A8580` | labels, detail text                                                     |
| track           | `#2A2826` | bar and gauge tracks; "working" surface                                 |
| calm 2          | `#1A1816` | second near-black for alternating calm panes                            |
| dim on white    | `#5A5652` | detail text on a white surface                                          |
| track on white  | `#DDD7CF` | bar and gauge tracks on the white surface                               |
| track on orange | `#C9502C` | bar and gauge tracks on the orange surface; the dimmed button on orange |
| off on grey     | `#6E6964` | the dimmed button on the working surface                                |
| off on white    | `#B4AEA6` | the dimmed button on the white surface; quiet dots on white             |
| orange half     | `#80351F` | the empty state's shrimp: the orange at half, as the overlay's dim      |

Every fill is opaque: nothing on the device blends a translucent layer (no blur, no dimming
overlay). Where something is "dimmed" (the button not chosen) it takes an opaque muted colour of
its surface, the `off` role (`#5A5652` on black and calm 2). The position dots' quiet grey is the
`quiet` role: dim (`#8A8580`) on black, calm 2 and grey, off on white (`#B4AEA6`) on white,
track on orange (`#C9502C`) on orange.

## Status and surfaces

| Status        | Surface   |
| ------------- | --------- |
| calm          | black     |
| working       | dark grey |
| notice (news) | white     |
| needs you     | orange    |

- **The surface travels with the widget:** a white or orange pane that grows becomes a white or
  orange full-screen widget, so you can tell what just grew. Black stays the default.
- **What happened is a mark, how urgent is the surface:** the widget's `mark` (check, cross,
  warning, info) is drawn as a badge on its kind icon (below); the status picks the surface.
- **Failed** is a notice on black with the orange cross (`surface: "black"`, `mark: "cross"`),
  as rounds 4 and 5 draw it; the cross is the only orange.

### Marks: which goes with which status

The validator refuses the rest (`MARK_STATUSES` in `packages/schema/src/catalog.ts`):

| Mark     | calm       | working | notice | needs you | For an agent                          |
| -------- | ---------- | ------- | ------ | --------- | ------------------------------------- |
| none     | yes        | yes     | yes    | yes       | working, idle                         |
| check    | once quiet | no      | yes    | no        | done; an answered ask (settled)       |
| cross    | once quiet | no      | yes    | yes       | failed                                |
| warning  | once quiet | no      | yes    | yes       | a warning                             |
| info     | yes        | no      | yes    | no        | an info                               |
| question | no         | no      | no     | yes       | set by the OS: an ask with a question |

"Once quiet": a notice the OS lets go quiet keeps its mark on the calm surface; a widget cannot
ask for calm with a check. A working widget never wears a mark: grey already says "not
finished". The **question** badge is the OS's: a needs-you widget without a mark of its own
whose Choice (or PhoneOption) asks a question (its headline ends in `?`). A reminder's "Take the
trash out" with Later / Done asks none: a bell, no badge (`R5bMixed`).

## Presentation modes (owned by the OS, never by a widget)

1. **Focus:** one widget full screen.
2. **Peek (notification-style):** another widget comes in over the focused one as a strip rising
   from an edge when it needs attention (`R2Motion-frame1..5.png`).
3. **Parallel:** several widgets stacked (`R3Stack.png`):
   - one direction at a time, horizontal or vertical; **no 2 × 2 grid**;
   - at most **four equal panes**;
   - beyond that an **accordion**: one open pane plus up to five folded strips, six in total
     (`R3Motion-frame1..5.png`);
   - calm panes alternate black and calm 2, so colours never run out; white and orange are
     reserved for status;
   - four columns only for short values.

4. **Position dots** (OS chrome, #81, board `Cc2eDots`): in focus with two or
   more widgets, a column on the right edge says how many there are, which one this is and which
   of the others ask. Below.

How the OS applies these (peek timing, who opens, the seventh widget, surfaces) is in
[architecture.md, Scene policy](../architecture.md#scene-policy-the-os). Rules the boards don't
show, decided while building `packages/os` and **proposed, not yet confirmed by the user**:

- A peek is a strip (34) over the focused pane's bottom edge and settles into a split after 2 s
  (R2Motion's peek is taller and pushes the timer; its "Focus" frame, 165/75, is not a pane size
  and is covered by the accordion and the middle button).
- An ask opens its pane in a stack of three or more (as in `agents-and-timer`); in a split of two
  its half is room enough. A notice only opens in an accordion. **An unanswered ask is never
  left below a third by the OS on its own** (its buttons show down to a third): in an accordion
  the strips give way from 34 down to 30 (`stack.minStrip`) so the open ask gets a third
  (`stack.askMin`); with six panes the ask takes 80 and the five strips 30 each (`R5bMixed`).
  An ask sits in a quarter or a strip only when the user opened another pane, or while another
  ask holds the open pane. R2Motion's thirds frame shows an
  ask staying at a third when a third widget arrives: an ask opens when it arrives, not later.
- An accordion is always vertical; a horizontal stack folds into a vertical accordion.
- More than six widgets: the rest wait off screen (`overflow` in the scene, which a renderer may
  show as a small count); an urgent newcomer takes the place of the oldest calm one.
- A calm pane is black unless its neighbour above is black (then calm 2), so neighbours always
  differ. `R3Stack`'s five-strip accordion doesn't follow one strict rule here.
- A notice goes quiet (calm surface, calm priority) after five minutes on screen. New content
  is news again: an `update` that replaces the widget with a different one (not just new state
  values) restarts the five minutes, also from notice to notice, and wakes a quiet notice.
- **Seeing is quiet and by itself** (round 7, the user's pick on #105): a notice the user opened
  (focused or opened with a button or a tap) goes quiet when they leave it: the calm surface and
  rank, its mark stays, it keeps its place. Nothing is removed. Putting away is on purpose (a
  flick to the side, the hold on left let go after 0.8 s: [Buttons](#buttons), [Touch](#touch)):
  it dismisses what is finished and hides what is alive
  ([the shelf](#the-shelf-and-its-hint-round-9)). The five minutes
  still quiet a notice nobody opened.
- **Order by attention (the agents, by default):** widgets keep their place, except the agents,
  which the hub orders by attention (the user's verdict after the playtest: "the ordering looks
  right"): an agent that asks moves to the top (below an older ask), a finished one above the
  working ones, an answered one back down. Never while the user is on a widget (full screen, a pane they opened, the got-it beat);
  a minute after their last press they count as gone, and the order lands.
  The rule, the exception and what would make it stay: [ADR 0011](../adr/0011-widget-order-per-owner.md).
  Still open: the morph today slides a pane that moves up _under_ the others (a black gap where
  it is going for about a third of the move); it should draw it over them.
- **Got it:** answering a choice on the device shows the answer at once: the chosen button
  filled with a check, the other one dimmed, no more touches. The OS keeps an answered widget
  on screen for 1 s after the answer (`ANSWERED_MS`) before a dismissal takes it away, so the
  confirmation is seen; the device knows what it chose, so the scene needs nothing new.
- **An answered agent ask settles** (#94, the user's walkthrough: "an answered ask should turn
  calm and it should be dismissible then also"): after the got-it second the hub turns it into
  a notice with the check that is **quiet from the start** (calm surface and rank, no peek, no
  orange dot, back down in the attention order), its headline the chosen option and its detail
  the question, no buttons: `[shrimp ✓] api … Push` in a strip, the outcome form full screen.
  It does not wait for the agent's next report; a long left marks it seen like a finished
  agent, and it leaves by itself like one. No "Answered:" label: the badge says it.

### Position dots

Chosen on #69 (2026-12-08): **the dots of variant 1 with the behaviour of variant 3**
(`CcDots`, the rules in [control-centre.md](rounds/control-centre.md) and `Cc2eDots`). Built in #81: the OS
fills the scene's `dots`, the device (`shrimp_core::dots`) and the simulator (`sim/dots.ts`)
draw and time them alike.

- **Where:** only in full screen (focus) with two or more widgets; a split, a stack, an
  accordion and the device's own screens (the tiles, "No hub") have none: everything is on
  screen there. A column centred on the right edge, 13 units in (inside the 30-unit margin,
  never over content). Dots of 8, 6 apart; the one in view is the long mark, 8 × 20. Top to
  bottom is the order left (up) and right (down) step through; at most six (the OS pages
  through six at most). Tokens: `metrics.Dots`.
- **Colours** (opaque, the surface's roles): the one in view and a widget with news (`notice`)
  in the text colour; an ask in the accent (orange, black on orange); the rest in `quiet`. The
  surface is the pane's under the column.
- **When** (`brief`, the default): all of them for 2 s after a move (another widget in view),
  on arriving in focus and after a wake (on the device also when the control centre closes);
  then they shrink to nothing in 0.2 s and **only the asks stay**, each in its own place in the
  column, never the one in view. Nobody else asks: no dots. An orange dot appears the moment
  its widget asks and goes when it is answered (a scene with new statuses; no new brief).
- **A setting, later:** `always` (all of them all the time) and `off` exist on the device as
  `tune dots=brief|always|off` (kept); nothing on the device or the phone offers it yet.

### The shelf and its hint (round 9)

Design round 9 ([round-9-widgets.md](rounds/round-9-widgets.md), "What the user decided"; epic
#249, [ADR 0017](../adr/0017-the-shelf-put-away-and-bring-back.md)). **Put away** is the act:
it **dismisses** what is finished (a notice: gone for good) and **hides** what is alive (to the
shelf, below the screen; its job runs on and it comes back by itself when it rings, asks,
finishes or fails). An open question is never put away. Built so far: the scene policy, the
assistant's one tool (`put_away`, `bring_back`) and the hint (#250); putting away on the device
(#251, below); the shelf screen and the ways to it (#252, below).

- **On the device** (#251): **hold left** on the widget you look at, or **flick it to the side**.
  The word comes before the act: from 0.3 s the byline's time gives its place to **"Dismiss"**
  on what is finished or **"Hide"** on what is alive, and the hold mark under the button carries
  the **check** or the **arrow down** (`holdHide`). The hold is the first step of a ladder and
  acts **on the release**: from 0.8 s it is armed (the ring whole, the word stays) and letting
  go puts the widget away; letting go before does nothing. Finished or alive is the widget's
  status (a notice is finished; calm and working are alive); the agents' grid is alive while one
  of its agents is not done. On an open question nothing changes: its holds are its answers, at
  0.8 s while held, and a flick on it does nothing (folding an ask is round 9's life epic). The
  device sends `dismiss` for both; the hub decides. To a hub older than the shelf (no `shelf` in
  its `welcome`) the device sends only a notice's, as before. While an agent opened from the
  grid (#244) is on screen, neither the hold nor the flick puts anything away: back to the grid
  first. The word stands at the byline's right end on every form (on the outcome form the time
  after the name is covered).
  **Changed for living widgets, to be judged in daily use:** a slow left press (0.3 s or more)
  no longer navigates in a focus or an open pane and no longer steps the grid's pointer; from
  0.8 s it hides. A sideways flick (more sideways than vertical) on a working widget hides it
  too. A mistake is undone from the shelf.

![The hold of left on a working agent at 0.3, 0.55 and 0.8 s and held on (armed), then after
the release: hidden, the timer behind it with the hint; the hold on a finished agent
("Dismiss"); on an older hub a living widget shows no hold](builds/shelf-hold.png)

- **The hint** (the round's "a small hint", instead of no mark): a short handle on the **left
  edge, half-way down**, the side the shelf is pulled from. 4 × 24 units, 6 in from the edge
  (inside the 30-unit margin, never over content), a pill in the **quiet** ink of the pane under
  it (black's where there is none). Never a number. It shows while anything is below the screen:
  put away while alive (the scene's `shelf`) or waiting for room (`overflow`), also on the empty
  screen. Tokens: `metrics.Shelf`. The device draws it at the end of every frame
  (`shrimp_core::display::push_shelf_hint`), the simulator alike (`sim/shelf.ts`).

![The hint: three widgets; the timer put away; api finished and put away (dismissed); web put
away (the empty screen); web brought back; the timer rings and comes back by
itself](builds/shelf-hint.png)

- **The shelf screen** (#252): what is hidden, to look at and bring back. **Three ways in**, each
  only while something is on the shelf:
  - **hold left on** past the first step: the ring runs a second time and the shelf opens at
    **1.6 s**, while held. The word stays "Hide" (what letting go does), and for the second run the
    mark carries the shelf's glyph (`holdShelf`: the left edge and an arrow out of it);
  - **hold left where nothing is looked at** (an even split, the empty screen): it opens at
    0.8 s. The mark's black disc grows into a pill to the right that says **"Shelf"** beside the
    glyph (15/600, warm white, 4 after the disc), as nothing on screen says what the hold does;
  - **a flick right from the left edge**, where the hint is. A swipe from the edge band never puts
    anything away: with nothing on the shelf it does nothing.

  It is a grid in the **hero-and-roster** form from the first item on, under a dim caption,
  **"Shelf"**, full screen on black, without the hint. The caption stands **at the top**, at the
  pane's top padding, whatever the item count; the hero and the roster are centred in the room
  below it. One item per hidden widget, the most urgent first, then the last hidden. An item shows
  the widget's label, its headline, its kind icon and its time. Where the widget has no headline:
  a countdown shows its end as a clock time the hub works out once (**"until 18:12"**, in the
  hub's time zone as every clock time), an elapsed time its start (**"since 17:40"**, while the
  item's own time, the byline's, runs on), neither once the end has passed or when it is a day or
  more away (a clock time has no day), any other value its text with its unit; else its
  detail. A time value never falls back to its detail (a timer read "of 20 minutes"). **The name
  never stands twice while the widget has something else to say** (#327): without any of these
  its first element speaks in words, a list or steps "1 of 3 done", a bar "60%" ("100%" only
  when it is full, "0%" only when it is empty; one over time: "until 18:12"), a toggle "On", a trend its latest value, a short code the code, a choice its
  options ("No / Yes"), a handoff "On your phone", a code to scan "Code to scan". Only a label
  alone repeats itself. **An agents' grid** says which grid it is (its project; "Agents" without
  a name) and what is going on in it, in the words and the order of the roster's states, the
  empty ones left out: **"1 asking, 1 failed, 2 done, 3 at work"**. The numbers are the whole
  grid's (`count`); it may hold more agents than the hub sends, and those not sent whose
  state is not known are "3 more", never guessed. Rarer states have their word too: "1 warning"
  before done, "1 notice" after it. Over 40 characters the calmest parts go. A grid of one says
  that agent's headline and time. Left and right step the pointer; **middle**, or a tap on the hero or the pointed icon,
  **brings it back** full screen and the shelf closes. The pointer stays on its item when the
  shelf changes (a hidden widget reports): it goes by the item's id, to the first item if its own
  is gone, and a middle press already under way then brings nothing back. **Ways out without
  choosing:** a press past the roster's ends, holding middle (the tiles open and the shelf
  closes), 60 s after the last press or step on it, or nothing left on the shelf. **Nothing orange
  waits out of sight:** while the shelf is open the most urgent open question (or approval) peeks
  over it, whether it came before or after the shelf opened; the shelf keeps its bar and its
  choice under the peek, and a tap on the peek looks at the question. **The scene is shared:**
  opened on one device, the shelf is open on all of the owner's devices, and a press on any
  closes it. The hub composes it (`os:shelf`), so the device draws it as any grid
  ([ADR 0017](../adr/0017-the-shelf-put-away-and-bring-back.md#the-shelf-screen-task-3-252)).

![The hint; the ladder at 0.55, 1.2 and 1.59 s (the word "Hide"; from 0.8 s the ring's second run
with the shelf's glyph, the shelf at 1.6 s); the shelf with one widget and with eight, the caption
at the top; the pointer stepped to the timer ("until 10:20"); the timer chosen, back full screen;
an even split held at 0.55 and 0.79 s (the mark with "Shelf"; the shelf at 0.8 s); a question
peeking over the open shelf](builds/shelf-screen.png)

![What a widget says on the shelf, before (rows 1 and 3) and since #327 (rows 2 and 4): a grid with
every state, one all at work, one that holds more agents than were sent, a grid of one; a list, a
bar, an elapsed time, a toggle](builds/shelf-says.png)

### The shrimp overlay (talking)

Round 5's "Stage" (O3, [round 5, grid and overlay](rounds/round-5-grid-overlay.md#decided),
boards `R5dStage`, `R5dTalkFlow`, `R5dTalk`), **built basic in #118**; a design round follows
after a few days of use. (That round is round 8, [round-8-overlay.md](rounds/round-8-overlay.md),
decided on 2026-12-12; its build, epic #101, folds it in below part by part: the replies, #200; listening, #201; approvals, #202; errors, #203.) Its own category: not a widget and not a way for one to arrive, but a
layer the OS draws over everything in the widget UI (asks included) from the hub's `talk` state.
The core (`shrimp_core::overlay`) and the simulator (`sim/overlay.ts`, `Overlay.tsx`) draw it
from the same numbers (`metrics.Overlay`, the glyphs `assistant`, `talkTail` and `mic`).

- **The stage:** the scene underneath keeps playing, **dimmed to half** (every colour at 0.5: a
  second palette, opaque, no blending). While the overlay shows, a change of the scene underneath
  is a **cut** (no move: the C6 cannot afford one under the overlay), changes close together in
  one; moves come back once the shrimp has sunk. So a widget the shrimp puts up while it answers
  appears behind the bubble at once (the first spoken playtest asked for this: it confirms what
  the reply says). The
  assistant's orange shrimp (112) rises from the bottom edge in 640 ms and sits 36 below it (47
  of it above the edge: 12 lower than first drawn); its eye is wider while it listens.
- **The bubble:** warm white with a 3-unit black ring, centred, its bottom edge 72 above the
  screen's, so a conversation is one bubble whose content changes; it shows once the shrimp is
  up. Listening: a **microphone** (the glyph `mic`, 30, black, in the middle) until the first
  speech, then the level of the voice (the waves; flat dots in a pause, never the microphone
  again in that listen; the playtest: "a microphone first that transitions to the waves when you
  start speaking"). **The waves grow out of the microphone** (`R8Listen`, M2): three steps of
  80 ms, the middle pair at 16, then the next ring at 10, then the outer ring at 6 (`grow`), then
  the live level; no easing. **Nothing heard** (H2): with no speech the microphone turns `pale`
  at 6 s and the bubble sinks at 8 s, without a word; when a sentence was sent and no words were
  found the hub says "I didn't catch that." as a reply that awaits, once, and listens again.
  Thinking: three dots, one lifting
  2 and turning black every 300 ms, then a beat with none; after the hub's cap cut the listen,
  one dim line under them, **"Stopped at 30 s"** (15 / 600, `dimOnWhite`), for as long as it
  thinks. A reply, an approval's question or an
  error: the text, with a **tail** down to the shrimp (only when the shrimp speaks). **A reply
  with no text is the nod** (`R8Done`, N1): a check (`markCheck`, 34) in the dots' box (46 × 24),
  no tail, for 1.2 s; left and right send it away, middle does nothing. The scene underneath
  stays as it is (the widget the reply made is already there).
- **Text:** 17 / 600 (line 21), up to three lines in 176 units; longer, **15 (the floor, line
  19), up to four lines**; longer still, **parts of three lines at 17** (design round 8's F2),
  at most three: a part ends where a sentence ends when the rest still fits the parts that are
  left, else it holds as many words as its lines take; a last part that cannot hold the rest ends
  in " …". Each part shows once (they never start again). The bubble keeps the size of its
  largest part, so its bottom edge and the bar never move; the text sits at its top.
- **Time on screen** (`R8Reply`): **1 s + 70 ms a character, at least 2 s**, each part its own
  (German or English, the rule counts characters; an error the same, at least 3 s). A reply shows it as **the bar**: 4 high
  (radius 2), 8 under the text, as wide as the text (at least 60), track `trackOnWhite`, fill
  black, filling in steps of 100 ms. A reply in parts has **one segment a part** (4 apart; P2:
  the earlier full, the one on show filling, the later empty; no "2/3": three segments are
  counted at a glance). After the last part a reply that ends closes; one that awaits waits for
  the hub (which turns it to listening). **A reply that awaits** (W2) ends its bar in the small
  microphone (`mic`, 14, `micSmall`): the row is 14 high, the bar centred in it and 7 short of
  the microphone; when the bar is full the microphone opens. It is one bubble: the reply tool
  refuses an awaiting text over 85 characters.
- **Hold to pause:** a finger resting on the glass holds the bubble (from the moment it lands;
  a tap still acts on release), and so does the middle button (press again: it goes on). Let
  go, the bar runs on with at least 1 s left. Nothing marks the pause (a mark would make the
  layout jump): the bar stands still. A held bubble runs on by itself after 30 s.
- **Icons in a bubble** sit centred between the bubble's top edge and the bar's top (its bottom
  edge when it has no bar): one rule for the microphone, the warning mark and the rest.
- **An approval:** **No** (outlined) under the left button and **Yes** (filled) under the right,
  pills of 56 × 28 at the top edge (centred at 60 and 180, 6 from the top). Since round 8
  (`R8Approve`, S2) the bubble that asks is **orange** (the "needs you" surface; its tail too),
  the text black, and it leads with **who asks**: "Gmail · send mail" (the server or connection
  and the tool in plain words; the harness's own tools as "Assistant · bash", the hub's as
  "Hub · …") at 15 / 600 in `orangeHalf`, 4, then the question at 17 on two lines. **The
  header names the tool the call runs:** its words come from the tool's own name (separators
  to spaces, lower case), never from a title or a description the server or a model chose, so
  a server that calls `send_message` "Read inbox" still shows "send message". A tool the hub
  does not know keeps the name "Assistant". **"Hub" and "Assistant" are reserved** for the
  hub's and the assistant's own questions: a server whose name reads so (any case) is marked
  as one, "server hub · install app" (the second review of round 8). A server whose name
  starts with `claude_ai_` keeps its raw name, "claude_ai_Gmail": the hub cannot tell the
  account's connector from a project's own server of the same name. Each part of the header fits 176: the shorter whole when it takes
  at most half, else each to half; the server is cut at its end, the tool **in the middle**
  (both its ends stay, as a command's). **Nothing the hub put into an approval is out of
  reach:** a question longer than two lines shows its **head and its tail** (the start, then
  … and the longest end that fits, from a word's start: "Run curl and more?", "…rm -rf
  ~/projects"), and the whole of it is in the detail. **Yes waits for what was cut** (the second
  review of round 8: the words a Yes rests on belong on the screen that asks for it): a
  question the bubble cut has a bar under it, one segment for the bubble (full) and one for
  each page of the detail, filled as each page is shown; the middle pill (more) is the way
  there. Yes is off (as for a question in parts) until the detail's last page has been on
  show; No answers always. Nothing cut, no bar, and Yes answers as before. Where a count of a turn's approvals would go
  (round 8's I1, not built) is before that header. **The detail:** when the hub has labelled
  lines (or the bubble had to cut the question), a third, quiet pill (40 × 28 at x 120, black,
  a 2-unit border in `off`, three dots in `dim`) sits under the middle button; the middle
  button or a tap on the bubble opens the detail: lines of 15, the label in `orangeHalf` (cut
  to half the width), 8, the value in black, all of it as the device received it, wrapped
  onto as many rows as it needs; then the cut question, whole. (The hub bounds what it sends:
  a value at 200 characters, a command at 600 keeping both ends, and at most 8 lines, the
  eighth "N more" when there are more; the phone and the CLI show the same question with
  every line.) Four rows make a page; when there is more than one the
  bar's segments count them, and the middle button (or the tap) turns to the next. On the last
  page the pill turns to a back arrow (`holdBack`); again: back. Yes and No answer from either
  view. **Got it:** the chosen pill fills with a check (the other goes `off`) for 400 ms over
  the thinking dots, and **no press acts** while it shows (a second left press would cancel
  the turn). **The question guard** (`QuestionGuard`, round 8's review): a question takes an
  answer only from an input that **began** (the button went down, the finger landed) once it
  had been on screen 400 ms: after the shrimp is up when it opens the overlay, from the moment
  it cut in when it follows another. A new question is one with another id, other words, or
  one that follows anything but a question (a hub that names no id included). The hub keeps a
  backstop: a device's Yes or No that arrives sooner than the rise and 400 ms after the
  question was sent to that device is refused and logged, and the question shows there again
  (the phone app and the CLI are not devices: their answers are not held back). A press or a touch that began before does nothing, even
  when it is let go later; an input whose start is unknown answers nothing. The middle button
  (more) is no answer and works at once. A second button going down while one is held cancels
  the first if nothing has acted yet (so a stray press never becomes an answer). **One rhythm**
  (I2): the turn's next question cuts into the bubble that is up (the shrimp does not sink
  between them). An approval is Yes or No for this call only: no "always allow" is offered (I3),
  nothing answers for you (I4, I5); the brain is handed the time so it never asks to run a
  command for it (I6).
  **A question longer
  than one bubble** (laid out like a reply: parts of three lines of 17) turns its parts by
  itself, each its time on screen and then from the first again, the bar's segments counting
  them; the middle button (or a tap on the bubble) turns to the next at once when there is no
  detail. **Yes is off**
  (black, its border and label in `dimOnWhite`) and answers nothing until the last part has been
  on show; No answers always. (The review of round 8: a hub without round 8's header sends the
  whole question as the bubble's text, and its end is what the Yes rests on.) Past three parts
  the last ends in …; the whole question is then in the detail, and Yes waits for that too.
- **Who holds the screen, and when the overlay is covered** (one order, written once in
  `shrimp_core::screen`; the lab's `sim/screen.ts` follows by vectors): safe mode, an update
  under way ("Updating", "Restarting"), an overlay approval, the trust question, "Your hub
  is older" and "Downgrade?" (each gives way to what ranks above it, unanswered, and comes back
  once the overlay closes), the rest of the overlay, the widgets. The device's own screens (the splash's cards, pairing, the control centre and its
  questions, the hold's screens, a preview, a dark panel) also cover the overlay while they
  show: they are the person's, and close by themselves. **While it is covered nothing listens
  and nothing reaches it:** a listen ends (`dismiss`), none starts (the double press, a reply
  that awaits; the listen after a link drop waits, and lapses unless "I'm back" is seen within
  10 s of the link's return: then it waits for a press), no audio goes out, no press or touch
  answers (nor one begun under the cover and let go after), a reply's bar waits and runs at least 1 s more when it shows again, and a question's
  guard and its parts count from when it is seen (after a dark panel, from the end of the fade
  up, as the control centre's questions do). An approval that arrives under safe mode or an update
  under way cannot be seen: the shrimp tells the hub (`unshown`), which points the person to
  the phone app or the CLI; the approval keeps its time.
- **An error** (`R8Errors`, E2 and E3's eye): the shrimp's short sentence (what happened, then
  what to do; no codes, no "error"), led by the system's **warning mark** (`badgeWarning`, 20,
  white ring, black triangle, white "!"; 8 before the words, which wrap in 146), the bar under
  it across the bubble's content, and the shrimp's eye a **cross** (two strokes of 4, 3.2 wide).
  No red, no orange. It stays its words' time (the reply rule, at least 3 s) and goes by itself,
  saying nothing; left and right close it, the middle button listens again at once (not where
  listening cannot help: a refused listen, voice not set up, the link still down). Where the fix
  is elsewhere a dim line under the words says where (15, `dimOnWhite`, 4 below): voice not set
  up names `openshrimp voice setup`. The texts (the hub's, and the device's own for the link):

  | What happened                           | The bubble says                           | Then                                   |
  | --------------------------------------- | ----------------------------------------- | -------------------------------------- |
  | the link dropped, listening or thinking | I lost the connection. One moment.        | waits up to 10 s, no bar               |
  | the link is back in time (own press)    | I'm back. Say it again?                   | a reply that awaits; listens by itself |
  | the link stays down                     | Still no connection. Try again later.     | its time with the bar, then closes     |
  | voice is not set up                     | Voice isn't set up yet. (and where)       | closes                                 |
  | voice failed this once                  | I couldn't hear you just now. Try again?  | closes; middle listens                 |
  | sent, but no words in it                | I didn't catch that.                      | a reply that awaits: listens again     |
  | what was said is too long (over 3,000)  | That was too long for me. Try it shorter? | closes; middle listens                 |
  | the brain failed or timed out           | My brain didn't answer. Try again?        | closes; middle listens                 |
  | the cap cut the sentence                | (the dots) Stopped at 30 s                | thinks on                              |

  **The link drop in two steps:** the device shows "I lost the connection. One moment." and
  waits (its buttons close it, nothing more). When the hub comes back within 10 s and has
  nothing going on, the device itself says "I'm back. Say it again?" as a reply that awaits,
  and at its end opens its microphone (left closes it and tells the hub nothing); when the hub
  has something on, that shows instead. After 10 s it says "Still no connection. Try again
  later." and goes. **The microphone that opens by itself is bounded** (the review of round 8):
  - **Who:** only the device whose own press started the listen (the double press, the middle
    button) or ended it and sent the sentence. A device that only showed the exchange (another
    device's listen or sentence, a typed one) shows the first step and, when the link is back,
    lets it go: no microphone nobody here pressed for.
  - **When:** only if the link dropped while that listen was on, or after the person sent it and
    before the hub answered anything (a reply, a question, an error spends the press); and only
    when the link is back within the 10 s wait.
  - **Once:** at most one automatic listen per press of the person. The automatic listen arms
    nothing (nor does the device's own 35 s cap ending it), so a link that drops again ends in
    words only, however often it flaps; the person's next press arms it again.
  - **Where the audio goes:** the automatic listen is an ordinary `listen-start` on the new link,
    to the hub that just welcomed the device, and streams only while the overlay shows it
    listening, as any listen. Nothing from before the drop is kept or sent again (what was said
    is gone, and the bubble says so by asking).

- **Buttons while it is open** (they never reach the scene; a hold means nothing there):

  | The overlay               | Left          | Middle                                   | Right                                     |
  | ------------------------- | ------------- | ---------------------------------------- | ----------------------------------------- |
  | listens                   | dismisses     | sends (`listen-end`)                     | —                                         |
  | thinks                    | dismisses     | —                                        | —                                         |
  | shows a reply that ends   | sends it away | holds it (again: on)                     | the next part; on the last, sends it away |
  | shows a reply that awaits | dismisses     | listens now                              | —                                         |
  | asks for approval         | No            | more / back (detail), else the next part | Yes (once every part has shown)           |
  | shows an error            | closes        | listens again                            | closes                                    |

  Touch while a reply that ends shows: a tap turns to the next part (on the last it sends it
  away), a flick down sends it away; a finger that rests holds it (above).

  After the spoken playtest: a middle press within 500 ms of this device's listen opening is the
  second press of a double press (the person's habit to talk) and does nothing, so a double press
  on a reply that awaits listens instead of sending an empty listen; and on a listening this
  device only shows (another device's, or the hub's after the link came back) the middle press
  listens here, as the double press does: it never sends a listen nothing was recorded for.

- **Opening:** a double press of the middle button (the second press within 250 ms of the first
  one's release) opens it listening as the second press goes down; every single middle press
  acts 250 ms later where a double press means something (the hub's scene on screen, the link
  up). In the tiles, on a dark screen and while the overlay is open a press acts at once.
- **Listening again:** when a reply that awaits turns to listening (the hub's, after its
  message's time), the device the exchange belongs to (it opened it or sent the last sentence)
  opens its microphone by itself, as after the double press (the microphone again, the same 8 s).
- **The microphone closes:** after 30 s of listening (the hub's cap) the overlay shows the dots
  at once, as after the middle press, so nobody talks on into a closed microphone, with
  "Stopped at 30 s" under them (above). **The cap coming** (`R8Listen`, C1): from 25 s a bar
  fills under the waves, full at 30 s: the same bar as a reply's (4 high, 8 under the level, its
  width), so the bubble grows by 12 while it shows; the waves stay black and keep following the
  voice. It steps every 100 ms. (Built first as the bars going pale one by one; round 8 chose
  the bar, the overlay's one word for time.) When the link
  drops while it listens or thinks, the link drop's two steps follow (above); anything else just
  closes.
- **Timing:** a listening overlay turns its microphone pale at 6 s and closes after 8 s without
  speech (on the device that opened it);
  an error and a reply by their time on screen (above), on the device's own clock: it
  tells the hub (`shown`, `hold`; packages/protocol, "The reply's clock"), whose own timer stays
  as the backstop (and the timing for firmware before round 8: 4 s, a longer one a message's
  time of 4 s + 1.5 s a further line).
- **Open, for the design round:** the right button while it listens or thinks; sending after a
  pause; the level without a microphone; the dim at half on the AMOLED; moves under the overlay
  on a faster board (the S3; the C6 cuts).

### Motion

Lifted from the motion boards (`R2Motion`, `R3Motion`, `R4Motion`), machine-readable as
`motion` in [`tokens.json`](../../packages/schema/tokens.json); the lab's simulator plays it
(`packages/lab/src/sim/frame.ts`) and the Rust core will follow the same code.

| Token               | Value                         | From                                                  |
| ------------------- | ----------------------------- | ----------------------------------------------------- |
| easing              | cubic-bezier(0.65, 0, 0.2, 1) | every motion board: a slow start, a long soft landing |
| durations.move      | 960 ms                        | R2Motion (6 % of its 16 s loop)                       |
| durations.accordion | 1080 ms                       | R3Motion (6 % of 18 s): into, out of, within one      |
| durations.surface   | 800 ms                        | R4Motion's segment colours                            |
| durations.content   | 640 ms                        | R4Motion's step texts                                 |

How a scene becomes the next (panes matched by widget id):

- Panes move and resize between their two places, and their content moves with them by the
  **content motion** below (pane rectangles and content share one easing and one duration).
- A peek rises from its edge at its own length and settles by moving into its pane of the
  split over the shrinking focus pane; a peek that leaves sinks back. A pane that grows to focus
  keeps its surface; the others shrink into the edges they are nearest.
- A pane that arrives grows from zero length where it will sit (after the pane before it); one
  that leaves shrinks to zero where it would sit. The first one on an empty screen grows from
  the bottom edge, the last one shrinks into it. Their content fades with their length, so text
  is never seen squashed. _Proposed._
- A surface change cross-fades the colours (over `durations.surface`, inside the move).
- Changing the stack axis (a horizontal stack folding into the vertical accordion) cross-fades
  the two scenes: there is no clean tiling in between. _Proposed._
- A new scene during a transition starts from wherever the panes are drawn (and the content
  from what it showed, see below).
- Reduced motion (`prefers-reduced-motion`): cuts, no movement or fades.
- Pane separators are black (`paneGapColor`), not the boards' track grey: two working panes
  are both track grey and would merge into one block. _Proposed._ Black still separates every
  pair of neighbours, since calm panes alternate.
- "The accordion opens pane by pane" is R3Motion's sequence (each pane opens in turn, by the
  buttons); the panes of one transition move together, not staggered.

#### Content motion: what moves, what scales, what fades

**Decided: morph.** The user played the three ways in the simulator and chose morph ("it looks
much nicer and smoother"), and the C6 spike (#22) confirmed it on the panel: scaling text
bilinearly from the nearest larger baked size holds 30 fps, and the scaling methods were hard to
tell apart on the device. The rules:

- **What persists moves and scales.** The two end layouts are display lists, and a draw with
  the same **key** in both (the byline's icon, badge and time, the name, the headline, the value
  with its unit, the bar's track and fill, a list row) is one thing in two places:
  - it moves and resizes from its old box to its new one on the pane's eased progress, so it
    lands with the pane; colours mix (sRGB) where they differ (on the surface's clock);
  - **text scales:** the line's anchor (its aligned side, the middle of its first line) travels
    in a straight line and the glyphs scale with the line's width, so the size changes
    continuously and monotonically; the glyphs come from the old layout's run until halfway,
    then from the new one's, both scaled to the same box (the switch does not show); the
    tracking moves between the two ends' too, so a headline that changes from the small style
    (−0.01 em) to the large one (−0.03 em) keeps one glyph size across the switch.
- **What changes cross-fades in place.** A text that **reads differently** at the two ends (a
  short form, another string, other line breaks, an ellipsis elsewhere) cross-fades inside that
  moving box, both versions at the same in-between size: two texts that mostly agree ("12 files
  changed · tests…" and "… · tes…") swap quickly around the middle, so shared glyphs neither dim
  nor thicken; two that differ take turns (out over the first 55 %, in over the last 55 %), so
  they never read as a double image. Surfaces cross-fade.
- **What exists at one end fades:** out over the first 55 % or in over the last 55 %, at its own
  end layout centred in the moving pane.
- **Which transitions:** every pane in both scenes (split, stack resizes, peek settling, focus
  opening and closing, accordion). A pane arriving or leaving keeps one layout (its end's,
  with its end's corners) and fades with its length; a peek rising or sinking slides at its own
  size. The axis change stays a cross-fade of the two scenes.
- **A content update in a pane that does not move** (Working → Done) runs the same
  interpolation at one size over `durations.content`: what did not change (the label, a shrimp
  in the same state) stays put and crisp, what changed cross-fades in place, and a value whose
  text changes keeps its aligned side (a row's right edge). A new surface alone moves the
  colours on the surface's clock. It never cuts (except with reduced motion). When the update
  comes with a move (an ask that opens its pane), the move carries it.
- **Content is laid out for its end, never for the moving rectangle.** A layout depends on the
  pane's corners (content in a pane rounded at one end only sits 6 units away from it), so
  each end is laid out with the corners of its pane at rest. A focus pane a fraction short of
  the screen while it leaves is still laid out as the focus pane, not as a strip rounded at the
  top (that was a 6-unit jump two frames into every focus widget arriving or leaving).
- **A new scene mid-move** starts from what is on screen: the panes from where they are drawn,
  the content from what each pane drew at that moment (its items, a snapshot), morphing on to
  the new end. The pane colour starts from its mix. Touch targets travel with their elements
  (a button both ends have moves with it; one only an end has is there while that end shows
  more), so a pane can be touched all through its move. **An option answers only at rest**: once
  its pane has been still for 0.4 s (`metrics.Touch.liveMs`), so nothing is answered under a
  finger that was aiming at something else ([Touch](#touch)).
- **At rest** nothing changes: every pane draws exactly its layout (checked pixel for pixel),
  and the first and last frames of every move are one frame of eased motion away from rest
  (`packages/lab/src/sim/transitions.test.ts` checks every transition of every scenario).
- Known limits: elements whose paths cross (an ask's question moving from beside the icon to
  under the byline) overlap for a few frames; the shrimp at full screen (56, its regular cut) and
  at 22 (its heavier cut) are two glyphs, so the icon cross-fades between an outcome and a split
  instead of scaling; a text that changes travels with its box (a strip's headline at the right
  becomes the headline under the byline). A content update that interrupts another content update (not a move) still restarts
  from the spec before; a snapshot reaches back one interrupted move, older ones start from
  their layout.

The simulator keeps the two other ways under **Debug**, only to compare: **Snap** (the content
lays out at one of the pane's two end sizes, switching once at a step threshold: a visible jump)
and **Cross-fade** (the old layout fades out over the first 55 % of the move, the new one in over
the last 55 %, each centred in the moving pane; mid-move the pane is nearly empty).

#### How the device does this

The morph is data, so the Rust core can follow `packages/lab/src/render/interpolate.ts` line by
line: per frame and pane, lay out the two ends (cached: they only change with the widget or the
end sizes), match draws by key, and emit a flat list of items: a rectangle, a glyph box, or a
text run with its position, **a scale and an origin**, and an opacity.

- **Fonts:** the device bakes Space Grotesk at the sizes the type scale uses. In motion a text
  item draws from the nearest larger baked size, scaled down bilinearly to the item's size into
  the band (the C6 spike, #22: 30 fps; nearest and bilinear were hard to tell apart on the
  panel). At rest every scale is 1, so the crisp baked size is what shows; the last frame of a
  move is the rest frame.
- **Opacity:** a fade is alpha over the pane's surface; colours mix in sRGB (RGB565 on the
  panel). Text that cross-fades draws twice for those frames only.
- **Cost:** the C6 spike measured a full 480 × 480 redraw at 24 ms (about 9 ms of it rendering,
  the rest getting the pixels to the panel) and a text line at 2.5 ms. A morph frame draws about
  the items of a rest frame plus the few that fade, and a scaled glyph costs about what a baked
  one does (one lookup per pixel), so the budget is the redraw itself: a move that touches the
  whole screen fits 30 fps on those numbers only just (24 of 33 ms). Where it does not, the
  device draws every second frame of the same timeline (positions come from time, not frame
  count, so it stays smooth, only coarser), or redraws only the panes in motion. To be measured
  on the S3.
- **Fades** (55 %, the quick swap of texts that mostly agree) are lab constants for now; they
  become `motion` tokens when the Rust core takes them over.
- **A new scene mid-move:** the device keeps what it drew last (the items of each pane) as the
  old end of the next move, as the lab does (`ContentLayer.start` in `packages/lab/src/sim/`).

### Buttons

The device has three physical buttons on its **top edge**, left to right: **left**, **middle**,
**right** (the simulator draws them the same way). One rule runs through every layout: **left
means up** (the pane above, the previous widget, the first option), **right means down** (the
pane below, the next widget, the second option). The reducer calls them `top` and `bottom`; they
are names for the directions, left = `top`, right = `bottom`.

| Button           | Stack or accordion                                                                                                                                                                                                                   | Focus                                                                                                                                  | While a peek rises       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| left (`top`)     | open the pane above (nothing open: the last one); past the first, back to equal panes (an accordion stops at the first, it always keeps one open)                                                                                    | previous widget full screen                                                                                                            | settle it into the split |
| right (`bottom`) | open the pane below (nothing open: the first one); past the last, back to equal panes (an accordion stops at the last)                                                                                                               | next widget full screen                                                                                                                | settle it into the split |
| middle           | focus the open pane full screen (nothing open: the most urgent one)                                                                                                                                                                  | back to the stack, it open; on a grid of more than three items: opens the pointed item, again back to the grid ([Entities](#entities)) | look at it (focus)       |
| long left        | on the widget you look at: an unanswered ask's first option (at 0.8 s); anything else is put away when you let go after 0.8 s: "Dismiss" on what is finished, "Hide" on what is alive ([the shelf](#the-shelf-and-its-hint-round-9)) | the same                                                                                                                               | the same, on the peek    |
| long right       | on the widget you look at: an unanswered ask's second option; otherwise nothing                                                                                                                                                      | the same                                                                                                                               | the same, on the peek    |
| long middle      | the device's own: the control centre at 0.8 s, then power off (never sent to the hub)                                                                                                                                                | the same                                                                                                                               | the same                 |
| double middle    | opens the shrimp overlay, listening ([below](#the-shrimp-overlay-talking), `R5dTalk`); a single middle press waits 250 ms for it                                                                                                     | the same                                                                                                                               | the same                 |

**From an even split one button steps through everything** (the user's rule, 2026-12-11): right
opens the first pane and every further right press the next one, until past the last the panes
are equal again; left the other way round, from the last pane up. #60 (2026-12-08) had each
button open the pane at its own end, so its next press was already past that end: each button
only toggled one pane and the even split, and nobody could step through the widgets with one
button.

**One clock for every press** (#69, `control-centre.md`): under 0.3 s a press is short and fires
on release; from 0.3 s a hold shows a mark under the held button and a release does nothing; left
and right act at **0.8 s** while still down, where a hold answers (a question's option, the
device's own questions); putting away (left, round 9) is armed at 0.8 s and acts when you let go,
the first step of a ladder: held on, the ring runs again and the shelf opens at 1.6 s (#252; where
nothing is looked at, at 0.8 s). On a living widget the first step is new (to be judged in daily
use): a slow left press there no longer navigates or steps a grid's pointer, and from 0.8 s it
hides. The middle button opens
the control centre at 0.8 s (`tune hold_tiles`, #94: 1 s was "a bit long"), says "Keep holding to
power off" at twice that (1.6 s), shows "Off" from three quarters of the power chip's hold time
(4.5 s of 6, at least 1.2 s before the power-off, so it reads: #94) and powers off just before the
power chip would. Where a hold means nothing (right on what is not a question, left on an even
split or in the tiles, left on a living widget for a hub older than the shelf) nothing shows and
the release is a short press however long it took (left on an even split holds only with
something on the shelf). The middle hold's mark shows the app icon when it opens the control centre and a back
arrow (`holdBack`) when it began in the control centre and so closes it (#94: "maybe there we
could have a different icon then. Like a back icon"). The tiles show the time at the top left
(`HH:MM`, from the hub's `utcOffset` in `welcome`) and **the device's name** dim at the right (as
the hub knows it, `welcome`'s `name`; "ShrimpOS" before a hub has named it; round 7). **"This
shrimp"**, behind the hub tile, names the device as its headline, its hub, key and version, with
two buttons answered like an ask's: **Back** and **Forget** (a tap, or a hold of left or right;
a short middle is Back). Forget asks first, the OS's own question on orange, "Forget <hub>?"
(Cancel, Forget), and forgets only the device's side; on a shrimp that is not paired the second
button reads **Pair**. **The tiles are** Sleep, Battery, Brightness, **Clear**, Hub and Power off
(design round 9, point 3; #255): Clear took the place of Speed, which is set over USB
(`tune speed`) until the phone's page for this shrimp can set it. Clear puts everything away at
once, as "clear the screen" does by voice: what is finished is dismissed, what is alive is hidden
(it runs on and comes back), an open question or a ringing timer is spared; the overlay and the
device's own screens are not touched. Its tile carries the number of widgets on screen (those
waiting for room included, since Clear takes them too) and the line under the tiles how many it
takes ("Clear · 5 of 6"); a press clears and closes the tiles, no "are you sure". With nothing to
clear (or a hub too old to say) the tile is muted, the line reads "nothing to clear" and a press
does nothing. The scene is shared today, so **Clear on one shrimp clears every shrimp's
screen** ([the tile lit, "5 of 6", and muted, as the core draws them](builds/clear-tile.png)).
The control centre's rules and boards:
[control-centre.md](rounds/control-centre.md#decided-and-built), round 7's
[`R7Pair`](rounds/png/R7Pair.png), round 9's [`R9Clear`](rounds/png/R9Clear.png).

**Short presses always navigate. Answering is a long press** on the widget you look at: the
focused widget, the open pane of a stack, or the peek; in an even split (nothing open) the only
unanswered ask on screen, if there is exactly one. While left or right is held on an ask, the
option it picks fills from the held button's side and the other dims; at 0.8 s it is chosen and
shows "got it". The first option is the left one on screen, so the left button takes it. On
anything else left puts away (round 9, #251): from 0.3 s the time at the right of its byline
gives its place to the hold's word, **"Dismiss"** on what is finished (15, weight 600, the text
colour; it said "Seen" until round 7, when seeing became quiet and by itself) or **"Hide"** on
what is alive, the mark shows the check or the arrow down, and letting go after 0.8 s dismisses
or hides it (before #251 a notice left at 0.8 s while held: now every widget acts the same way).

Asks are never put away with a button (answer them). Touching a choice on a peeking widget
settles the peek.

**The buttons answer on the device itself** (touch or not): the C6 board decides from the scene
whether a hold means something (the looked-at pane holds an unanswered Choice whose buttons
show, or it is a notice), shows the hold at once, and at 0.8 s chooses the option itself ("got
it") and sends `choose`; to put away it sends `dismiss` for the widget when the button goes up
after 0.8 s, if the widget would still go the same way (before #251, the long `top` at 0.8 s for
a notice; the hub's OS still dismisses the notice you look at on that, for older firmware). Long
middle stays on the device. _From the C6 firmware (#69); replaces the rule of #35 that a short left /
right answered a lone ask._ On the C6 the buttons are, left to right on the top edge, BOOT, PWR,
KEY.

**A dimmed or dark screen** (the device dims after a while without a press or news, then turns
off): the first press only wakes it and does nothing else; a widget that wants more attention
than before wakes it too: it becomes a notice or starts asking (also a done agent that asks), or
it asks something new; the same state again does not. The middle button's hold counts on from a dark screen (the control centre at 0.8 s). _From the C6 firmware (#58, #69)._ The first touch
on a dimmed or dark screen only wakes it too; a screen put to sleep by the control centre's
Sleep tile wakes only on a button (that is how the glass is wiped), and its touch panel sleeps
([Touch](#touch)).

**A pane you opened stays yours.** The OS folds back only what it opened itself: a pane opened
or focused with the buttons (or a tap) stays when the ask that came along is answered or goes,
until you move it again. There is no visual cue for this yet.

### Touch

Round 7's **B · direct, as flicks** (the user's pick on #105, 2026-12-10;
[round 7](https://github.com/FreshlyBrewedCode/openshrimp/pull/133),
`rounds/round-7-touch-splash-pairing.md` and the boards `R7TouchRules`, `R7TouchTargets`,
`R7TouchOptions` there), built in #145. **Touch the thing, flick the stack:** every gesture is a press
the OS already has, so the reducer and the buttons do not change; nothing follows the finger and
nothing is drawn for touch (no handle, no chevrons, no scroll bar: black when calm applied to
chrome). What touch does show is the answer to a touch: the option fills on touch-down, the ring
lands on the tile, the dots come up after a flick. The core (`shrimp_core::touch`) and the
simulator (`sim/touch.ts`) follow the same numbers (`metrics.Touch`) and the same gesture traces
(`packages/schema/touch-gestures.json`).

| Gesture                        | Does                                                                                                                                                          | The same on the buttons                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| tap a pane, a strip, a peek    | opens it; on the open pane, full screen; at full screen, back to the stack                                                                                    | middle, on the thing you touch (`tap` event)     |
| tap an option, a pill          | answers, at once                                                                                                                                              | hold left or right; in the overlay a short press |
| tap a tile                     | presses it; the ring goes with the finger                                                                                                                     | left or right to it, then middle                 |
| tap a roster icon, "+N"        | points at it; on the pointed one, opens it; on the opened item, back                                                                                          | left or right to it, then middle                 |
| flick up / down                | the next / the previous widget, pane or agent of a grid                                                                                                       | right / left                                     |
| flick to the side              | puts away: dismisses what is finished, hides what is alive (new for living widgets, to be judged in daily use); a question, an agent opened from the grid: no | hold left ("Dismiss" or "Hide"), let go          |
| flick right from the left edge | opens the shelf, while something is on it; otherwise nothing (never puts away)                                                                                | hold left on (1.6 s; nothing looked at: 0.8 s)   |
| flick down from the top edge   | opens the tiles; a flick up closes them                                                                                                                       | hold middle                                      |
| flick down on the overlay      | the shrimp sinks                                                                                                                                              | left                                             |
| a hold, two fingers            | nothing                                                                                                                                                       | a hold on a button still means what it means     |

- **A tap** fires on release, if the finger moved under 12 units and was down under 0.5 s.
- **A flick is a decision, not a drag:** recognised the moment it has travelled 24 units within
  0.4 s, mostly straight (along its axis at least twice across it); then the move the OS already
  has plays. Between 12 and 24 units a touch is neither and nothing happens. Flicks are vertical
  because the stack, the dots and the motion are: up is next (right), down is previous (left);
  the dots show for 2 s after a flick, as after a press.
- **The left edge** (#252): a flick right that starts in the left 24 units (`shelfBand`, where
  the hint is) opens the shelf while something is on it, and otherwise does nothing: a swipe
  from the band never puts anything away (the hint also shows for widgets that only wait for
  room, and a flick there must not take away the pane under the finger). Elsewhere it puts away
  as any sideways flick. On the shelf a tap on the hero or on the pointed icon brings that widget
  back (as middle); a tap on another icon points at it.
- **The top edge:** a flick down that starts in the top 24 units (4 mm, where the buttons are)
  opens the tiles; lower it is the previous widget. To be tried on the panel: if the band is not
  found reliably, this one gesture goes and the hold stays.
- **A tap on an option answers without a hold**: a fingertip on the word can mean nothing else.
  On touch-down the option fills and the other dims (the hold's picture, at once); on release it
  is chosen and "got it" shows for a second; sliding off first answers nothing. An option is
  live only while its pane is at rest and has been for 0.4 s; panes that only navigate stay
  touchable through a move.
- **The overlay** takes every touch while it is up, as it takes every press: a pill answers (each
  from its half of the top band, 120 × 46), the bubble sends while the shrimp listens, a flick
  down dismisses, a tap anywhere sends away a reply that ends and closes an error. Opening it
  stays on the button (the double press: the microphone opens from a button you can feel).
- **The grid's roster** (#223; a grid alone full screen in its hero-and-roster form, where the
  buttons step the pointer): a tap on an icon points at its item (the nearest icon wins: each
  answers from its cell of 30 × 36, from half a row gap above the icon to half one below its
  bar); a tap on "+N" points at the first item without an icon. A tap on the place the bar is
  under opens the item, as middle does, and a tap anywhere on the opened item goes back to the
  grid. Like an option, the roster and the opened item take a tap only on a scene at rest for
  0.4 s; during a move (the grid growing into focus, the bar sliding) a tap there does nothing.
  A tap that opens while a middle press waits for its double-press window is that press: one
  toggle, not two. A tap on the hero is a tap on the pane, as before. Flicks step the pointer as left and
  right do, and page on at its ends. In a stack, a split or a column the grid is one pane, and a
  tap opens it. Pointing is the device's own, as the buttons' steps are: the hub never hears of
  it. The map of the hit areas and three taps: the build's `touch.png` (`cargo run -p
shrimp-render --bin grid`).
- **In the tiles:** a tap on a tile rings and presses it (each answers from its cell of 63 × 63);
  a tap on the battery's detail or "This shrimp" goes back to the tiles; on "Power off?" a tap on
  Cancel or Turn off answers; a flick up closes the control centre from any page.

**Accidents.** Touch has no hold: a contact that rests 0.5 s is a grip and is ignored altogether,
also when it moves or lifts later (picking the device up is a thumb that rests). Two contacts or
more (a palm, a cloth) are no gesture, and touch is ignored until 0.5 s after the last one lifts.
The first touch on a dimmed or dark screen only wakes it; asleep by the Sleep tile, only a button
wakes it. Only a tap on a target that acts does something you cannot take back; a flick only
navigates or puts away (what is finished for good, as before; what is alive only to the shelf),
so the worst a brush of the glass does is turn a page, lose a notice that was over, or hide
something that can be brought back. No flick ever ends a job (round 9).

**Buttons only:** power off (the long hold), opening the overlay to talk (the double press), and
waking a shrimp put to sleep by the Sleep tile. **Touch only:** nothing you need; a shrimp with a
dead touch panel works as before.

**Decided while building (#145), where the boards are silent** (the calmest reading of the table;
say if any is wrong):

- A tap on nothing (empty black, the device's own screens) does nothing; on "Pairing paused" a tap
  asks again, as a press does.
- A tap on an option that is not live yet does nothing at all (no answer, and no navigation
  instead: a tap on "Yes" never opens the pane).
- A flick during a move navigates as a press during a move does (the next move starts from where
  the panes are). A flick that starts on an option navigates: flicks never answer.
- A sideways flick acts on the widget under the finger: full screen the one in view, in a stack
  the pane it began on, a peek itself; a notice is dismissed, what is alive hidden (#251; a hub
  older than the shelf is sent only a notice), a question does nothing.
- A tap while a peek rises: on the peek it looks at it (as middle), on the pane under it settles
  the peek (as left and right). At full screen a tap anywhere but an option goes back to the
  stack; with one widget alone a tap does nothing.
- On the overlay: a flick down on an approval does nothing (left there is "No"; a flick never
  answers); a tap on a reply that awaits does nothing (listening again is the button's).
- The tiles: as above; other flicks there do nothing.
- While a button is held, during the power-off and over a panel preview, touches do nothing (a
  touch ends a preview, as a press does).

#### Touch targets

Two classes (`R7TouchTargets`): **a target that acts** (answers, presses) needs **44 × 44 units**
(7 mm, a fingertip) on its hit area, with at least 8 between the shapes; the hit area may be
larger than the picture, and two neighbours meet in the middle of their gap. **A target that
navigates** may be as low as **30 units at the full width**: a miss is the wrong pane, which shows
at once and costs one tap. Nothing is drawn larger for touch.

| Element                               | Drawn (units)    | On the panel  | Touch                                                                                                            |
| ------------------------------------- | ---------------- | ------------- | ---------------------------------------------------------------------------------------------------------------- |
| choice buttons, full                  | 85 × 46          | 13.7 × 7.4 mm | a target as drawn                                                                                                |
| choice buttons, opened pane and half  | 85 × 40          | 13.7 × 6.5 mm | hit area down into the padding to the pane's bottom (≥ 44), split in the middle                                  |
| choice buttons, a third               | 86 × 34, 8 apart | 13.9 × 5.5 mm | hit area: the pane's lower 44 (or more), split in the middle                                                     |
| a tile                                | 54, 9 apart      | 8.7 mm        | a target; cell 63 × 63                                                                                           |
| the overlay's pills                   | 56 × 28          | 9.1 × 4.5 mm  | hit area 120 × 46 each (half the top band)                                                                       |
| a pane, a quarter or more             | 240 × 58 and up  | 9.4 mm and up | navigates                                                                                                        |
| a strip, a peek                       | 240 × 30 to 34   | 4.9 to 5.5 mm | navigates only                                                                                                   |
| a roster icon, "+N" (the grid)        | 22, cell 30 × 36 | 4.9 × 5.8 mm  | navigates, the nearest icon wins (#223); to be tried (fallback: a tap on the roster steps on, `ROSTER_STEPS_ON`) |
| a list row, a toggle                  | rows of about 26 | 4.2 mm        | read-only at this density                                                                                        |
| position dots, badges, pips, the mark | 8, 12, 8 × 4, 30 | 1.3 to 4.9 mm | never a target                                                                                                   |

The numbers are `metrics.Touch` in `tokens.json`: `tapTravel` 12, `tapMs` 500, `flickTravel` 24,
`flickMs` 400, `straight` 2, `palmQuietMs` 500, `edgeBand` 24, `shelfBand` 24, `liveMs` 400, `target` 44,
`navigate` 30, `pillHitW` / `pillHitH` 120 / 46, `tileCell` 63.

#### Focused shared checklist

The [core](../agents/core.md#focused-checklist-in-the-core-365) gives a shared
List its own full-screen layout only on a link that negotiated row edits. The byline
keeps the name and shows the visible range. The four slots are fixed, including on a
short last page. A new list opens to the page with the first unfinished row, or the
last page when all are done. The orange ring can move to another page as checks
arrive. The page stays where the reader left it.

Each slot spans x = 30 to 210 and is 44 units high, starting at y = 48, 92, 136 or 180.
The dot sits on the slot's centre line. The words start at x = 56, step from 20 to 17
and can take two lines at 15. A long word can break across those lines, with an
ellipsis as the last resort. The dot and the words share one target. Neighbours meet
at the boundary, which belongs to the lower row. Empty slots have no row target.

- Flick up or press right for the next page, down or left for the previous one.
  As on a grid, stepping past either end goes to the hub. Middle and a tap on the
  byline leave focus as usual. Sideways, shelf and top-edge flicks keep their meanings.
- Tap a row to check it, or tap a completed row to reopen it. Only a fresh offer
  and a page at rest for 400 ms can take a tap. The marks always show what the hub
  last sent. On a conflict or failure a short message replaces just the byline.
- A split, a peek, an ordinary List and an older peer keep the usual read-only
  layout. A tap on a small pane still opens it. The [paired simulator](../agents/lab.md#paired-checklists-367)
  and [both boards](../agents/firmware.md#shared-checklists-369) use the focused layout.

Host renders show [rows 1–4](builds/checklist-first.png), [rows 5–8](builds/checklist-second.png),
[a completed list](builds/checklist-done.png), [a stale edit](builds/checklist-stale.png)
and [an unconfirmed save](builds/checklist-failed.png).

## What a pane says (round 5)

Every pane says, in this order of attention (`R5bSizes.png`):

1. **How urgent:** the surface (calm, working, notice, needs you).
2. **What kind of thing, and its state:** the **kind icon** with a **state badge**, always the
   first thing in the pane, at the same size and place from a half pane down to the strip.
3. **What is happening:** the **headline**, a phrase in plain words (at most 40 characters),
   or, for a widget that measures something, the **value** (a number, a time). The hero at every
   size.
4. **Whose it is:** the **name** (the Label; for an agent the project, one field, no branch),
   beside the icon.
5. **Since when:** the time (the root's `since`), at the right end of the byline.
6. **Detail:** one dim line, full screen only.

**A widget never writes a state word** ("Working", "Done"): the surface and the badge say it.
The validator refuses a Headline or Value that is only a state word.

### The byline

`[icon 22 + badge 12]  9  name (15, 600, text colour) … time (14, 500, dim)`, 22 high, drawn by
the OS from the root's `kind`, `mark` and `since` and the Label. It gives way in this order: the
time takes its short form (minutes: `2m 14s` → `2m`), the time drops, the name is cut with an
ellipsis. A ticking time reserves its widest form, in both forms.

### The kind icon and the badge

- **One size:** the kind icon is 22 units in the byline and in every row, on every surface
  (`metrics.Icon`). The **badge** is 12 units with a ring of the surface colour (its glyph
  carries the ring: a 48 core in a 60 view box), overhanging the icon's box by 4 to the right
  and, by pane size, 3 below at full and half, 1 at a third, 0 at a quarter and in a strip
  (`metrics.Badge`; lifted in the small panes from the boards' 4 after the user's review: "the
  badge icon is a bit too far down" there).
- **The full-screen outcome** takes the large icon: 56 with a 25 badge (below).
- **Colours:** icon and badge are the text colour, the mark cut in the surface colour. The cross
  is the accent (orange with a black cross; on orange black with an orange cross), and with a
  cross the icon is drawn in the dim colour (it did not make it). The info is a ring. Opaque.
- **Kinds** (`glyphs.json`, `kind*`; one style: solid shapes on a 24 grid, details cut out in the
  surface colour, the weight of the shrimp; `R5bIcons.png`):

  | Kind       | Icon                                                                | For                             |
  | ---------- | ------------------------------------------------------------------- | ------------------------------- |
  | `agent`    | the shrimp (its heavier cut below 40 units, the regular above)      | any coding agent; the hero icon |
  | `timer`    | a stopwatch                                                         | timers, stopwatches             |
  | `reminder` | a bell                                                              | reminders, alarms               |
  | `mail`     | an envelope                                                         | mail, inboxes                   |
  | `battery`  | a battery (round 5's `device`, renamed: "it just reads as battery") | batteries, power                |
  | `device`   | the device: a rounded screen with three buttons on its top edge     | the device itself, ShrimpOS     |
  | `app`      | four rounded squares, one a disc                                    | anything else (the default)     |

  The other kinds of round 5 (calendar, message, list, home, light, climate, weather, music,
  lock, chart) come as they are needed. The assistant picks one when it writes a widget or an
  app; the user may override it later.

- **Badges** (`badgeCheck`, `badgeCross`, `badgeWarning`, `badgeInfo`, `badgeQuestion`): told
  apart by shape: three discs (check, cross, question), a triangle, a ring. In a byline the
  cross is always the loud one, on the orange disc; **the question is the orange disc on every
  surface that is not orange** (calm, working, notice: an opened ask of the grid, a quiet widget
  that still asks), and the text-coloured disc on orange, where the surface already says it
  (#222, the core's `layout::byline` and the lab's `layout.ts` alike).
- **The shrimp in a byline** is the plain glyph with no states. State shrimps belong to the
  multi-entity grid (not approved yet); the assistant's own orange shrimp to the celebration and
  the toast.

## What shows at each size

Widths are the 180 units between the paddings; "usable" is the height between the paddings
(`metrics.Pane.paddingY`).

| Size (usable) | Headline widget                                                                     | Value widget                   |
| ------------- | ----------------------------------------------------------------------------------- | ------------------------------ |
| full (180)    | byline; headline 44, 36 or 28 on up to 3 lines (4 at 28); detail if 28 units remain | byline; value 72; detail       |
| half (87)     | byline; headline 32 on one line, else 28 or 22 on two                               | byline; value 48               |
| third (58)    | byline; headline 28 or 22 on one line                                               | one row: icon, name … value 28 |
| quarter (42)  | byline; headline 17 on one line                                                     | one row: icon, name … value 24 |
| strip (26)    | one row: icon, name … headline 15, or the time, or nothing                          | one row: icon, name … value 15 |

- **The headline takes the largest size at which it fits whole**; at the smallest it is cut at
  the end of its last line with an ellipsis. Sizes and line counts: `type.headline`,
  `type.headlineSmall` (17 and 15, tracking −0.01 em) and `metrics.Headline.lines`.
- **Drop order, the same everywhere:** the detail › the seconds of the time › the time › the
  headline steps down its sizes › the headline is cut › the name is cut.
- **In a strip the headline goes before the name is touched:** it shows whole or cut while at
  least ten of its characters fit beside the whole name (`Headline.stripMinChars`); otherwise
  the time takes its place if it fits; otherwise the right side is empty and the badge alone
  says the state. The name is cut only when it does not fit alone. So strips next to each other
  differ by their names, not their states: "billing Migrate inv…" beside "shrimp-site … 1m"
  is the rule (`R5bMixed`'s "api Fixing the logi…"), checked in #94.
- **An outcome or a notice at full screen** (a widget's check, cross, warning or info, and only
  a Label, a Headline or Value with its Unit, a Detail) takes the big-icon form: the icon at 56
  with a 25 badge, 11 below it the name with the time at the right, then the headline (44 or 36
  on two lines, 28 on three) and the detail if 24 units remain (`metrics.Outcome`). The margin
  under the big icon is 11 (the boards' 8; "a bit more margin", the user's review). In every
  smaller pane it is the ordinary byline.
- **A value widget** keeps its number where an agent has its headline: under the byline at full
  and half; at a third and below one row (icon, name … value), the unit riding smaller (14) above
  the strip and at the value's size in a strip; a bar thins under the row at a third and becomes
  the pane's bottom edge below.
- **Other elements** (steps, the handoff glyph, a short code, a bar, lists, a trend, a toggle,
  buttons) follow the hero in the column at full and half (`columnOrder`); below a half a list
  shows its next row where a headline would be, a toggle its words where a value would be.
- **A list is the content** wherever it shows (#95; not on a round-5 board, read from
  `R3Ladder.png` with the byline of round 5): it keeps its place like the hero, and its rows take
  the room there is, from the first row not done (four at full, two at half, fewer when other
  elements need room: beside a caption one at half). Right under the byline (no caption) a list
  that is short of room first gives up its own gap above (`List.gapAbove`) for the byline's,
  then rows: so two rows fit in a half. Every row done: the last rows at every size (the
  caption says so), as a third and a quarter show the last row. A Headline or Value beside it does not take the hero sizes: it is one
  line in the small headline style (17, else 15, cut), between the byline and the rows. At a
  third and a quarter the byline stands over the next row, the headline or value at its right
  end while the row's text shows whole beside it. In a strip the list drops and the row is the
  ordinary one (icon, name … headline or value).
- **Narrow panes** (columns of a horizontal stack, ≤ 100 wide): the hero over the name, centred
  (`profiles.square-240.narrow`).
- **Away from a rounded edge:** the first or last pane (rounded on one side only) moves its
  content 6 away from the rounded edge (`metrics.Pane.cornerShift` / 2). A strip moves it only
  1.5 (`stripCornerShift` / 2, #94: "it looks like the icon is almost bleeding into the segment
  above"): centred between its divider and the corner's safe line, which the 46 corner draws
  2.9 inside the edge where the content starts (30 in).

## Asks: the buttons never drop

| Room                                         | Form                                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| full                                         | byline; question 36 (2 lines), 28 or 22 (3 lines); buttons 46. A question still cut takes 22 on 4 lines and buttons of 40 |
| an opened pane (≥ 120 usable, e.g. 168 high) | byline; question 28 or 22 on two lines; buttons 40                                                                        |
| half (87 usable)                             | no name, no time: the icon, and beside it the question at 17 or 15 on two lines (36 high); 7; buttons 40                  |
| third (58 usable)                            | the icon and the question at 15 on one line (22 high); 2; buttons 34 with 8 between                                       |
| quarter, strip                               | no buttons: the ordinary row with the question badge                                                                      |

- An ask's question is its Headline (a Value or the Label when it has none); the forms are
  `metrics.Ask` and `metrics.Choice.height` (46, 40, 34).
- Button labels are 17; when the longer one does not fit its button with 8 units each side
  they are both 15 (always 15 in a third). The catalog's 10 characters fit at 15.
- **Answered:** the chosen button is filled and wears a check before its label (the check alone
  when both do not fit), the other one takes its surface's opaque `off` colour; neither takes
  touches; the OS holds the widget for a second (`ANSWERED_MS`) before it goes. An agent's ask
  then settles into a calm notice with the check and the chosen option (see the presentation
  modes).
- The OS never leaves an unanswered ask below a third on its own (see the presentation modes).

## Collapse: one layout per widget

A widget is designed **once**. It declares which elements to keep, in order; the system shrinks
the hero and drops the rest as the pane gets smaller. Pane heights on the 240 square: **full
240, half 120, third 80, quarter 60, strip ≈ 34** (30 beside an opened ask).

- **Keep-order is the order of the widget's children**, most important first. It is not a
  visual order; the OS places each element by its type (the byline first, then the hero).
- **Drop table:** for each element and pane size, the form it takes there or `null` where it
  drops out (`profiles.square-240.drop` in `tokens.json`); the element catalog below is its
  prose version. Forms: bar `bar → thin → edge`, list `rows → next`, toggle `switch → words`,
  handoff `glyph → phone-mark`, choice `buttons` down to a third.
- **No short forms** (version 2): a name is cut, never swapped for another text.
- **Step by threshold:** a pane takes the rules of the largest step it reaches, counting the
  gaps of a full stack (four panes of 58.5 are quarters). In-between heights use the step below
  them and centre their content.
- **Time values are fitted in their widest form:** a value, a detail or the byline's time with a
  `$countdown` or `$elapsed` is measured as its shape with every digit at the font's widest digit
  (`timeShape` in `packages/schema/src/time.ts`), so it keeps its size and never flips between
  cut and whole while it ticks. A time is one word (it never wraps), and a detail that ends with
  one is cut before it: `Bash · git pu… · 3m 30s`, the time whole.
- **Nothing on the device is smaller than 14 units.**
- Every number above is a token (`tokens.json`), so the Rust core reads the same rules; the lab's
  reference is `packages/lab/src/render/layout.ts`.

## Type scale

Fonts are baked on the device at exactly these sizes (weight × size; every new size costs flash,
about 30 bytes per px² per full character set at 2×), so the scale is a small fixed set per pane
size; the OS takes the largest that fits.

| Style          | Weight, tracking | full           | half           | third    | quarter | strip    |
| -------------- | ---------------- | -------------- | -------------- | -------- | ------- | -------- |
| headline       | 700, −0.03 em    | 44 36 28       | 32 28 22       | 28 22    | –       | –        |
| headline small | 700, −0.01 em    | 17 15 (a list) | 17 15 (an ask) | 15       | 17      | 15       |
| value          | 700, −0.03 em    | 72 60 44 36 28 | 48 40 32 22    | 28 24 22 | 24 22   | 15 14    |
| unit           | 700              | 36 22          | 22             | 14       | 14      | as value |
| name (label)   | 600              | 15             | 15             | 15       | 15      | 15       |
| time           | 500              | 14             | 14             | 14       | 14      | 14       |
| detail         | 500              | 16             | –              | –        | –       | –        |
| list row       | 600              | 20             | 20             | 20       | 17      | –        |
| button         | 600              | 17 15          | 17 15          | 15       | –       | –        |
| short code     | 700, +0.02 em    | 72             | 60             | –        | –       | –        |

Version 2 adds two baked sizes, **17/700** (the small headline) and **14/500** (the time), and
drops four: **96/700** (a value under a byline is at most 72), **16/600**, **14/600** and
**13/600** (the name is 15 everywhere; 14/600 stays baked for the narrow columns). 22 sizes
become 20 (`bakedFontSizes()`). **12/700** (the overline) and **15/500** (the detail at half)
are no longer drawn by the lab but stay in `tokens.json` until the Rust core follows (#68), and
with them two more sizes the device need not bake.

## Element catalog

Eighteen elements (catalog version 2, [ADR 0002](../adr/0002-widget-format.md), amendments 2
and 3), plus the root.

| Element      | Rule                                                                                         | Touch                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Widget       | the root: `status`, `surface?`, `kind?` (the icon), `mark?` (the badge), `since?` (the time) | its pane navigates: a tap opens it (then full screen, then back); a notice flicked to the side is dismissed |
| label        | the byline's name, beside the icon at every size; cut last                                   | — (the pane's)                                                                                              |
| headline     | a phrase (≤ 40); the hero of a widget without a value; steps down, cut last, never drops     | — (the pane's)                                                                                              |
| value        | a number, a time or a one-word measurement (≤ 12); never drops, only scales                  | — (the pane's)                                                                                              |
| unit         | rides on the value, smaller above the strip                                                  | —                                                                                                           |
| detail       | one dim line; full screen only                                                               | —                                                                                                           |
| bar          | thins at a third; becomes the pane's bottom edge below that                                  | —                                                                                                           |
| edge gauge   | the screen border as a gauge; full screen only, an occasional touch                          | —                                                                                                           |
| steps        | up to seven segments; ends in a check; drops below a third                                   | —                                                                                                           |
| list row     | the content: four at full, two at half (fewer beside a caption), the next one below that     | only a [focused shared checklist](#focused-shared-checklist) on the boards and paired simulator             |
| toggle       | becomes the words on / off below a half                                                      | not yet                                                                                                     |
| choice       | two buttons, down to a third; long left / right answer it, so does a tap                     | a tap answers at once (hit area ≥ 44: as drawn at 46, into the padding at 40 and 34)                        |
| trend        | up to twelve bars; full and half only                                                        | —                                                                                                           |
| celebrate    | happy shrimp and confetti; full screen only, ends a flow                                     | —                                                                                                           |
| code to scan | QR, always black on white; full screen only                                                  | —                                                                                                           |
| short code   | up to six characters to compare; full and half                                               | —                                                                                                           |
| handoff      | device-to-phone glyph; a phone mark below a half                                             | —                                                                                                           |
| phone option | either choice button can send the step to the phone; as choice                               | as choice                                                                                                   |
| entities     | the grid: up to 32 items, a hero and a roster of icons; alone in its widget                  | not yet (left and right step the pointer, below)                                                            |

### Entities: the multi-entity grid (round 5, G2 · Hero and roster)

> Built in #215 (the core's `layout/entities.rs`, the lab's `layoutEntities`; the pointer on the
> device). The pick and its boards: [round-5-grid-overlay.md](rounds/round-5-grid-overlay.md)
> ("What holds now", `R5cGrid2Hero.png`, `R5dGridOverflow.png`). Scenarios: `entities-counts`,
> `entities-ask`, `entities-forms`, `entities-columns`.

- **Props:** `items`, 1 to 32 of `{ id, name, headline, status, mark?, since?, kind? }`. Each item
  is a widget folded to its fields, in the root's words: `name` (≤ 24, as a Label), `headline`
  (≤ 40, as a Headline, no state word), `status` (`calm`, `working`, `notice`, `needs-you`),
  `mark` (checked against `status` by the table above), `since` (a short text or an `$elapsed`)
  and `kind` (default: the root's). `id` (1 to 36 letters, digits, `-`, `_`) is unique and
  stable for the life of the entity: the OS keys an icon's morph by it and finds by it which
  item changed last.
- **Two props for the OS's own grids** (#252, the shelf): `roster: true` takes the hero-and-roster
  form from the first item on (no text rows for one to three), and `title` (≤ 24) puts a caption
  above the hero: a label run, dim, centred, at the pane's top padding whatever the count; the
  hero and the roster are centred in the room below it, at least `titleGap` 8 under it. Only the hub's
  `os:shelf` sets them; firmware that does not know them draws text rows and no caption.
- **The five states** of the roster's order and how an item says each: **asks** `needs-you` (the
  OS adds the question badge; the icon turns orange), **failed** `notice` + `cross` (pale, the
  cross on the orange disc), **done** `notice` + `check`, **at work** `working` (text colour, no
  badge), **quiet** `calm` (muted, `#5A5652`). A `warning` mark is the triangle in the text
  colour. Round 5's table spelt quiet `quiet`; it is `calm`, so an item and a widget say a state
  with the same words (ADR 0002, amendment 3).
- **The order of `items` is the sender's.** The hub sorts by attention: asks, failed, done, at
  work, quiet; among equals the older first. The OS draws them in that order and re-sorts
  nothing; a re-sort arrives as a new order of the same ids.
- **Alone in its widget:** no other element beside it; the root never asks (an asking item's
  question is an ask widget of its own, beside the grid in a split) and sets no `mark`, `since`
  or `surface`: the grid's pane is always calm, whatever its status. The hub and the lab tell
  the OS so (`osSurface`: the surface `calm`), and the pane takes black or calm 2 as calm panes
  alternate; its status still ranks it in the stack.
- **The forms** (`metrics.Entities`, `drop.Entities`: `roster` at full and half, `count` below;
  `entities-forms` shows the ones the other two scenarios do not reach):
  - **one to three** (two in a half, `textUpTo`): rows with text, the state shrimp beside the
    name (`entityName`, 700) and the dim headline (`entityText`, 500). One alone is a column
    (`textIcon` 104, name 28, headline 17 on two lines); two and three are rows (64 with 20 and
    15 on two lines, 48 with 17 and 14 on one), the text 10 beside the icon, rows 20 and 12
    apart. **In a half** one takes the two-row size and two the half's own, the fourth entry of
    the `text*` lists (38, 15, 14 on one line, 8 apart: `R5bGridHalf`), as 108 units of the
    48-row form do not fit 88. **The state shrimps** are the base's (`shrimpStates`: the body
    and the eye): at work the text colour with the open eye, asks orange with its eye, done the
    happy eye, failed the dim body, quiet muted and asleep. The round's extras (bubbles, the
    thought, sparkles, the drop, the z) do not exist as glyphs; the item's badge (question,
    cross, check, warning) says the state instead, in the corner of the icon's box at the
    outcome's proportion (25 at most), so it never reaches the text. Another kind draws its
    kind icon at 0.62 of the box (56 at most);
  - **four to eighteen at full:** the pointed item as the hero, laid out as a half pane's headline
    widget (`heroHeight` 87: the byline, 5, then the headline at the first of 32, 28, 22 it fits
    whole in, each on as many lines as fit: 32 on one, 28 and 22 on two, else cut at 22), then
    `rosterGap` 16, then the **roster**: icons of 22 with the 12 badge (the byline's), six to a
    row in columns of 30, rows 5 apart; under each icon the room for the **pointer bar** (16 × 3,
    radius 1.5, 6 below the icon, the text colour) on the pointed one. **Three roster rows**
    (13 on): the headline at 22 (`heroSizesThreeRows`) on up to two lines and the hero only as
    high as that (73): the block is 192 high and centred, 24 from the top (6 into the padding;
    the board's 87 would take 206);
  - **in a half:** up to six, the hero as a third's (`heroHeight` 58: byline, 3, a one-line
    headline at 28 or 22, cut) and one roster row; seven to twelve, the byline strip alone (26:
    the name, then the headline when ten of its characters show, else the time) and two rows; 9
    between;
  - **more than fit** (18 places at full, 12 in a half): the last place holds **"+N"**
    (`entityMore`: 14, weight 600, the dim colour, centred in its column) for the end of the
    order; right steps on past the last icon through the items without one (the bar sits under
    "+N", the hero shows each in turn);
  - **below a half** (`count`): one row: the kind icon, "6 agents" (`label`), and right-aligned
    a badge of 14 with a number of 15 (`headlineSmall`) per state that matters (asks, failed,
    done; 1 between badge and number, 6 between pairs). Where "6 agents" does not fit beside the
    badges the number alone stands ("6"), and is cut only after that;
  - **in a column** (a pane taller than wide that a roster row of six does not fit: the
    columns of a horizontal stack, whatever their step; `entities-columns`): no room for a hero
    or words, so the roster alone, as many cells to a row as fit (the last cell's trailing gap
    may reach into the padding: two in a column of two, one in a column of three), centred, in
    as many rows as the column holds, rows a column apart (square cells, no bar), "+N" in the
    last place, **even with one to three items** (their text rows need 106 to 180 units of text
    beside the icon; a column has at most about 80 inside its padding). No round drew this pane: it is a
    design change of the build (#219, its second review), in place of a half's roster cut off
    at the column's edge. Its render (the build's, not a board):
    [`builds/entities-columns.png`](builds/entities-columns.png) (twelve alone; beside a timer;
    twenty-five beside a timer; three columns). **Today no grid reaches it on a device:** the
    hub's scene policy starts every stack vertical (`createState` in `packages/os`) and nothing
    in it sets the direction; only a scenario's `sceneHint` (the lab, the renders) makes a
    horizontal stack. It is drawn so that one never cuts a grid off.
  - The colours are the base's on the calm surface: asks `accent` with the question on the
    accent disc, failed `dim` with the cross on the accent disc, done and warning the text colour
    with their badge, at work the text colour, quiet `muted` (#5A5652).
- **The pointer** is the device's (never on the wire; the lab takes it as a layout option). A
  new version of the grid puts it on the item that changed last: a new `id`, or a changed
  status, mark, name, headline or kind (a time that ticks is no change); of several the first
  in the order. Nothing changed: it stays on its item by `id` (a re-sort does not move it to
  another one); that item gone: the first. A first version starts on the first (the most
  urgent). Only the pointed item's time ticks a redraw, and only in a pane whose form draws it
  (the hero's byline: not the text rows, the count line or a column).
- **Buttons** (a grid alone full screen, focused or the only widget): left and right step the
  pointer along the order, on the device, without the hub; at the first and the last item, and
  while the grid shows text rows, the press goes to the hub as before and pages to the previous
  or next widget. In a split or a stack the buttons move between panes as always.
- **Opening an item** (#222; round 5: "Middle opens the pointed entity full screen as the
  ordinary single-agent widget; middle again returns to the grid"): on a grid alone full screen
  with a pointer (more items than text rows), **middle opens the pointed item**, on the device,
  without a round trip (ADR 0002, amendment 3). It shows as the ordinary widget built from the
  item's fields: the root's status, kind, mark and since, its headline and its name (a done or
  failed item takes the outcome form at full screen, an item that asks wears the question on the
  orange disc, as in the roster). It is drawn **on the grid's calm surface**, not its status's:
  it is the hero grown to full screen, a view inside the grid; an orange screen without buttons
  would read as something to answer, and the ask keeps its own widget with the buttons beside
  the grid. The content morphs from the grid to the item and back. **While open,** left and
  right open the previous and next item (the pointer steps; at either end the press pages on as
  before), and a new version of the grid keeps the pointer on the open item. **Middle again
  goes back to the grid.** The item closes by itself when the grid is no longer alone full
  screen (a peek rises, the scene splits, a press pages away), when it leaves the grid, or when
  the grid falls to text rows. Its render (the build's, not a board):
  [`builds/entities-opened.png`](builds/entities-opened.png) (the grid, two steps, opened, the
  next two, back, an ask opened, the ask rising). **Cost, to be judged in daily use:** in a
  focus among other widgets, middle on the grid no longer goes back to the stack. With the
  buttons, back to the stack from a focused grid is stepping past an end of the roster (left
  past the first item, right past the last), which shows the neighbouring widget full screen,
  still in focus, and then middle there; with touch, a tap on the hero (#223). The alternative
  for that judgement, not built: middle opens the pointed item only once the user has stepped
  the pointer (with a button or a tap), and otherwise goes back to the stack as before.
  Accepted for now: the steps the device keeps never reach the hub, so they do not refresh the
  OS's order hold (`orderHold`, 60 s after the last press the hub saw). After a minute of
  stepping only through the roster the stack may reorder behind the focused grid, and the
  press past its end then pages to whatever is next by then; the grid stays in focus and
  nothing is lost. The fix is an additive event that tells the hub "touched" without a meaning
  (protocol, hub and OS together), proposed on #215 for the hub's layer.
- **Motion:** the roster's draws are keyed by place (`item3/icon`), not by `id`: a re-sort or a
  new count is a cut of the icons that changed place, the hero and the bar morph (the bar
  slides when the pointer steps). The device keeps of the version before only what that move
  needs (`Widget::before`: every item's state, the words of the pointed one), so a grid of 32
  costs its heap a few KB, not a second copy (`tests/memory.rs` holds the budget).
- **Touch** on the roster points and opens (#223): see the Touch section above.
- **Not built yet:** a morph of re-sorted icons by `id` (#224). In focus, leaving a grid of many agents takes one press per agent to its end
  (the press past the last item pages on); holding left dismisses the whole grid.

Gone in version 2: **shrimp** (the agent is `kind: "agent"`; state shrimps wait for the grid) and
**result** (it is the root's `mark`, with warning and info added).

### A question in the grid (round 12 B, display only)

The [Rust](builds/questions-core.png) and [lab](builds/questions-lab.png) builds use the same
[invented examples](../../packages/lab/src/pages/question-grid.json). Read each row left to right.

| Row | What to check                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------- |
| 1   | One agent, two including ordinary attention, three with a long project name, twelve with three questions and a failure  |
| 2   | Seven with the second question selected, a completed agent selected, a deferred question, a calm timer below the roster |
| 3   | Two asking halves, thirds, quarters, a folded strip above an open pane                                                  |

From the checkout root, after the usual Bun install, run the following to recreate both sheets
with the core's strip rasterizer and a fresh headless Chromium profile. The lab entry point is
a local file with bundled fonts. It needs no server, pairing or hardware.

```sh
nix develop -c crates/shrimp-render/scripts/questions.sh /tmp/question-grid
```

[ADR 0002 amendment 6](../adr/0002-widget-format.md#amendment-6-2026-12-18-a-waiting-agent-asks-in-its-projects-grid-317-371)
reserves this form for a trusted host. Call Rust's `layout::questions::layout` or the lab's
`layoutQuestionGrid` with a `QuestionGrid` snapshot. Supply the project, visible agents in
reading order (state, short headline, displayed age) and optionally the pointed index.
An empty snapshot, more than twelve agents or an invalid index yields no layout. The caller
keeps the shared twelve-place budget across projects. The first asking agent is the default.
Only `asking` counts. A deferred question keeps its white question badge and an ordinary
attention notice has no question badge. The widget catalog, wire format and existing grid
path stay unchanged. Keep batches, options and reply data out of this input.

The returned surface is the bottom colour. Paint the layout over it inside the pane clip.
An orange head appears only for a pointed waiting question. With one agent or below a half
the head fills the pane. A third has up to two lines, a quarter one and a strip the project
and the number asking (age for a single ask). A narrow column shows the pointed icon alone.
Full screen has two rows from seven agents. A crowded half reserves the last place for
`+N` until a second row fits under the question. The drawing switch `WHOLE_ORANGE` in each
renderer keeps direction A local. For a roster tap, pass the painted draws to
`touch::target::roster_in` or the layout to `rosterIn` with pane-relative coordinates.
The pointer bar belongs to the item above it even where the next icon is closer.

The examples assign `calm2` explicitly under a black roster. Live OS colour assignment must
account for that bottom colour. #318 still needs negotiated private delivery, pointer and
order management, input routing, opening and Later. These examples send no actions. Check
the dark tones on a panel before judging their contrast in daily use.

### Reading a batch and choosing Later (round 12, browser playtest)

[Open card](builds/questions-read.png) · [Long question](builds/questions-long.png) ·
[Later](builds/questions-later.png) · [Agent moved on](builds/questions-gone.png)

After the usual Bun install, build the standalone page from the checkout root.

```sh
nix develop -c packages/lab/scripts/questions.sh /tmp/read-questions
```

Open `/tmp/read-questions/questions.html` directly in Chromium. Keep the script and fonts next
to it. All three agents are invented. The page runs the hub's in-memory `agentQuestions`
lifecycle on a manual clock that follows elapsed time between jumps. No server, network,
account, model, input text or hardware is needed. Reset reloads the examples.

1. The oldest wait points at checkout. Tap anywhere on the orange header, tap
   the selected roster icon or press **Middle** (Enter) to open it. Left and Right
   (↑ and ↓) or a vertical flick step through three questions. Past either end, Middle or
   the back arrow returns to the grid. The grid counts asking agents and the card counts
   questions in one invocation. The option labels are plain words. Try the long third page.
2. While reading, choose **Ask** on receipts. Go back and check the pointer and order.
   Step to search or tap its icon, then open it. **+1 min** closes the card and points at
   the oldest wait again. No question has expired.
3. On any checkout page, wait 400 ms. Tap **Later** or hold Left for 800 ms. The question
   mark turns white. **+29 min** keeps the batch quiet. **+1 min** requests a fresh report.
   Only **Still waiting** brings it back. Repeat with **Move on** before or during the
   check. The terminal wins and the old question stays gone.
4. Choose **Move on** while the card is open. “It went on” lasts two seconds. Try **Replace**
   while holding ↑. The same words belong to a new invocation and the old hold does nothing.

The [reader](../../packages/lab/src/sim/question-reader.ts) takes one fixed roster of stable
lifecycles and a clock. Feed it paired down/up events, moves and cancellations. Interrupt on
loss of focus. Poll `view()` during holds and after reports. Pass its grid to `layoutQuestionGrid`
and its reading or gone state to `layoutQuestionCard`. Only the open page supplies private
words to the card. The [browser entry](../../packages/lab/src/playtest/questions.tsx) stays
outside the simulator. The small line under Later shows hold progress. Later returns directly
to the grid, with the deferred agent still pointed at. Here only live, attention-seeking
questions open. A label too long for its line and a question too long for the remaining space
end in an ellipsis at a word boundary. A single word wider than the line becomes just “…”.

For #318 the real integration still needs explicit opt-in and liveness reports, negotiated
private delivery with older-peer fallback, a Rust card and input routing across live grids,
including wake and screen changes. Keep real text out of the lab's persistent measurement
cache. Check memory, touch and readability on the panel. Answering stays in the terminal.

## The shrimp

The hero icon (`kind: "agent"`) and a component of the kit, not the theme (`R2Shrimp.png`): the
celebrating shrimp with confetti ends a flow; the assistant's orange shrimp (`assistant`) is kept
for elevated moments: the celebration and the [shrimp overlay](#the-shrimp-overlay-talking) (the
toast of round 5 is dropped); playful state shrimps are for the multi-entity grid of a later
round. **The splash's shrimp** (round 7) is the mark at 88: orange on black while the device gets
on by itself, black on full orange when it is your turn, asleep in the dim grey when the hub is
away; the overlay's shrimp is unchanged. (Round 7's first pass, "white is the OS, orange is the
assistant", is dropped.)

## The splash, the pairing moment, the empty state (round 7)

Chosen on 2026-12-10 ([round-7-touch-splash-pairing.md](rounds/round-7-touch-splash-pairing.md),
boards `R7Splash`, `R7Pair`, `R7Empty`; **`R7Build`** is the builders' sheet: positions, sizes,
type, tokens, times). Built in the core (`shrimp_core::splash`), the firmware and the simulator
(#147).

**The splash, A · the title card.** The mark (88) at (76, 32), "ShrimpOS" (36 / 38, 700) at top
126, a line at 168, then three dots of 8 at 200 or a second line at 190: a fixed grid, so nothing
jumps between states. Black with the orange shrimp while it gets on by itself (cold boot, "Joining
Wi-Fi" with the first dot, "Connecting to <hub>" with the second, "Connected" in warm white with
all three; "Hub too old" with a warning badge); **full orange with a black shrimp when it is your
turn** ("Set me up over USB", "Ready to pair" with the command); the sleeping shrimp in the dim
grey for "No hub since 14:32"; the battery for "Plug me in · Too low to start" (3 s, then off).
The lit dots are warm white: the shrimp is the only orange. Nothing on the splash takes a tap.

- **Into the scene:** "Connected" is held until the splash has been up 1.2 s; then the scene
  arrives as on any empty screen, its first pane growing from the bottom edge over the card
  (960 ms). With no widget at all the card gives way to the empty state, a cut.
- **The link drops:** the last scene stays; after 3 s the strip rises at the bottom edge,
  "Reconnecting" and the hub's name; after two minutes without the hub the sleeping card takes
  the screen (back again, the splash connects: dots two and three).

**The pairing moment, P2 · two panes.** The QR code of the pairing address
([ADR 0010](../adr/0010-device-pairing-flow-and-link-encryption.md)) in a warm white pane of
148: **version 6, level M, 41 modules of 3 units** (6 px, whole pixels), 123 at (58.5, 12.5);
under a gap of 2 a black pane with the byline (the device's icon, "Pair", the hub's name) and
the six digits at 40 / 42 (`481 516`). A tap on the code or the middle button shows it alone at
4 units a module (164); a tap or any button goes back. The typed digits are the way today; the
phone app scans the code later (ADR 0014). Then:

- "Checking the code", three dots, under a second;
- **the celebration:** seven still confetti, a warm white disc with a check, "Paired · with
  <hub>", 3 s, **no shrimp** (on the phone it is still saying goodbye); **the hand-over:** the
  overlay's shrimp rises over it, dimmed, and says "Here I am." (4 s), sinks, and the hub's first
  pane grows over the celebration;
- **a wrong code** is no alarm and short: "Wrong code" with the cross badge, "A new code follows",
  **2 s**, then the new code at once, its byline counting "2 of 3"; after the third "That was the
  third", then "Pairing paused · Press or tap to retry";
- **"Can't verify the hub"** (a paired shrimp whose hub answers with another key): the warning
  badge, the hub's name and "retrying"; no button that pairs again: the way out is "This shrimp"
  (the middle button or a tap), Forget, and the confirm.

**The empty state, E1 · the shrimp alone** (the screen must not look switched off): with no widget
at all, one shrimp of 36 (the heavy cut) in the **orange at half** (`orangeHalf`), its eye black,
nothing to read. Its centre steps 2 units round the square (72, 72)–(168, 168) every 15 s, its
position taken from the clock (nothing stored; a lap in 48 minutes); a step redraws its box of 40. It follows the screen's dim and off timers and never holds the screen on, is no touch target,
never shows beside a widget nor while the hub is away or before the first `welcome` (those are
the splash's); the first widget's pane grows over it.

**Handoff:** a step that moves to the phone shows the handoff glyph and stays calm while you are
away; the answer comes back as a notice with a check (`R4Handoff.png`; Pair 2's code to compare
is superseded by ADR 0010).

## Proposed, not yet confirmed by the user

- Confetti only ends a flow; a background task finishing gets a quiet white notice with a check.
- Round 5's open questions for the panel (`round-5.md`): the 12-unit badge at arm's length, the
  22-unit shrimp's weight against the solid icons, 17 at a quarter and 15 in a strip, the
  byline's 15 and 14 on grey, buttons of 34 in a third, strips of 30, the pale shrimp with the
  orange cross on black, the cost of a byline per pane.
- A handed-off step stays black, not orange.
- The shrimp mostly delivers good news; the "oops" shrimp is the optional exception (the user
  likes it).

## Known open points

- Whether strips of 27–34 units are readable at arm's length on the real device (test early).
- The checklist is the least smooth widget under the one-layout rule (list at full, "next item
  - count" at a third, "Packing 2/4" at strip).
- Touch on the panel (#145): the top edge's band of 4 mm, the roster by touch, touch latency
  (the pressed option within two frames), false touches; built, to be tried on the board.
- The QR codes in the round 4 boards encode placeholders (`OPENSHRIMP://PAIR/7K2-94Q`,
  `OPENSHRIMP://PR/482`); round 7's encode a real pairing address with made-up values.
- Round 7 on the panel: the QR code with two or three phones (an AMOLED flickers and reflects),
  the splash's frames and the empty state's redraw against the frame budget.
- Bar tracks on the white and orange surfaces appear on no board; the lab picked track on white
  and track on orange (above). Check them on the device.
- The value weight: round 3's ladder uses 600 at full and half, every later board 700;
  `tokens.json` uses 700.
- The pale "oops" shrimp of `R4Outcome.png` became the pale agent icon with the cross (round 5).
- Fixed in the lab: the timer's edge line in `R3Ladder.png` is no longer clipped by the rounded
  corner (it runs between the corner radii).
- Decided in the lab: the "working" surface is `#2A2826` (palette A, `R2Status`). The working
  panes in `R3Stack.png` (`#1A1816`) are superseded: calm 2 is the calm alternation, and a
  working pane must not look like a calm one.
- The four-column stack has its own sizes now (value 26 or 22, label 14); the OS still has to
  use them.
- Two agents in one project now look alike (the branch is gone from the byline); how to tell
  them apart is open (round 5).

## Superseded (do not carry forward)

- Round 5 (catalog version 2) supersedes the earlier rounds' pane content: the big state word as
  the hero (`Working`, `Done`), the label above or beside the value with the shrimp beside it,
  `short` forms, the overline, the result disc and the shrimp as an element. The boards of rounds
  3 and 4 still hold for motion, surfaces, stacks, the catalog's other elements and handoff.
- Round 5's first pass (`R5*` without `b`) and the multi-entity grid (`R5bGrid*`, not approved).

- The 2 × 2 "Quad" frame in `R2Split.png` and the 2 × 2 "four states" tile in `R2Shrimp.png`.
- The blue in `Signal.png`.
- The working panes drawn in calm 2 (`#1A1816`) in `R3Stack.png` and
  `R4Outcome.png`: working is `#2A2826`.
- Round-1 directions not picked up: `DotMatrix`, `Terminal`, `Instrument`, `Headline`. The
  favourites were Ember (`Main.png`), Signal and Shrimp (`Mascot.png`); `Perimeter` survives only
  as the edge gauge.

## Phone

The phone app's language: design round 6, **A · Ember refined**, chosen on 2026-12-09 and
confirmed on 2026-12-10 ([#106](https://github.com/FreshlyBrewedCode/openshrimp/issues/106);
[round-6-mobile.md](rounds/round-6-mobile.md) and its boards `R6rLight`, `R6rDark`,
`R6rOnboarding`, `R6rHome`, `R6rOpen`). The user's later changes win over the boards: no copy
of the shrimp's screen after pairing; a shrimp's screen as a thumbnail only on Shrimps and the
home stack; a loosening on the phone applies at once with an undo, and one the agent asks for is
an ordinary ask (#104). Built in `packages/app` ([agents/app.md](../agents/app.md)).

- **Surfaces:** light and dark follow the phone (light: warm white `warmWhite`, the second tone
  `warmWhite2`, ink black, detail `dimOnWhite`; dark: the device's `black`, `calm2`, `dim`);
  **orange** is the surface of what waits for you, the same in both, never text. The roles are
  `packages/schema/src/phone.ts` over `tokens.json`.
- **Type:** Space Grotesk with a floor: nothing in mixed case under 15, sentences at 16 and more,
  capitals at 12 for labels only; headlines 44, names 26 to 30. The system font is the fallback
  for detail text if a real phone says Space Grotesk does not hold (one CSS variable).
- **Components** (`src/ui/kit.tsx`): the **screen** (a byline: kind icon, whose page, a count or
  a step; **one headline**: names for places, sentences for steps); **panes**, full width, in the
  two calm tones; the **orange pane** that needs you (it opens the ask; it has no Yes of its own);
  the **bottom strip** (back on the left, the screen's one action on the right, where the device
  answers; the panes scroll under it; none on the home stack); the **two-way control** (Runs |
  Asks, On | Off); **filter chips** (All, Asks, Runs); **sheets** for short flows (the login step,
  forgetting a shrimp); the line with the **undo**.
- **The home stack:** the state as the headline ("All calm", "Needs you"), the asks on top
  (newest first), then Shrimps, Sent to you, Apps, Connections, Settings. An unread page changes
  a calm headline to “News for you” and gives the [row](builds/pages-home.png) the latest
  unread title. Questions keep priority. No tab bar.
- **Sent to you** ([round 11](rounds/round-11-phone.md#3--a-thing-it-sent),
  [ADR 0018](../adr/0018-pages-and-widgets.md)). The [letter](builds/pages-light.png)
  uses round 13’s A2, a short divider above each new subject and pale yellow
  for plots. The [dark theme](builds/pages-desktop.png) keeps the inset dark. Labelled
  columns become [rows](builds/pages-narrow.png) as a group when a name or number needs
  more space. Missing readings have words and a real zero has a number. The app supplies
  the sender, time and [Keep control](builds/pages-kept.png).
  A [live plan](builds/pages-live-light.png) sets the countdown in the second calm tone
  and the list in the letter itself. In [dark mode](builds/pages-live-dark.png) the same
  checks and count show progress. Each row is a labelled checkbox at least 50 px high.
  At [larger type](builds/pages-live-narrow.png) the clock can move below its label.
- **Approvals:** two panes in a fixed order (only reads, changes things), the server's order
  inside; a change applies where the row stands.
- **The shrimp** is on the phone only in the first run (its three bubbles, the hint on the first
  scan) and at the hand-over that ends every pairing (it sinks off the phone in 640 ms, a 300 ms
  beat, then "Continue on your shrimp's screen"). With reduced motion it goes without moving.
- **Adding this phone** (#162; not on the boards, drawn in their language): the first screen
  while the app has no key is a step ("Add this phone", one line: run `openshrimp device invite`, scan
  its code), the scanner the pairing uses, "Type it" as the strip's action; the typed code in one
  calm field. No shrimp here: it comes after, in the first run. Its variants keep the layout:
  "Add this phone again" (the key was lost), "This phone was removed", "Add it in the app" (an
  iPhone's tab opened with the link).
- **A wide window** (a tablet, a desktop browser; from 800 px): the same language, laid out by
  rule, not per screen. **The place beside the place back goes to** (the list on the left,
  what was opened from it on the right; the list marks the open one with a bar on its left
  edge); a flow (pairing, the first run, adding this phone) in one column of its own. Columns
  have a measure (list 340 to 440, opened place up to 720, a flow up to 600), centred, each
  with its strip at its bottom; a sheet is a dialog in the middle; the undo line over the
  opened place. A mouse gets a hover tint (ink at 8 %). Below 800 the phone is unchanged
  ([builds/app-desktop-approvals.png](builds/app-desktop-approvals.png),
  [builds/app-desktop-ask.png](builds/app-desktop-ask.png),
  [builds/app-desktop-sheet.png](builds/app-desktop-sheet.png)).
- **The link's states:** the home stack's headline says "Connecting" or "Reconnecting"; on every
  other screen a calm pill in the strip, between back and the action, says "Reconnecting…" (never
  orange: it is not your turn). While it shows, an ask's keys give way to one line.

## Board index

Most relevant first. Decided, not built yet (the round documents say what the user decided,
which wins over their boards): round 10, the update moments (`R10Question`, `R10Progress`,
`R10After`, `R10Hub`, `R10Trust`, `R10Control`, `R10Phone`, `R10Build`;
[round-10-update-moments.md](rounds/round-10-update-moments.md); built in the next iteration,
some boards not yet redrawn for the decisions), round 9, widgets (`R9Life`, `R9Dismiss`, `R9Clear`, `R9Shelf`,
`R9Pile`; [round-9-widgets.md](rounds/round-9-widgets.md); the boards are not yet reworked for
the user's changes), round 8, the overlay (`R8Listen`, `R8Behind`, `R8Reply`, `R8Approve`,
`R8Errors`, `R8Done`, `R8Build`; [round-8-overlay.md](rounds/round-8-overlay.md)). In this
language: round 7 (`R7Build`, `R7Splash`, `R7Pair`, `R7Empty`, `R7TouchRules`,
`R7TouchTargets`, `R7TouchOptions`; [round-7-touch-splash-pairing.md](rounds/round-7-touch-splash-pairing.md)), round 5 refined (`R5bSizes`, `R5bLen*`, `R5bCompare`, `R5bOutcomes`,
`R5bMixed`, `R5bIcons`, `R5bMoments`; [round-5.md](rounds/round-5.md)), round 4 (`R4Outcome`, `R4Handoff`, `R4Elements`, `R4Motion-frame1..4`),
round 3 (`R3Stack`, `R3Ladder`, `R3Elements`, `R3Motion-frame1..5`), round 2 (`R2Split`,
`R2Motion-frame1..5`, `R2Status` (palette A chosen), `R2Shrimp`), round 1 (`Main`,
`Perimeter`, `Signal`, `Mascot`, `DotMatrix`, `Terminal`, `Instrument`, `Headline`).

The phone ([Phone](#phone)): round 6 (`R6rLight`, `R6rDark`, `R6rOnboarding`, `R6rHome`,
`R6rOpen`, `R6rTrueLight`, `R6rTrueDark`; the first pass's four directions `R6aEmber`,
`R6bGlass`, `R6cMaterial`, `R6dHybrid` and `R6Screen1..5` as history;
[round-6-mobile.md](rounds/round-6-mobile.md)).
Decided, mostly not built yet (the round says what the user decided): round 11, the phone app becomes
useful (`R11Shape`, `R11Talk`, `R11Morph`, `R11TalkEdge`, `R11Sent`, `R11Settings`, `R11Connect`, `R11Apps`, `R11Desktop`, `R11Dark`,
`R11TrueHome`, `R11TrueTalk`; [round-11-phone.md](rounds/round-11-phone.md)).
Round 12, [the grid display](#a-question-in-the-grid-round-12-b-display-only) and [reading playtest](#reading-a-batch-and-choosing-later-round-12-browser-playtest) use synthetic data, answering still to come (`R12Grid`,
`R12Moments`, `R12Share`, `R12Open`, `R12Answer`, `R12After`, `R12Phone`, `R12True`;
[round-12-questions.md](rounds/round-12-questions.md)).

[Round 13, reading a page on the phone](rounds/round-13-page-kit.md). The owner chose
**A · The letter**. Compose freely within the kit, following the reader’s request. Prefer
short passages, space and useful figures. The first sentence can give the answer. The
first kit design uses A’s inset columns and automatically switches to rows for crowded labels
or values. A2 uses a short divider to mark a change of subject. Pale yellow helps readers
find figures quickly. In dark mode the bars pick up the colour and the inset stays dark
([comparison](rounds/png/R13Letter.png), [A2 at phone size](rounds/png/R13TrueLetter.png)).
Orange stays with asks. The original boards remain for reference
(`R13Report`, `R13Plan`, `R13Edge`, `R13Later`, `R13TrueA`, `R13TrueB`, `R13TrueC`).
