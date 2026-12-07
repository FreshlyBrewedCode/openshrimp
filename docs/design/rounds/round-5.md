# Round 5: information hierarchy (first pass)

> For [#27](https://github.com/FreshlyBrewedCode/openshrimp/issues/27). Four directions and
> today's design, each on the same five screens, to pick one or a mix. Nothing here is decided:
> the design README, the catalog and the tokens stay as they are until the pick.

The complaint from the first playtest: on 240 units the big state word ("Working", "Done")
repeats what the surface colour already says, the name takes a lot of room, the shrimp comes
and goes with the length of the name, and with apps and the assistant on the same screen
nothing says what kind of thing a pane is or who made it.

## The boards

One overview per direction (all screens, plus its answers to the four questions of the issue):

| Board                               | Direction                 |
| ----------------------------------- | ------------------------- |
| [`R5Today.png`](png/R5Today.png)       | 0 · Today (the baseline)  |
| [`R5Name.png`](png/R5Name.png)         | A · Name first            |
| [`R5Rail.png`](png/R5Rail.png)         | B · Icon rail             |
| [`R5Headline.png`](png/R5Headline.png) | C · Headline              |
| [`R5Crew.png`](png/R5Crew.png)         | D · Crew                  |

One comparison per screen, all directions side by side:

| Board                                 | Screen                                                              |
| ------------------------------------- | ------------------------------------------------------------------- |
| [`R5Screen1.png`](png/R5Screen1.png)  | one agent, full screen, working (tool and elapsed time)             |
| [`R5Screen2.png`](png/R5Screen2.png)  | two agents split: `api · fix-auth` working, `shrimp-firmware · main` done |
| [`R5Screen3.png`](png/R5Screen3.png)  | three panes: an agent working, an agent that asks, a reminder       |
| [`R5Screen4.png`](png/R5Screen4.png)  | six widgets: three agents, a timer (open), a reminder, unread mail  |
| [`R5Screen5.png`](png/R5Screen5.png)  | done, failed, and a warning and an info                             |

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
