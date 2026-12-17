# Round 12: an agent's question, in the grid and answered

> A design round for the device and, on one board, the phone app. It is built in the epic
> [#317](https://github.com/FreshlyBrewedCode/openshrimp/issues/317), on top of the grids per
> project ([#305](https://github.com/FreshlyBrewedCode/openshrimp/issues/305)). Today every agent
> that asks puts its own orange widget beside the grid, and they pile up. Here the question moves
> into the grid, and answering it becomes more than yes or no.
>
> **Decided on 2026-12-16: see [What the owner decided](#what-the-owner-decided).** The text and
> the boards below carry the decisions. What was added while drawing and nobody has decided yet is
> marked **proposed** and listed under [Proposed, not decided](#proposed-not-decided). No code,
> token or catalog changes. The rendered boards win over this text on how things look; the
> decisions win over the boards.
>
> **Taken as decided before the round:** the agent itself carries its question and the grid shows
> it; the middle button opens it on the whole screen; a widget that asks never stands below one
> that does not; a grid is an ordinary widget, one per project, so several can ask at once; a long
> question arrives as a short text and may be answered by voice.

## What the owner decided

2026-12-16.

| Point                       | Pick                                                                        | Changes against the recommendation                                                          |
| --------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1 · the asking grid         | **B**, the orange head: the question on orange, the roster on black         | **against the recommendation** (A). If B confuses in daily use, A is the way back           |
| 2 · the question opened     | **P**, two answers at hand, with the list and the spoken reply              | none                                                                                        |
| 2 · undo                    | **none**: an answer goes out at once                                        | **against the recommendation** (three seconds)                                              |
| 2 · how long a question stays | **as long as the agent asks**, a day later too                            | said more clearly: no timer ever takes a question away                                      |
| 2 · "Answer it there"       | **gone**, with "Yours, over there"                                          | **against the recommendation**: you just answer at the computer, and the question goes      |
| 3 · what counts as asking   | **the integration says so**, the hub never guesses from an agent's text     | **against the recommendation**: a finished agent is quiet news, whatever its last words are |
| 3 · where a question comes from | **the harness's own question tool**, else an ask tool of the hub's MCP server | **new**                                                                                 |
| 3 · "Later"                 | **back after 30 minutes**, only if the agent still asks                     | none                                                                                        |
| 4 · what travels            | **the whole question to the own hub**; its small model may shorten it       | an agent's last message is not needed any more                                              |
| 4 · several questions       | **all are sent, shown one after the other**                                 | **new**                                                                                     |
| 4 · a session that waits    | **never silently for the shrimp**; how an answer gets in is a spike (#319)  | **against the recommendation** (a switch for it)                                            |
| 5 · the first version       | **the grid asks, the middle button opens it, "Later"** (#318)               | without "Answer it there"                                                                   |

**The agent's real state always wins.** A question that was answered, or whose agent went on, leaves
the shrimp by itself and never comes back, not from "Later" either. Nothing else removes it.

## The boards

Look at them in this order. All projects, names and sentences are invented.

| Board                            | What it shows                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------- |
| [`R12Grid`](png/R12Grid.png)     | 1 · the asking grid, three directions: B decided, A the way back                |
| [`R12Moments`](png/R12Moments.png) | 1 · B in every moment: one to twelve agents, stepping, reading, going black   |
| [`R12Share`](png/R12Share.png)   | 1 · B beside others: halves, thirds, three projects, an app, the assistant      |
| [`R12Open`](png/R12Open.png)     | 2 · the question opened, three directions: P decided                            |
| [`R12Answer`](png/R12Answer.png) | 2 · P press by press, several questions in one ask, the first version           |
| [`R12After`](png/R12After.png)   | 3 · on its way, taken, the next question, answered at the computer, not delivered |
| [`R12Phone`](png/R12Phone.png)   | the whole text and the same answers in the phone app                            |
| [`R12True`](png/R12True.png)     | twelve frames at the panel's real size, 38.8 mm, with a bar to check by         |

The boards are written by `r12-boards.cjs` from the pieces of the earlier rounds: no new colour, no
new type size. Every device frame is the panel's 480 × 480 pixels.

# 1 · The asking grid

Three directions ([`R12Grid`](png/R12Grid.png)), each with one question, with three, and in a half
beside a timer:

- **A · The grid turns orange.** The whole widget is orange and its headline is the question. In the
  roster those who ask are black, the others step back.
- **B · An orange head (decided).** The question stands on orange, the roster stays on black with all
  its colours.
- **C · The list.** The questions are the rows, the roster is one line of words. You read all of them
  without a press, but at 15 units, and it is full with three.

**Why B:** it is the most useful one. The question stands out, and you still see how the others are: a
failed agent keeps its orange cross. **The price:** two colours in one widget, which no widget has
done before. Daily use must show whether that confuses. **The way back is A.** Only the drawing would
change; the question, the order and the buttons are the same in both. A's frames stay on the board.

**How it behaves** ([`R12Moments`](png/R12Moments.png)):

- **One agent in the project:** there is no roster, so the whole widget is the head. **From two on:**
  head and roster, with two rows of icons for seven to twelve.
- **Stepping:** the pointer starts on the oldest question. Right is the next question, then the other
  agents, then the next widget. The middle button opens what is pointed at.
- **The head has the colour of what it shows** (proposed): step on to an agent that does not ask, and
  it is black. The others still call in orange from the roster.
- **While you read nothing moves.** If another agent asks, its icon turns orange where it stands and
  the count goes up. A minute after your last press the order lands and the pointer goes back to the
  oldest question. Today it jumps to whoever changed last.
- **Waking:** each new question lights a dark screen once. New words for the same question do not, and
  neither does one that comes back from "Later" (proposed): it is orange when you look.
- **The orange goes** when nobody in the project asks any more, or with "Later". A question put off
  keeps a white question mark in the black grid.
- **It cannot be put away** while it asks. "Later" is the way.

**What counts as asking.** What the integration reports as a question, and nothing else. An agent that
has finished is white news, as today, even if its last sentence ends with a question mark.

**Beside other widgets** ([`R12Share`](png/R12Share.png)). Checked where B is hardest:

- **In a half beside a calm widget B fails without a rule.** The roster and a black timer below it run
  into one, and the icons could belong to either. **Rule 1 (proposed): a roster counts as a black
  pane, so the calm widget under it takes the second dark tone,** as two calm widgets on top of each
  other already do. Orange and black are then one widget and grey is the other. The two dark tones are
  close; whether the step is seen on the real panel must be tried.
- **Two asking projects in halves** need no rule: each orange head starts a new widget.
- **In a third there is no room for head and roster.** A calm grid is one line there, with its project's
  name (#320). **Rule 2 (proposed): below a half an asking grid is the head alone:** the whole pane
  orange, with its name, the count and the question on two lines. So two colours show only on the full
  screen, in a half and in the open pane of a stack.
- **Three projects in thirds:** one, two or all three may ask, and each says its name and its question.
- **In a quarter** the question has one line and is cut. **In a strip** it is the name, and "3 ask".
- With two questions on the screen a hold answers nothing until one of them is open.
- The assistant stands on top of everything, because you are talking to it. The grid waits, dimmed.

# 2 · The question opened

Three directions ([`R12Open`](png/R12Open.png)) on a permission, a choice of three and a long open
question:

- **P · Two answers at hand (decided).** The text has the screen, about 100 characters. The two
  likeliest answers are pills under the left and the right button: "Later" and "Reply", or "Deny" and
  "Allow". More than two options become a list.
- **L · One list.** Every question is a list of answers. One way for all, but the list takes half the
  room, so the long question shrinks to a headline.
- **T · Talk.** The shrimp asks in its bubble and listens at once. It needs a quiet room and a model
  that understands "the second one".

**The short text.**

- If the agent's words fit (about 100 characters), they stand there as they are.
- If not, the hub's small model writes a short version, in the agent's language. Without a model the
  text is cut at a word.
- **A permission shows the command itself**, never a summary. If it does not fit, the shrimp offers
  "Deny" but not "Allow" (proposed, not drawn): nobody should allow what they could not read.
- The options are the agent's own labels. Their explanations, and the whole text, are in the phone app
  ([`R12Phone`](png/R12Phone.png)). The shrimp never scrolls.

**The ways to answer** ([`R12Answer`](png/R12Answer.png)):

| Way       | With the buttons                           | By touch                    | What protects it                                |
| --------- | ------------------------------------------ | --------------------------- | ----------------------------------------------- |
| yes or no | hold left or right, 0.8 s                  | "Deny" by a tap, see below  | the hold, and 0.4 s in which a new card is deaf |
| a choice  | step, then middle                          | tap a row, tap it again     | nothing is picked at first                      |
| a reply   | hold right, speak, press, read, hold right | tap "Reply", "Done", "Send" | it shows what it heard; "Again" says it anew    |
| "Later"   | hold left                                  | tap "Later"                 | it comes back after 30 minutes                  |

- **An answer goes out at once** and cannot be undone.
- **"Allow" by the whole hold only, never by a tap (proposed).** The update questions of round 10 that
  hand over the firmware have the same rule. Without an undo a brush of the glass must not allow a
  command. #319 asks what else a permission needs.
- **Several questions in one ask** come one after the other. The byline of an opened question counts
  them, "1 of 2"; in the grid the same place counts the agents that ask (proposed). The agent gets all
  its answers together, after the last one. Leave before, and what you picked is kept (proposed).
- **Where more than one option may be picked,** the middle button sets a check, and "Send 2" after the
  options sends them (proposed).
- While you reply the card stays orange and no shrimp comes up: you are talking to the agent, not to
  the assistant. The speech becomes text on the hub, as today.
- Left alone for a minute, the opened card closes back into the grid. The question stays, orange. Words
  you spoke but did not send stay with it.

# 3 · What comes after

Board [`R12After`](png/R12After.png):

- **On its way, then taken.** "On its way" has no check. The check comes only when the agent has the
  answer. Where an integration cannot tell, the screen says "Sent", without a check.
- **The next question** of the same project comes by itself one second later. The middle button leads
  back to the grid.
- **You answered at the computer.** The agent reports that it works again, and the question is gone from
  the grid, without a message. Only if you have it open at that moment does the card say "It went on"
  for two seconds, and "Your words were not sent" if you were speaking. The first answer counts, always.
- **Not delivered.** After ten seconds without a sign the question is orange again, with "Again". If the
  session has ended, your words wait on the phone until you drop them.
- Nothing is sent a second time by itself.

# 4 · What an integration must report

In plain words, for any agent program:

1. **Who:** the session, its project, what it is working on.
2. **That it asks,** only while it really sits in its question tool. The hub does not look for questions
   in other text.
3. **The questions,** all of one ask, each with the whole text, its options with their explanations, and
   whether more than one may be picked. A new ask has a new id.
4. **That it goes on:** any other state ends the question.
5. **Later: how it can be answered** from outside, and that an answer sent by us has arrived.

**First the harness's own question tool.** Where a harness has none, **an ask tool on the hub's MCP
server** does the same: the agent calls it when it needs a person.

## What Claude Code can do

Read in its documentation on 2026-12-16 ([hooks](https://code.claude.com/docs/en/hooks),
[channels](https://code.claude.com/docs/en/channels)). What our plugin does today is in daily
use; **nothing else was tried.**

| We need                                 | Our plugin today    | What the documentation offers                                                                                             |
| --------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| that it sits in its question tool       | yes                 | yes: the tool is `AskUserQuestion`, with one to four questions                                                            |
| all questions and their options         | the first line only | **yes**: the hook gets all of it                                                                                          |
| that it went on                         | yes, the next state | yes                                                                                                                       |
| answer a choice                         | no                  | **yes**: a `PreToolUse` hook may hand back the picked options. Own words instead: not documented for hooks                |
| answer a permission                     | no                  | **yes**: a `PermissionRequest` hook may say allow or deny, with a reason                                                  |
| that the terminal still shows it        | no                  | **not while a `PreToolUse` hook waits**: it runs before the question shows. For a permission the documentation is silent |
| send a message at any time, like typing | no                  | only with **channels**: a research preview, switched on at every start, approved plugins only                             |

**So the open part is the way back.** A hook can answer, but a hook that waits hides the question from
the person at the computer, and that is not wanted: both places should be able to answer, and the first
answer wins. The spike [#319](https://github.com/FreshlyBrewedCode/openshrimp/issues/319) looks for the
way, the ask tool, channels and the Agent SDK included, and for a clean interface that another harness
can use too.

**Privacy.** Today the plugin sends the question's first line. From the first version on it sends the
whole ask to your own hub, and the hub's small model may read it to shorten it. It is kept only while the
agent asks (proposed). Whether this gets a switch of its own beside the headline settings is settled in
#318. The README says what is sent.

# What it needs

Small is a pull request of a day or less, medium a few days.

| Part      | What                                                                                                             | Size   |
| --------- | ---------------------------------------------------------------------------------------------------------------- | ------ |
| hub       | the agent's entry carries its questions; no own widget any more; order and waking by question; "Later"           | medium |
| hub       | the short text: the small model, the cut without it, kept only while asked                                       | small  |
| hub       | the way back: sent, taken, not delivered, the first answer counts                                                | medium |
| hub       | a dictated reply that goes to the agent and not to the assistant                                                 | medium |
| hub       | an ask tool on the MCP server                                                                                    | small  |
| schema    | an entity may ask (text, options, several); reverses a rule, see below                                           | small  |
| protocol  | "this question was opened", "put off", later "picked", "reply to this question"; all added, nothing changed      | small  |
| firmware  | the orange head over the black roster, the head alone below a half, the dark tone under a roster, the pointer    | medium |
| firmware  | the opened card with "Later" (the pills exist)                                                                   | small  |
| firmware  | the list with pages and checks (new), "what it heard"                                                            | medium |
| phone app | one pane per project, the whole text, choices; talking comes with round 11                                       | medium |
| plugin    | send the whole ask, only while the question tool is open; later the way back                                     | small, then as #319 finds |

- **It reverses a rule.** [ADR 0002](../../adr/0002-widget-format.md), amendment 3: "the root never asks
  (an item that asks has its own ask widget beside the grid)", and "the pane is always black". #318
  amends both, and says that a grid may have two surfaces.
- **Keep A within reach:** the surface of the roster is one decision in one place, not spread over the
  layout.
- **Memory on the small board:** several grids at once are already tight there (#305). An opened question
  is sent when you open it, not with every grid. To be measured, not assumed.
- **Older firmware** does not know an asking grid. For it the hub keeps today's widget beside the grid.

## The order of small pieces

1. **The first version** ([#318](https://github.com/FreshlyBrewedCode/openshrimp/issues/318)): the grid
   asks with the orange head, the middle button opens the question to read, "Later" is the only answer.
   You answer at the computer and the question goes by itself. The plugin sends every question of an ask.
2. **The spike** ([#319](https://github.com/FreshlyBrewedCode/openshrimp/issues/319)), beside it: how an
   answer gets into a waiting session while the terminal stays usable.
3. **A choice and several questions,** answered from the shrimp.
4. **A dictated reply.**
5. **The whole text and the same answers on the phone.**
6. **The ask tool** on the hub's MCP server, for a harness without a question tool.
7. **A permission,** once #319 has said what protects an "Allow". Until then a
   permission shows as it does today: the agent needs you, and you answer at the computer.

Pieces 3 to 7 wait for the spike's verdict, which may turn them around.

## Against the principles

- **1, glanceable:** one headline, the question. Reading more is a press away.
- **2, the OS owns layout:** the hub says "this agent asks, these are the options". Where they stand, and
  which part is orange, is the shrimp's business.
- **5, safe by default:** a command is never summed up, and allowing one takes the whole hold.
- **6, bring your own brain:** any program that can report a question gets the orange head.
- **9, playful, not noisy:** a question lights the screen once. A finished agent does not call you.

# The questions for the owner, answered

1. **The grid: A, B or C?** Recommended was A. **B**, with A as the way back.
2. **The opened question: P, L or T, and a three-second "Undo"?** Recommended was P with the undo. **P,
   without it**, and without "Answer it there".
3. **Does a finished agent call you when its last message asks something?** Recommended was yes. **No.**
   The integration says what is a question; the hub does not read an agent's text.
4. **May the whole question go to your hub and its small model?** Recommended was yes. **Yes.** The last
   message of a turn is no longer needed.
5. **Does "Later" come back after 30 minutes?** Recommended was yes. **Yes**, unless the question was
   answered or the agent went on.
6. **May a session wait silently for the shrimp's answer?** Recommended was only where you switch it on.
   **No.** The spike looks for a way in which both places can answer.

## Proposed, not decided

Added while redrawing, each to be judged in the build or in daily use:

1. **The widget under a roster takes the second dark tone,** so that the orange head and its roster read
   as one.
2. **Below a half an asking grid is the orange head alone,** with its name and the question.
3. **The head is black while it shows an agent that does not ask.**
4. **"Allow" on a permission takes the whole hold, never a tap;** and no "Allow" for a command that does
   not fit.
5. **An opened question counts the questions of its ask,** the grid counts the agents; picked answers are
   kept until the last one is sent; checks and "Send 2" where several may be picked.
6. **A question that comes back from "Later" does not light a dark screen.**
7. **The whole ask is kept on the hub only while the agent asks.**

## Not checked

- Nothing was tried with a real session; section 4 is from the documentation, apart from what the plugin
  reports today.
- Whether two colours read as one widget, and whether the second dark tone under the roster can be seen,
  on the real panel.
- Whether a small model shortens a long technical question well enough.
- The heap on the small board with an opened question and several grids.

## Left out on purpose

- Answering straight from the grid, without opening: with several agents you would not know which one
  you answer.
- One answer for all who ask, and "always allow": both are too easy to press and hard to take back.
- Giving a finished agent its next instruction from the shrimp. It does not ask, so it has no card here.
- Reading the question aloud.
