# Design language: Ember

> From four rounds of design exploration (2026-12-04). The rendered boards in
> [rounds/png/](rounds/png/) are the reference; where this text and a board disagree, the board
> wins unless it is listed under "Superseded". Sources are in [rounds/boards/](rounds/boards/)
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

| Token           | Value     | Use                                          |
| --------------- | --------- | -------------------------------------------- |
| black           | `#000000` | background, calm                             |
| warm white      | `#F4EFE8` | text; the "notice" surface                   |
| orange          | `#FF6A3D` | the accent; the "needs you" surface          |
| dim             | `#8A8580` | labels, detail text                          |
| track           | `#2A2826` | bar and gauge tracks; "working" surface      |
| calm 2          | `#1A1816` | second near-black for alternating calm panes |
| dim on white    | `#5A5652` | detail text on a white surface               |
| track on white  | `#DDD7CF` | bar and gauge tracks on the white surface    |
| track on orange | `#C9502C` | bar and gauge tracks on the orange surface   |

## Status and surfaces

| Status        | Surface   |
| ------------- | --------- |
| calm          | black     |
| working       | dark grey |
| notice (news) | white     |
| needs you     | orange    |

- **The surface travels with the widget:** a white or orange pane that grows becomes a white or
  orange full-screen widget, so you can tell what just grew. Black stays the default.
- **Success and error:** a check or cross mark says _what_ happened; the surface says _how
  urgent_ it is. See `R4Outcome.png`.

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

How the OS applies these (peek timing, who opens, the seventh widget, surfaces) is in
[architecture.md, Scene policy](../architecture.md#scene-policy-the-os). Rules the boards don't
show, decided while building `packages/os` and **proposed, not yet confirmed by the user**:

- A peek is a strip (34) over the focused pane's bottom edge and settles into a split after 2 s
  (R2Motion's peek is taller and pushes the timer; its "Focus" frame, 165/75, is not a pane size
  and is covered by the accordion and the middle button).
- An ask opens its pane in a stack of three or more (as in `agents-and-timer`); in a split of two
  its half is room enough. A notice only opens in an accordion. R2Motion's thirds frame shows an
  ask staying at a third when a third widget arrives: an ask opens when it arrives, not later.
- An accordion is always vertical; a horizontal stack folds into a vertical accordion.
- More than six widgets: the rest wait off screen (`overflow` in the scene, which a renderer may
  show as a small count); an urgent newcomer takes the place of the oldest calm one.
- A calm pane is black unless its neighbour above is black (then calm 2), so neighbours always
  differ. `R3Stack`'s five-strip accordion doesn't follow one strict rule here.
- A notice goes quiet (calm surface, calm priority) after five minutes on screen. New content
  is news again: an `update` that replaces the widget with a different one (not just new state
  values) restarts the five minutes, also from notice to notice, and wakes a quiet notice.
- **Got it:** answering a choice on the device shows the answer at once: the chosen button
  filled with a check, the other one dimmed, no more touches. The OS keeps an answered widget
  on screen for 1 s after the answer (`ANSWERED_MS`) before a dismissal takes it away, so the
  confirmation is seen; the device knows what it chose, so the scene needs nothing new.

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
  the same **key** in both (the label, the value with its unit, the shrimp's body, a disc, the
  bar's track and fill, a list row) is one thing in two places:
  - it moves and resizes from its old box to its new one on the pane's eased progress, so it
    lands with the pane; colours mix (sRGB) where they differ (on the surface's clock);
  - **text scales:** the line's anchor (its aligned side, the middle of its first line) travels
    in a straight line and the glyphs scale with the line's width, so the size changes
    continuously and monotonically; the glyphs come from the old layout's run until halfway,
    then from the new one's, both scaled to the same box (the switch does not show).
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
  more), so a pane can be touched all through its move.
- **At rest** nothing changes: every pane draws exactly its layout (checked pixel for pixel),
  and the first and last frames of every move are one frame of eased motion away from rest
  (`packages/lab/src/sim/transitions.test.ts` checks every transition of every scenario).
- Known limits: elements whose paths cross (the shrimp moving from above the value to beside
  it, an overline label dropping beside its value) overlap for a few frames; a text that
  changes travels with its box (an ask's "asks" at the strip's right becomes the question at the
  left). A content update that interrupts another content update (not a move) still restarts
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
**right** (the simulator draws them the same way). **Confirmed on the device (2026-12-07), except
the nothing-open rule in the first two rows, which that playtest changed and is still to be
checked on the board.** One rule runs through every layout: **left means up** (the pane above,
the previous widget, the first one or option), **right means down** (the pane below, the next
widget, the last one or the second option). The reducer calls them `top` and `bottom`; they are
names for the directions, left = `top`, right = `bottom`, in every state.

| Button           | Stack or accordion                                                                                                                                 | Focus                       | While a peek rises       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------ |
| left (`top`)     | open the pane above (nothing open: the first one); past the first, back to equal panes (an accordion stops at the first, it always keeps one open) | previous widget full screen | settle it into the split |
| right (`bottom`) | open the pane below (nothing open: the last one); past the last, back to equal panes (an accordion stops at the last)                              | next widget full screen     | settle it into the split |
| middle           | focus the open pane full screen (nothing open: the most urgent one)                                                                                | back to the stack, it open  | look at it (focus)       |
| long left        | on the widget you look at: an unanswered ask's first option; a notice: "seen" (dismiss it)                                                         | the same                    | the same, on the peek    |
| long right       | on the widget you look at: an unanswered ask's second option; otherwise nothing                                                                    | the same                    | the same, on the peek    |
| long middle      | the device's own: the control centre at 1 s, then power off (never sent to the hub)                                                                | the same                    | the same                 |

**One clock for every press** (#69, `control-centre.md`): under 0.3 s a press is short and fires
on release; from 0.3 s a hold shows a mark under the held button and a release does nothing; left
and right act at **0.8 s** while still down, where a hold means something; the middle button opens
the control centre at 1 s, says "Keep holding to power off" at 2 s and powers off just before the
power chip would. Where a hold means nothing (left or right on a calm or working widget, in the
tiles, right on a notice) nothing shows and the release is a short press however long it took.

**Short presses always navigate. Answering is a long press** on the widget you look at: the
focused widget, the open pane of a stack, or the peek; in an even split (nothing open) the only
unanswered ask on screen, if there is exactly one. While left or right is held on an ask, the
option it picks fills from the held button's side and the other dims; at 0.8 s it is chosen and
shows "got it". The first option is the left one on screen, so the left button takes it.

Asks are never dismissed with a button (answer them), nor are calm or working widgets (their
owner removes them). Touching a choice on a peeking widget settles the peek.

**A device without touch answers on the device itself:** the C6 board decides from the scene
whether a hold means something (the looked-at pane holds an unanswered Choice whose buttons
show, or it is a notice), shows the hold at once, and at 0.8 s chooses the option itself ("got
it") and sends `choose`; for a notice it sends the long `top` and the hub's OS dismisses it. Long
middle stays on the device. _From the C6 firmware (#69); replaces the rule of #35 that a short left /
right answered a lone ask._ On the C6 the buttons are, left to right on the top edge, BOOT, PWR,
KEY.

**A dimmed or dark screen** (the device dims after a while without a press or news, then turns
off): the first press only wakes it and does nothing else; a widget that newly wants attention
wakes it too. The middle button's hold counts on from a dark screen (the control centre at 1 s). _From the C6 firmware (#58, #69)._

**A pane you opened stays yours.** The OS folds back only what it opened itself: a pane opened
or focused with the buttons stays when the ask that came along is answered or goes, until you
move it again. There is no visual cue for this yet (whether there should be one is a design
question for round 5); it is documented here and in the simulator's docs.

## Collapse: one layout per widget

A widget is designed **once**. It declares which elements to keep, in order; the system shrinks
the value and drops the rest as the pane gets smaller (`R3Ladder.png`). Pane heights on the 240
square: **full 240, half 120, third 80, quarter 60, strip ≈ 34**.

- Label and value change position between sizes: label above value at full and half; label
  left, value right at a third and below. One small jump, not a continuous move.
- **Keep-order is the order of the widget's children**, most important first (the "Keeps …"
  lines in `R3Ladder.png`). It is not a visual order; the OS places each element by its type.
  The checklist, for example, lists `List, Value (2/4), Label (Packing)`: a third keeps the
  current row and the count, a strip (where the list has dropped) keeps the label and the count.
- **Drop table:** for each element and pane size, the form it takes there or `null` where it
  drops out (`profiles.square-240.drop` in `tokens.json`); the element catalog below is its
  prose version. Forms: bar `bar → thin → edge`, list `rows → next`, toggle `switch → words`,
  result `disc → mark`, handoff `glyph → phone-mark`.
- **Short forms:** a Label or Value may carry a `short` text for small panes (`Living room` →
  `Living`, a question → `asks`), as the strips in `R3Ladder.png` and `R3Stack.png` show. The
  strip prefers them; at a third and a quarter they are used when the full text would cut or
  drop an element (a value's short form ranks below its smallest size). Narrow columns always
  use them.

### How the OS places elements (settled by the design lab)

The lab's renderer (`packages/lab/src/render/layout.ts`, see
[agents/lab.md](../agents/lab.md)) turns these rules into code; the Rust core follows the same.

- **Step by threshold:** a pane takes the rules of the largest step it reaches, counting the
  gaps of a full stack (four panes of 58.5 are quarters). In-between heights (100, 190) use the
  step below them and centre their content.
- **Who stays:** the drop table first, then at most three elements at half, then the space
  left (padding per step in `metrics.Pane`): elements drop from the back of the keep-order;
  the value never drops. The value takes the largest size of the scale that fits (it may wrap
  to three lines at full, two at half).
- **Keep-order wins over space:** nothing later in the keep-order shows while an earlier
  element is dropped or cut for lack of room (only the drop table drops out of order). Before
  anything is cut or dropped the value shrinks: down its sizes, then (in a row) to its `short`
  form. A label (or a list row) that still doesn't fit whole is cut with an ellipsis, keeping
  at least `metrics.Label.minChars` characters, rather than dropped: in a stack of agents the
  label is how you tell them apart. _Proposed:_ in a row the label is the last thing to give:
  the value first steps down through the row sizes (a third's, a quarter's, then the strip's
  15 and 14; no size outside the scale) and takes its `short` form, and only when the full label
  still doesn't fit beside the smallest value does the label go: its `short` form (agents: the
  project name without the branch), else a cut that keeps every character that fits (not just
  `minChars`, which stays the floor). At the strip a label's short form still comes first, except for a "project · branch" label: that one shows whole when it fits. When label and value fit at the large size nothing changes.
- **Time values are fitted in their widest form:** a value or detail with a `$countdown` or
  `$elapsed` is measured (for its size, a cut, a drop) as its shape with every digit at the
  font's widest digit, never as this second's digits, so it keeps its size and never flips
  between cut and whole while it ticks. Every number after the first counts as two digits
  (`3m 5s` is measured as `#m ##s`), so the shape only grows when the leading number gains a
  digit or the unit changes (at 10 s, 1 min, 10 min, 1 h, …). A time is one word (it never
  wraps), and a detail that ends with one is cut before it: `Bash · git pu… · 3m 30s`, the time
  whole. Digits are still drawn proportional; only the measuring is fixed. Reference:
  `timeShape` in `packages/schema/src/time.ts` and `widest`/`fit` in the lab's `layout.ts`; the
  Rust core follows the same rule.
- **One line for a word or two:** a value of up to `metrics.Value.oneLineWords` words takes a
  smaller size on one line before it wraps ("Needs you"); wrapping is for questions.
- **Where, by type:** full and half stack top to bottom: steps, result disc, handoff glyph,
  shrimp, label, short code, value + unit, bar, details, list, trend, toggle, buttons. At half
  the shrimp moves beside the label and value, and the result disc sits before the value. The
  shrimp never takes width the label needs: a label too long to sit beside it gets the full
  width and the shrimp moves beside the value alone, at its half size or its third size if
  the value's lines are that tall; otherwise it drops.
  Below a half, one row: `[shrimp] label or next list row … [mark] value`, a thin bar or the
  steps under it, the edge at the bottom.
- **The label becomes an overline** (caps, 12) next to a list (`PACKING · 2/4`), steps, a short
  code, a wrapping value or a result disc at full.
- **Units:** a word unit (`min`) rides smaller in the accent; a symbol (`°`, `%`) at the value's
  size. In rows the unit takes the text colour.
- **The bar's edge form** runs along the straight part of the pane's bottom edge, between the
  corner radii, so a rounded corner never clips it.
- **Narrow panes** (columns of a horizontal stack, ≤ 100 wide) show only value and label,
  centred, at their own sizes (`profiles.square-240.narrow`).
- Glyph geometry (shrimp and its states, disc and marks, handoff glyph, phone mark) is shared
  data in `packages/schema/glyphs.json`, lifted from the boards.

## Type scale

Fonts are baked on the device at exactly these sizes, so the scale is a small fixed set per pane
size (design units; the OS takes the largest that fits). Lifted from the boards, with near
duplicates merged (e.g. 64 and 58 → 60, 54 → 60, 38 → 36, 21 → 22) to keep the set of baked
sizes small.

| Style      | Weight, tracking    | full              | half           | third    | quarter  | strip |
| ---------- | ------------------- | ----------------- | -------------- | -------- | -------- | ----- |
| value      | 700, −0.03 em       | 96 72 60 44 36 28 | 60 48 40 32 22 | 28 24 22 | 24 22    | 15 14 |
| unit       | 700                 | 36 22             | 22             | as value | as value | –     |
| label      | 600                 | 16                | 15             | 15       | 15       | 14 13 |
| overline   | 700, +0.08 em, caps | 12                | 12             | –        | –        | –     |
| detail     | 500                 | 16                | 15             | –        | –        | –     |
| list row   | 600                 | 20                | 20             | 20       | 17       | –     |
| button     | 600                 | 17                | 17             | –        | –        | –     |
| short code | 700, +0.02 em       | 72                | 60             | –        | –        | –     |

## Element catalog

Eighteen parts, each with the size at which it drops out (`R3Elements.png`, `R4Elements.png`).

| Element      | Rule                                                                             |
| ------------ | -------------------------------------------------------------------------------- |
| label        | stays down to the strip                                                          |
| value        | number, time or one word; never drops, only scales                               |
| unit         | rides on the value; drops at the strip                                           |
| detail       | one dim line; full and half only                                                 |
| bar          | thins at a third; becomes the pane's bottom edge below that                      |
| edge gauge   | the screen border as a gauge; full screen only, an occasional touch, not a theme |
| steps        | up to seven segments; drops below a third                                        |
| list row     | four at full, two at half, the next one below that                               |
| toggle       | becomes the words on / off below a half                                          |
| choice       | two buttons; half or larger                                                      |
| shrimp       | four states: idle, working, asleep, asks; drops below a third                    |
| trend        | up to twelve bars; full and half only                                            |
| result       | check or cross in a disc; a bare mark below a half                               |
| celebrate    | happy shrimp and confetti; full screen only, ends a flow                         |
| code to scan | QR, always black on white; full screen only                                      |
| short code   | up to six characters to compare; full and half                                   |
| handoff      | device-to-phone glyph; a phone mark below a half                                 |
| phone option | either choice button can send the step to the phone                              |

## The shrimp

A component of the kit, not the theme (`R2Shrimp.png`). Liked: the thought bubble, sparkles,
shrimp segments as a progress indicator, the celebrating shrimp with confetti, the pale "oops"
shrimp. It stands in for the agent, fills empty states (`All clear`), counts steps, and shows
up at boot (`openshrimp` wordmark) and at night (dimmed).

## Pairing and handoff

QR code as the entry point for pairing, then a short code to compare, ending in the celebration
(`R4Handoff.png`). A step that moves to the phone shows the handoff glyph and stays calm while
you are away; the answer comes back as a result.

## Proposed, not yet confirmed by the user

- Confetti only ends a flow; a background task finishing gets a quiet white "Done".
- A handed-off step stays black, not orange.
- The shrimp mostly delivers good news; the "oops" shrimp is the optional exception (the user
  likes it).

## Known open points

- Whether strips of 27–34 units are readable at arm's length on the real device (test early).
- The checklist is the least smooth widget under the one-layout rule (list at full, "next item
  - count" at a third, "Packing 2/4" at strip).
- Choice buttons assume touch (the board has touch; confirm it feels right).
- The QR codes in the boards encode placeholders (`OPENSHRIMP://PAIR/7K2-94Q`, `OPENSHRIMP://PR/482`).
- Bar tracks on the white and orange surfaces appear on no board; the lab picked track on white
  and track on orange (above). Check them on the device.
- The value weight: round 3's ladder uses 600 at full and half, every later board 700;
  `tokens.json` uses 700.
- The pale "oops" shrimp (`R4Outcome.png`) is not a shrimp state in the catalog yet (proposed,
  not confirmed).
- Fixed in the lab: the timer's edge line in `R3Ladder.png` is no longer clipped by the rounded
  corner (it runs between the corner radii).
- Decided in the lab: the "working" surface is `#2A2826` (palette A, `R2Status`). The working
  panes in `R3Stack.png` (`#1A1816`) are superseded: calm 2 is the calm alternation, and a
  working pane must not look like a calm one.
- The four-column stack has its own sizes now (value 26 or 22, label 14); the OS still has to
  use them.

## Superseded (do not carry forward)

- The 2 × 2 "Quad" frame in `R2Split.png` and the 2 × 2 "four states" tile in `R2Shrimp.png`.
- The blue in `Signal.png`.
- The working panes drawn in calm 2 (`#1A1816`) in `R3Stack.png` and
  `R4Outcome.png`: working is `#2A2826`.
- Round-1 directions not picked up: `DotMatrix`, `Terminal`, `Instrument`, `Headline`. The
  favourites were Ember (`Main.png`), Signal and Shrimp (`Mascot.png`); `Perimeter` survives only
  as the edge gauge.

## Board index

Most relevant first: round 4 (`R4Outcome`, `R4Handoff`, `R4Elements`, `R4Motion-frame1..4`),
round 3 (`R3Stack`, `R3Ladder`, `R3Elements`, `R3Motion-frame1..5`), round 2 (`R2Split`,
`R2Motion-frame1..5`, `R2Status` (palette A chosen), `R2Shrimp`), round 1 (`Main`,
`Perimeter`, `Signal`, `Mascot`, `DotMatrix`, `Terminal`, `Instrument`, `Headline`).
