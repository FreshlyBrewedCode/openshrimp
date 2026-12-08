# Round 5: information hierarchy (first pass)

> For [#27](https://github.com/FreshlyBrewedCode/openshrimp/issues/27). Four directions and
> today's design, each on the same five screens, to pick one or a mix. Nothing here is decided:
> the design README, the catalog and the tokens stay as they are until the pick.
>
> **The pick is made.** The second pass, with the rules and the list of changes, is at the end:
> [Refined direction](#refined-direction-second-pass).

The complaint from the first playtest: on 240 units the big state word ("Working", "Done")
repeats what the surface colour already says, the name takes a lot of room, the shrimp comes
and goes with the length of the name, and with apps and the assistant on the same screen
nothing says what kind of thing a pane is or who made it.

## The boards

One overview per direction (all screens, plus its answers to the four questions of the issue):

| Board                                  | Direction                |
| -------------------------------------- | ------------------------ |
| [`R5Today.png`](png/R5Today.png)       | 0 · Today (the baseline) |
| [`R5Name.png`](png/R5Name.png)         | A · Name first           |
| [`R5Rail.png`](png/R5Rail.png)         | B · Icon rail            |
| [`R5Headline.png`](png/R5Headline.png) | C · Headline             |
| [`R5Crew.png`](png/R5Crew.png)         | D · Crew                 |

One comparison per screen, all directions side by side:

| Board                                | Screen                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------- |
| [`R5Screen1.png`](png/R5Screen1.png) | one agent, full screen, working (tool and elapsed time)                   |
| [`R5Screen2.png`](png/R5Screen2.png) | two agents split: `api · fix-auth` working, `shrimp-firmware · main` done |
| [`R5Screen3.png`](png/R5Screen3.png) | three panes: an agent working, an agent that asks, a reminder             |
| [`R5Screen4.png`](png/R5Screen4.png) | six widgets: three agents, a timer (open), a reminder, unread mail        |
| [`R5Screen5.png`](png/R5Screen5.png) | done, failed, and a warning and an info                                   |

Pane sizes follow today's scene policy: an ask opens its pane and the others fold to strips of
34 (screen 3); six widgets are one open pane of 60 and five strips (screen 4). The sources are
generated: `node r5-boards.cjs` writes `boards/R5*.dc.html` (the same device frames appear on an
overview and a comparison), and `render.sh` runs it before rendering.

## The directions

### 0 · Today

The hero of an agent is a state word, the name is a label, the shrimp shows where it fits
(`packages/hub/src/agents.ts`). Kept as the baseline. What the screens show: "Working" and the
grey surface say the same thing; `shrimp-firmware · main` loses the shrimp that `api · fix-auth`
keeps; a reminder and an agent are both "label left, word right"; a warning and an info have no
mark and look alike.

### A · Name first

- **Idea:** the surface already says the state, so no word repeats it. The hero is the thing's
  own name or number; the line under it is what is new (tool and time, the outcome, the
  question). No new icons.
- **Cost:** a long name is a small hero (`shrimp-firmware` only fits at 22, `api` at 60). Kinds
  are told apart only by their words, so a reminder and a timer still look alike. Working
  (grey) against calm (black) has to carry on colour alone. A warning and an info stay
  unmarked.
- **Changes:** the smallest. Agent widget: Value = project, Label = branch, Detail = tool ·
  elapsed, a Result when done or failed. Drop table: Shrimp shows at full only (so two agents
  always look alike). Catalog: no new element; one prompt rule ("never a state word as the
  Value") and a check of mark against status.

### B · Icon rail

- **Idea:** every widget wears a kind icon in the same place at every size (the shrimp for any
  agent, a bell, a timer, an envelope), and an outcome is a badge on it. Colour says how
  urgent, the icon says what, words only name it.
- **Cost:** the icon takes width, so in a half the name is 22 and wraps instead of growing; the
  elapsed time or a mark is all that is left of "what is it doing" below a half. The shrimp
  loses its states (one glyph in the text colour; the face survives only in Celebrate and the
  empty state). A set of about ten icons to draw and bake, and a heavier cut of the shrimp
  below 24 units. An app has to pick from that set.
- **Changes:** catalog: `Widget` gets `kind`; `Shrimp` becomes the kind icon; `Result` gets
  `warning` and `info` (and the question badge for asks). Drop table: the icon shows at every
  size (76, 54, 22, 22, 18) and never yields to the label. Agent widget: Label = project,
  Value = elapsed or nothing, Detail = tool.

### C · Headline

- **Idea:** each pane is a small news item: a byline the OS draws (kind icon, name, since
  when) and a headline the widget writes in plain words ("Running tests", "Tests pass",
  "Delete the dist folder?"). Words carry it; icons only sign it.
- **Cost:** the most to read, and two texts compete in a strip (a headline shortens, then a
  long name is cut: `shrimp-firm…`). The icons are 14 to 16 units, too small to tell kinds
  apart at arm's length. The headline is only as good as whoever writes it: the hooks know a
  tool name, not a sentence, so the hub needs a table from tools to phrases.
- **Changes:** catalog: `Widget` gets `source` (kind, name) and `since`; a Value may be a short
  sentence and then needs a `short`; `Result` gets `warning` and `info`. Drop table: a byline
  row at every size; Shrimp leaves the panes. Agent widget: name and elapsed move into the
  byline; the hub turns the last tool into a phrase.

### D · Crew

- **Idea:** widgets of one kind share a pane. Agents become a crew: each one a tile in its
  status colour (grey works, white is done, orange asks). Whoever has news or a question steps
  out into a pane of its own. Six widgets fit four panes, with no accordion.
- **Cost:** it bends two rules on purpose: "one widget, one pane" and "the surface travels
  with the widget" (it holds only for a pane of one; in a crew the colour shrinks to a tile,
  which is much less visible from across the room). With three agents the names are gone until
  you open the crew. The scene policy gets a second level (groups), the largest piece of work
  here.
- **Changes:** scene policy and protocol: group panes (an ADR). Catalog: `Widget` gets `kind`.
  Drop table: a tile form at every size. Agent widget: Label = project, a status and a Detail;
  the hub no longer writes a Value.

## Recommendation

**B as the base, with A's rule, and C's headline only where it already exists.**

- Take B's fixed icon slot: it is the one answer that fixes all three complaints at once (what
  kind of widget, who made it, and two agents that look different), and it survives the strip.
- Take A's rule with it: a widget never writes a state word. For an agent the text is its
  name; the freed line is what is new.
- Keep the headline for the two cases that are already sentences: an ask (the question) and an
  outcome worth words. Do not make every working agent write one.
- Take the two new marks in B's shape language (a triangle and a ring: told apart by shape, not
  colour), and the mark-against-status table, so an orange pane with a check is rejected.
- Leave D for later, as a scene-policy experiment once more than three agents on screen is a
  daily case; its tiles are compatible with B's icons.

This is a judgement from renders. Whether an 18-unit shrimp and 14-unit strip text read at
arm's length is exactly what the panel has to answer (the C6 epic of this iteration).

## Open questions for you

1. **The hero of an agent pane:** its name (A, B, D) or what it is doing (C)? Or the name in
   stacks and the activity at full screen?
2. **The shrimp:** may it give up its states (colour and eyes) to become the fixed agent icon,
   with the face kept for Celebrate, "All clear" and boot?
3. **The assistant and watched agents:** both a shrimp? If they should differ, how (the
   assistant orange, watched agents in the text colour)?
4. **Warning and info:** worth two more marks, and is the triangle acceptable although it is
   the conventional warning sign in a language that avoids conventions like red and green?
5. **Branch:** B and D drop it below full screen, A and C keep it small. Is the project alone
   enough to tell two agents apart (two sessions in one repo)?
6. **Who picks the kind icon of an app:** the assistant that writes the app, from the fixed
   set, or the user?
7. **The crew (D):** interesting enough to try in the simulator, or off the table?

## Notes

- `flatten.js` became `flatten.cjs`: the repo's `package.json` is `"type": "module"`, so
  `render.sh` could not run it any more.
- A full `render.sh` re-renders the older boards as well; a few of them (the `R4Motion` frames,
  once `Terminal`) came out with different bytes and were left at their committed versions.

---

# Refined direction (second pass)

> The pick after the first pass ([#27](https://github.com/FreshlyBrewedCode/openshrimp/issues/27),
> two comments): **C · Headline as the base**, with **B's kind icon and state badge** as a
> building block of the whole system and **D as a multi-entity grid**. This section is a proposal
> to say yes or no to. Nothing is implemented: the design README, the catalog, the tokens and the
> code are untouched until then.

## The refined boards

Generated by `r5b-boards.cjs` (`render.sh` runs it). Every frame is laid out by the rules below
with the real advances of Space Grotesk, so what a board shows as cut or dropped is what the
rules give; the line under each pane on the size boards says what gave way.

| Board                                                                      | Shows                                                                      |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [`R5bSizes.png`](png/R5bSizes.png)                                         | the single-agent widget: five pane sizes × six statuses                    |
| `R5bLenWorking`, `Ask`, `Done`, `Failed`, `Warning`, `Info` ([png/](png/)) | each status with short, medium and long names and headlines                |
| [`R5bCompare.png`](png/R5bCompare.png)                                     | screens 1 to 4: today and refined                                          |
| [`R5bOutcomes.png`](png/R5bOutcomes.png)                                   | screen 5: done, failed, warning, info; today and refined; in small panes   |
| [`R5bMixed.png`](png/R5bMixed.png)                                         | agents, a timer, a reminder card and an unread count: kinds told apart     |
| [`R5bGrid.png`](png/R5bGrid.png)                                           | the multi-entity grid: 1, 2, 3, 4, 6, 9, 12 agents; the state shrimps      |
| [`R5bGridHalf.png`](png/R5bGridHalf.png)                                   | the grid in a half pane, with the verdict                                  |
| [`R5bIcons.png`](png/R5bIcons.png)                                         | the sixteen kind icons, the badge on five surfaces, mark × status          |
| [`R5bMoments.png`](png/R5bMoments.png)                                     | the ask in a half and a third, the answered state, the toast (exploratory) |

## The rules

### What a pane says, in order

1. **How urgent:** the surface (calm, working, notice, needs you). Unchanged.
2. **What kind of thing, and its state:** the **kind icon** with a **state badge**, always the
   first thing in the pane, at the same size and place from the full screen to the strip.
3. **What is happening:** the **headline**, a short phrase in plain words (at most 40
   characters), or for a widget that measures something the **value** (a number, a time). The
   headline is the hero at every size.
4. **Whose it is:** the **name** (for an agent the project, one field, no branch), next to the
   icon. Together with the time this is the **byline**, drawn by the OS.
5. **Since when:** the time, at the right end of the byline.
6. **Detail:** one dim line, full screen only.

A widget never writes a state word ("Working", "Done"): the surface and the badge say it.

### The byline

`[icon 22 + badge 12]  9  name (15, weight 600, text colour) … time (14, weight 500, dim)`,
22 units high. It gives way in this order: the time takes its short form (minutes: `2m 14s` →
`2m`), the time drops, the name is cut with an ellipsis. A ticking time reserves its widest form
as today, in both forms.

### What shows at each size

Widths are the 180 units between the paddings; "usable" is the height between today's paddings.

| Size (usable) | Headline widget                                                                     | Value widget                   |
| ------------- | ----------------------------------------------------------------------------------- | ------------------------------ |
| full (180)    | byline; headline 44, 36 or 28 on up to 3 lines (4 at 28); detail if 28 units remain | byline; value 72; detail       |
| half (87)     | byline; headline 32 on one line, else 28 or 22 on two                               | byline; value 48               |
| third (58)    | byline; headline 28 or 22 on one line                                               | one row: icon, name … value 28 |
| quarter (42)  | byline; headline 17 on one line                                                     | one row: icon, name … value 24 |
| strip (26)    | one row: icon, name … headline 15, or the time, or nothing                          | one row: icon, name … value 15 |

- **The headline takes the largest size at which it fits whole**; at the smallest size it is cut
  at the end of its last line with an ellipsis (the same cut as today's labels).
- **Drop order, the same everywhere:** detail › the seconds of the time › the time › the headline
  steps down its sizes › the headline is cut › the name is cut.
- **In a strip the headline goes before the name is touched:** it shows whole or cut while at
  least ten of its characters fit beside the full name; otherwise the time takes its place if it
  fits; otherwise the right side is empty and the badge alone says the state. The name is cut
  only when it does not fit alone (more than about 18 characters).
- **An outcome or a notice at full screen** (a check, cross, warning or info badge) takes B's
  form: the icon at 56 with a 25 badge, under it the name with the time at the right, then the
  headline (44 or 36 on two lines, 28 on three) and the detail if 24 units remain. This is the one
  place where the icon is not 22. In every smaller pane it is the ordinary byline.
- Nothing on the device is smaller than 14 units. The first pass's 12-unit caps overline is gone
  from these widgets.

### Asks: the buttons never drop

| Room                                         | Form                                                                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| full                                         | byline; question 36 (2 lines), 28 or 22 (3 lines); buttons 46. A question still cut takes 22 on 4 lines and buttons of 40. |
| an opened pane (≥ 120 usable, e.g. 168 high) | byline; question 28 or 22 on two lines; buttons 40                                                                         |
| half (87 usable)                             | no name, no time: the icon, and beside it the question at 17 or 15 on two lines (36 high); 7; buttons 40. Total 83.        |
| third (58 usable)                            | the icon and the question at 15 on one line (22 high); 2; buttons 34 with 8 between. Total 58.                             |
| quarter, strip                               | no buttons: the ordinary row with the question badge                                                                       |

- Button labels are 17 units; when the longer one does not fit its button with 8 units each side
  they are both 15 (always 15 in a third). The catalog's 10 characters fit at 15.
- **Scene policy (proposed):** the OS never leaves an unanswered ask below a third on its own.
  In a stack of three or more it opens it, as today. In an accordion of six the opened ask takes
  80 units and the five strips 30 each (instead of 60 and 34), see `R5bMixed`. An ask sits in a
  quarter or a strip only when the user opened another pane, or while another ask holds the
  buttons.
- **Device buttons (proposed):** while exactly one unanswered ask shows its buttons, the left
  button picks the first option and the right one the second; the middle button still focuses.
  With two asks showing buttons, the device buttons move between panes as usual.
- **Answered:** the chosen button is filled and wears a check before its label (the check alone
  when both do not fit), the other one is dimmed to an opaque muted colour of its surface; it
  stays for one second (`ANSWERED_MS`, as today).

### The icon and the badge

- **One size:** the kind icon is 22 units in the byline and in every row, on every surface. The
  badge is 12 units with a ring of 1.5 in the surface colour, 5 units out to the right of the
  icon's box and 4 below it. Larger icons (the full-screen outcome, the grid's tiles) take a badge
  of 44 % of their size.
- **Colours:** icon and badge are the text colour, the mark is cut in the surface colour. The
  cross is the accent (orange with a black cross; on the orange surface black with an orange
  cross), and with a cross the icon is drawn in the dim colour. The info is hollow (a ring). All
  fills are opaque; nothing needs blending.
- **Sixteen kinds** in one style (solid shapes on a 24 grid, details cut out in the surface
  colour, the weight of the shrimp): `agent` (the shrimp, the hero icon), `timer`, `reminder`,
  `calendar`, `mail`, `message`, `list`, `home`, `light`, `climate`, `weather`, `music`, `lock`,
  `chart`, `device`, `app` (the fallback). The assistant picks one when it writes an app; the
  user may override it.
- **The shrimp in a byline** is the plain glyph in its heavier cut (thicker antennae, a larger
  eye), with no states. State shrimps live in the grid; the assistant's own (orange) shrimp only
  in the celebration and the toast.

**Which mark may go with which status** (the validator rejects the rest):

| Mark             | calm       | working | notice | needs you | For an agent                        |
| ---------------- | ---------- | ------- | ------ | --------- | ----------------------------------- |
| none             | yes        | yes     | yes    | yes       | working, idle                       |
| check            | once quiet | no      | yes    | no        | done                                |
| cross            | once quiet | no      | yes    | yes       | failed                              |
| warning triangle | once quiet | no      | yes    | yes       | a warning                           |
| info ring        | yes        | no      | yes    | no        | an info                             |
| question         | no         | no      | no     | yes       | set by the OS: an unanswered Choice |

"Once quiet": a notice the OS has let go quiet keeps its mark on the calm surface; a widget
cannot ask for it. The boards draw **failed** on black with the orange cross, as round 4 and the
first pass did (a notice with the black surface).

### The multi-entity grid

> Not approved by the user in this form (the tiles). Three new directions:
> [round-5-grid-overlay.md](round-5-grid-overlay.md).

One widget, one pane, one tile per entity. The tile is a rounded square in the entity's status
colour (grey works, white is news, orange asks, calm 2 is quiet) holding its icon, with the state
badge on the tile's corner, ringed in the pane's black. For agents the icon is a **state shrimp**
(working: bubbles; asks: a thought; done: sparkles; failed: pale with a drop; idle: asleep).

| Entities | Full screen                                           | Half pane                           |
| -------- | ----------------------------------------------------- | ----------------------------------- |
| 1        | tile 88, name 28, status text 16 on two lines         | tile 64, name 20, text 15           |
| 2        | two rows: tile 64, name 20, text 15 on two lines      | two rows: tile 38, name 15, text 14 |
| 3        | three rows: tile 48, name 17, text 14 on one line     | one row of tiles 40 and a caption   |
| 4        | **the breakpoint:** 2 × 2, tile 64, names 14, no text | one row of tiles 40 and a caption   |
| 5–6      | 3 × 2, tile 54, and a caption                         | two rows of tiles 40 (up to 8)      |
| 7–9      | 3 × 3, tile 54                                        | 6 × 2, tile 26                      |
| 10–12    | 4 × 3, tile 40, and a caption                         | 6 × 2, tile 26                      |
| 13–16    | 4 × 4, tile 40; beyond 16 the last tile is a count    | not shown: the one-line form        |

- The caption is one line where a row is free: the most urgent entity ("docs asks") at the left,
  the count at the right.
- Tiles keep their order (by arrival), so a tile keeps its place when its state changes.
- Below a half the grid is one row: the kind icon, "6 agents", and a badge with a number for each
  state that matters (questions, failures, done).
- The grid has no buttons. A question still arrives as the single-agent ask (a peek, then a
  split) while its tile turns orange.
- Which agent widget shows (one headline widget per agent, or one grid) is configuration of the
  agents integration, not scene policy.
- The state shrimps read down to a tile of about 48; at 40 and 26 colour and badge carry.

**Verdict on the grid in a split pane: allow it in a half, not below.** Up to eight agents a half
holds tiles of 40, the size twelve agents get at full screen, so nothing smaller has to be read.
From nine the tiles are 26 and the grid is a status light rather than a view: acceptable, because
the alternative is no grid at the one moment it has to share the screen, when a question arrives
as its own pane. Below a half it is not a grid any more (the one-line form).

### The toast (exploratory)

> Not superseded after all: the user chose an overlay (the "shrimp popup") as a **separate**
> element and left the toast as it is. See
> [round-5-grid-overlay.md](round-5-grid-overlay.md#against-the-toast).

One first idea on `R5bMoments`: the assistant's orange shrimp leans in from the lower left corner
with a speech bubble (16 units, up to three lines), in a pane of 96 that rises like a peek while
the screen above makes room. Not designed further: how long it stays, whether a button dismisses
it and whether it may carry one action are open.

## What changes

**Base** = needed for the refined single-agent widget and the comparison screens. **Later** =
can follow.

### `packages/schema`: the catalog

| Element                                                                                                         | Change                                                                                                                                                                                                                                                                                                                       | When  |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `Widget` (root)                                                                                                 | new props: `kind` (one of the sixteen, default `app`), `mark` (`check`, `cross`, `warning`, `info`; optional; `question` is not settable, the OS draws it while a `Choice` is unanswered), `since` (a time: a `$elapsed` binding or a short text such as `now`). The validator checks `mark` against `status` (table above). | base  |
| `Label`                                                                                                         | stays, and becomes the byline's name: drawn beside the kind icon at every size, cut last. `short` goes (the name is cut, never swapped); for agents it holds the project only.                                                                                                                                               | base  |
| `Headline`                                                                                                      | **new:** `text` up to 40 characters, a phrase in plain words. The hero of a widget that has no `Value`; never drops; wraps and steps down as above. A widget has a `Headline` or a `Value`, not both. An ask's question is a `Headline`.                                                                                     | base  |
| `Value`                                                                                                         | stays for numbers, times and single words that are measurements (a count, `open`). No longer holds questions or state words; `short` goes with them.                                                                                                                                                                         | base  |
| `Detail`                                                                                                        | changes: full screen only (today also half).                                                                                                                                                                                                                                                                                 | base  |
| `Choice`                                                                                                        | changes: shows down to a third (today: half); button heights 46, 40, 34; label 17 or 15; the answered state gets the check.                                                                                                                                                                                                  | base  |
| `PhoneOption`                                                                                                   | follows `Choice`.                                                                                                                                                                                                                                                                                                            | base  |
| `Shrimp`                                                                                                        | goes as an element: the agent's shrimp is `kind: "agent"`; its four states move to the grid's entities.                                                                                                                                                                                                                      | base  |
| `Result`                                                                                                        | goes as an element: it becomes `Widget.mark`, with `warning` and `info` added.                                                                                                                                                                                                                                               | base  |
| `Entities`                                                                                                      | **new:** the grid. `items`: up to 16 of `{ name, status, mark?, text?, state? }` (`state` picks the state shrimp for agents: working, asks, done, failed, idle); the widget's `kind` is the icon of every tile.                                                                                                              | later |
| `Unit`, `Bar`, `EdgeGauge`, `Steps`, `List`, `Toggle`, `Trend`, `Celebrate`, `ScanCode`, `ShortCode`, `Handoff` | stay as they are. Their widgets get the byline through the root and the `Label`.                                                                                                                                                                                                                                             | –     |

That is 18 elements today, 17 after the base (`Shrimp` and `Result` go, `Headline` comes), 18
with the grid. `SCHEMA_VERSION` goes to 2; the prompt's rules change with it (no state words;
write a headline; pick a kind).

### `packages/schema/tokens.json`

| Change                                                                                                                                                                                                                       | When  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| type: a `headline` style (700, −0.03 em, line height 1.05) with sizes full 44 36 28, half 32 28 22, third 28 22, quarter 17, strip 15; inside an ask 36 28 22 (full), 28 22 (opened), 17 15 (half), 15 (third)               | base  |
| type: `name` 15 (600) and `time` 14 (500) for the byline at every size; `button` 17 15                                                                                                                                       | base  |
| type: the `overline` (12 caps) is no longer used by headline widgets; `value` keeps today's sizes, except full and half for a value under a byline (72, 48)                                                                  | base  |
| new sizes to bake: 32 (700), 17 (700), 14 (500). 44, 36, 28, 22, 15 exist.                                                                                                                                                   | base  |
| drop table: `Headline` shows at every size; `Detail` full only; `Choice` `buttons` down to a third; `Shrimp` and `Result` rows go                                                                                            | base  |
| metrics: `Icon` (size 22, gap 9, large 56), `Badge` (12, ring 1.5, offset 5 and 4, large 44 %), `Byline` (height 22, gap below: 10, 5, 3, 1), `Choice.height` (46, 40, 34), `Headline.maxLines`, `Headline.minStripChars` 10 | base  |
| metrics: `Entities` (tile sizes 88, 64, 54, 48, 40, 38, 26; the breakpoints)                                                                                                                                                 | later |
| a muted colour per surface for the dimmed button (opaque): `#5A5652` on black and calm 2, `#6E6964` on grey, `#B4AEA6` on white, `#C9502C` (track on orange) on orange                                                       | base  |

### `packages/schema/glyphs.json`

| Change                                                                                                               | When                                                                        |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| the sixteen kind icons (`kind.*`), with `body` and `cut` colours; the shrimp's heavier cut as `kind.agent`           | base: `agent`, `timer`, `reminder`, `mail`, `device`, `app`; the rest later |
| the five badges on a 48 core with a 6 ring: `badgeCheck`, `badgeCross`, `badgeWarning`, `badgeInfo`, `badgeQuestion` | base                                                                        |
| `disc*` and `mark*` go with `Result` (the answered check keeps `markCheck`)                                          | base                                                                        |
| the five state shrimps (eyes and extras over the shrimp's body)                                                      | later, with the grid                                                        |

The geometry is in `r5b-boards.cjs` (`KIND`, `badge`, `stateShrimp`) and can be lifted from there.

### The agent widget and the agents API (`packages/hub/src/agents.ts`)

| Change                                                                                                                                                                                                                                                                                                | When                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| report: `project` (one field, replaces `label`; no branch), `headline` (plain words, at most 40 characters), `state` gains `failed` (and `warning`, `info` for notices from the harness), `detail` and `startedAt` as today. `label` stays accepted for a while and is read as the project up to `·`. | base                 |
| widget: `Widget { status, kind: "agent", mark, since }`, `Label` = project, `Headline` = headline (for an ask: the question), `Detail` = the last tool, a `Choice` when it asks. No `Value`, no `Shrimp`.                                                                                             | base                 |
| without a headline (an integration that does not summarise yet) the hub writes a plain fallback from what it knows: the last tool as a phrase, else "Working"; this is the only place a state word survives                                                                                           | base                 |
| the Claude Code integration summarises the thread title into the headline with a small model, at most once per turn                                                                                                                                                                                   | later (its own task) |
| the grid: a setting of the agents integration ("one widget per agent" or "one grid"); in grid mode the hub shows one `Entities` widget and still an ask widget per open question                                                                                                                      | later                |

### The device protocol and the scene policy

- **Protocol:** nothing new on the wire for the base. Widgets travel as specs, so the new props
  and the `Headline` come with schema version 2, and a device on version 1 is told so by the
  version. The answered state is drawn by the device as today.
- **Scene policy** (`packages/os`, later the Rust core), base: an opened ask in an accordion
  takes 80 units; an ask is never left below a third by the OS; the left and right buttons answer
  the one visible ask. Later: the toast as a kind of peek.
- **Layout** (the lab's `layout.ts`, the Rust core): the byline, the headline's fitting, the ask
  forms, the strip's right slot. The morph keys gain `icon`, `badge`, `name`, `time` and
  `headline`; they exist at every size, so they move and scale instead of fading.

## Open questions only the panel can answer

1. **The 12-unit badge** (about 2 mm): do check, cross, triangle, ring and question read at
   arm's length, or does the strip need a 14 badge on a 24 icon?
2. **The 22-unit shrimp** in its heavier cut against the solid icons: is it still a shrimp, and
   is its weight even with the others?
3. **Headline sizes:** is 17 at a quarter and 15 in a strip enough for a phrase, and does 22 on
   two lines in a half read better than 28 cut?
4. **The byline's text:** the name at 15 and the time at 14 in the dim colour on the grey surface.
5. **The ask in a third:** buttons of 34 with 15-unit labels and a question at 15 on one line.
6. **Strips of 30** (the accordion with an opened ask): 22 icons with a 4-unit margin.
7. **The pale icon with the orange cross on black:** does failed read as failed, or should it be
   white like other news?
8. **The grid:** at which tile size the state shrimps stop reading (the boards say about 48);
   whether calm 2 tiles on black are visible at all; whether 26-unit tiles in a half are worth it.
9. **Cost:** a byline adds an icon, a badge and two short texts per pane; six strips are twelve
   more text runs than today. Measure a full redraw of the accordion.

Not for the panel, but still open: how you tell two agents in one project apart now that the
branch is gone; whether a working agent that has waited long should get a mark; the toast.
