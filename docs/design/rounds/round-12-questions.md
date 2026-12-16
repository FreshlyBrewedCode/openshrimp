# Round 12: an agent's question, in the grid and answered

> A design round for the device and, on one board, the phone app. It belongs to the epic
> [#305](https://github.com/FreshlyBrewedCode/openshrimp/issues/305) (live views, one grid per
> project). Today every agent that asks puts its own orange widget beside the grid, and they pile
> up. Here the question moves into the grid, and answering it becomes more than yes or no.
>
> **Not decided yet.** Everything here is a recommendation for the owner to judge
> ([For the owner to judge](#for-the-owner-to-judge)). No code, token or catalog changes. The
> rendered boards win over this text on how things look.
>
> **Taken as decided** (the owner, 2026-12-16): the agent itself carries its question and the grid
> shows it; the middle button opens it on the whole screen; a grid that asks is orange and never
> stands below first; a grid is an ordinary widget, one per project, so several can ask at once;
> a long question arrives as a short text and may be answered by voice, or in the agent's own app.

**The thought behind it:** people with five agents rarely approve single commands. They start long
sessions, and once in a while one of them needs a person: a decision, a sentence, the next
instruction. The shrimp says who, says what in one breath, and takes a short answer. Everything
longer belongs on the phone or at the computer.

## The boards

Look at them in this order. All projects, names and sentences are invented.

| Board                                  | What it shows                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| [`R12Grid`](png/R12Grid.png)           | 1 · the asking grid, three directions on the same moments                        |
| [`R12Moments`](png/R12Moments.png)     | 1 · the recommended one: one to twelve agents, stepping, reading, going black    |
| [`R12Share`](png/R12Share.png)         | 1 · two projects ask, an app asks, the assistant asks                            |
| [`R12Open`](png/R12Open.png)           | 2 · the question opened, three directions on the same four questions             |
| [`R12Answer`](png/R12Answer.png)       | 2 · the recommended one, press by press, and what a wrong press costs            |
| [`R12After`](png/R12After.png)         | 3 · on its way, taken, the next question, answered elsewhere, not delivered      |
| [`R12Phone`](png/R12Phone.png)         | the whole text and the same answers in the phone app (on round 11's draft shape) |
| [`R12True`](png/R12True.png)           | twelve frames at the panel's real size, 38.8 mm, with a bar to check by          |

The boards are written by `r12-boards.cjs` from the pieces of the earlier rounds: no new colour, no
new type size. Every device frame is the panel's 480 × 480 pixels.

## The recommendations in short

| Moment                  | Recommended                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| the asking grid         | **A**: the whole grid turns orange, its headline is the question                          |
| several questions       | the oldest first, "1 of 3" in the byline, right goes to the next                          |
| while you read          | nothing moves until a minute after your last press                                        |
| the question opened     | **P**: the text gets the screen, the two likeliest answers sit under left and right       |
| a choice                | a list of the agent's own options, nothing picked at first                                |
| a reply                 | hold, speak, read what it heard, send                                                     |
| a wrong press           | three seconds to undo a picked answer; a spoken one is shown first                        |
| not now                 | "Later": quiet for 30 minutes. "Answer it there": quiet until the agent asks anew         |
| after the answer        | a check only when the agent really has it; "Not delivered" if not                         |
| the first small version | the grid asks and you can read the question; you still answer at the computer             |

# 1 · The asking grid

Three directions ([`R12Grid`](png/R12Grid.png)), each with one question, with three, and in a half
beside a timer:

- **A · The grid turns orange (recommended).** The whole widget is orange, the headline is the
  question, and in the roster those who ask are black while the others step back.
- **B · An orange head.** The question stands on orange, the roster stays on black with all its
  colours. It shows the others best, but it looks like two widgets, and in a half like three.
- **C · The list.** The questions are the rows, the roster is one line of words. The only one where
  you read all questions without a press, but at 15 units, and it is full with three.

**Why A:** it follows the one rule every widget follows: the surface says how urgent it is. It looks
the same in every size, and it is the grid you know. The price: while something asks, a finished or
failed agent in the same project is pale.

**How it behaves** ([`R12Moments`](png/R12Moments.png)):

- **One agent:** only the question, no roster. **From two on:** the question and the roster. The
  calm grid's rows of text for two or three would hide the question.
- **Stepping:** the pointer starts on the oldest question. Right is the next question, then the other
  agents, then the next widget. The middle button opens what is pointed at.
- **While you read nothing moves.** If another agent asks, its icon turns black where it stands and
  the count goes up. The order lands a minute after your last press. The pointer is never pulled off
  a question; today it jumps to whoever changed last.
- **Waking:** each new question lights a dark screen once. The same question again, new words for it,
  or an agent at work do not. If the grid is already on the screen, only the count changes.
- **It stops being orange** when nobody in the project asks: answered, withdrawn, "Later" or "Answer
  it there". A question put off keeps a white question mark in the black grid.
- **It cannot be put away** while it asks. "Later" is the way.

**What counts as asking.** A permission, a choice, a plan to approve, and an agent that ended its
turn **with a question**. An agent that is simply finished stays white news, as today. You can still
open it and give it the next instruction; it only does not call you.

**With others on the screen** ([`R12Share`](png/R12Share.png)):

- Who asks stands above everyone who does not. Among those who ask, the oldest question is on top.
  A question from an app joins the same order.
- Two projects get a half each. When there are more widgets, one is open and the others are strips,
  and an asking strip stays orange and says "3 ask".
- With two questions on the screen a hold answers nothing until one of them is open.
- The assistant stands on top of everything, because you are talking to it. The grid waits, dimmed.

# 2 · The question opened

Three directions ([`R12Open`](png/R12Open.png)) on a permission, a choice of three, a long open
question and a finished agent:

- **P · Two answers at hand (recommended).** The text has the screen, about 100 characters. The two
  likeliest answers are pills under the left and the right button: "Deny" and "Allow", or "Later"
  and "Reply". The middle button opens the rest. More than two options become a list.
- **L · One list.** Every question is a list of answers: step, then the middle button. One grammar
  for all, but the list takes half the room, so the long question shrinks to a headline.
- **T · Talk.** The shrimp asks in its bubble and listens at once. The shortest way for an
  instruction, but it needs a quiet room and a model that understands "the second one".

**Why P:** you open the question to read it, so the text gets the room. Answering is the hold or tap
that apps and updates already use. And only the agent gets your words.

**The short text.**

- If the agent's words fit (about 100 characters), they stand there as they are.
- If not, the hub's small model writes a short version, in the agent's language. Without a model:
  the last question in the text, cut at a word.
- **A permission shows the command itself**, never a summary. If it does not fit, the shrimp offers
  "Deny" and "Read all of it", not "Allow": nobody should allow what they could not read. (This
  case is not drawn.)
- The options are the agent's own labels. Their explanations are on the phone.
- The whole text is in the phone app ([`R12Phone`](png/R12Phone.png)), and "Read all of it" opens it
  there. The shrimp never scrolls.

**The ways to answer** ([`R12Answer`](png/R12Answer.png)):

| Way               | With the buttons                                | By touch                      | What protects it                                          |
| ----------------- | ----------------------------------------------- | ----------------------------- | --------------------------------------------------------- |
| yes or no         | hold left or right, 0.8 s                       | tap the pill                  | three seconds with "Undo"; nothing has left the shrimp    |
| a choice          | step, then middle                               | tap a row, tap it again       | nothing is picked at first; then the same three seconds   |
| a reply           | hold right, speak, press, read, hold right      | tap "Reply", "Done", "Send"   | it shows what it heard; "Again" says it anew              |
| "Answer it there" | middle, step, middle                            | tap the text, then the row    | the question stays with the agent and on the phone        |
| "Later"           | hold left                                       | tap "Later"                   | it comes back after 30 minutes                            |

- While you reply the card stays orange and no shrimp comes up: you are talking to the agent, not to
  the assistant. The speech becomes text on the hub, as today.
- A press that began before the question stood there for 0.4 s does nothing.
- An opened question left alone for a minute goes back to the grid, unanswered. Words you spoke but
  did not send stay with the question.
- "Answer it there" says where: "In Claude Code, on studio". The shrimp cannot open a window on your
  computer. The phone has the question on top, with "Open it" if the session has a web address.

# 3 · What comes after

Board [`R12After`](png/R12After.png):

- **On its way, then taken.** "On its way" has no check. The check comes only when the agent has the
  answer. Today's "got it" comes from the press; for an agent that would be a promise we cannot
  keep. Where an integration cannot tell, the screen says "Sent", without a check.
- **The next question** comes by itself one second later, if the same project has one. Left leads
  back to the grid.
- **Answered elsewhere.** "Answered there", with the answer if the integration tells it, for two
  seconds. If you were speaking: "Your words were not sent". The first answer counts, always.
- **Not delivered.** After ten seconds without a sign the question is orange again, with "Again".
  If it can only be answered at the computer now, it says so. If the session has ended, your words
  wait on the phone for a day.
- Nothing is sent a second time by itself.

# 4 · What an integration must report

In plain words, for any agent program:

1. **Who:** the session, its project, what it is working on, on which computer.
2. **The question, with an id of its own:** what kind (yes or no, a choice, open), the whole text, the
   options with their explanations. A new question has a new id.
3. **How it can be answered:** from outside (a pick, free words, both) or only there.
4. **When it is over:** answered there (and with what), withdrawn, or the session ended.
5. **Taken:** that an answer sent by us has arrived.

Only 1 and a text are required. An agent that gives no more still gets the orange grid and "Answer it
there"; "Reply" and the options show only where they work.

## What Claude Code can do

Read in its documentation on 2026-12-16 ([hooks](https://code.claude.com/docs/en/hooks),
[channels](https://code.claude.com/docs/en/channels)). **Nothing here was tried.**

| We need                                     | Our plugin today             | What the documentation offers                                                                                          |
| ------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| that it asks                                | yes                          | yes                                                                                                                    |
| the whole question and its options          | the first line only          | **yes**: the hook gets all questions, options and explanations, and a plan's whole text                                |
| the last message of a finished turn         | no                           | **yes**: the `Stop` hook gets it                                                                                       |
| answer a permission                         | no                           | **yes**: a `PermissionRequest` hook may wait and say allow or deny, with a reason                                      |
| answer a choice                             | no                           | **yes**: a `PreToolUse` hook may hand back the picked option. Own words instead of an option: not documented for hooks |
| send a reply into a session that waits      | no                           | **yes, by a side door**: a background `Stop` hook with `asyncRewake` wakes the idle session with a text                |
| send a message at any time, like typing     | no                           | only with **channels**: a research preview, switched on at every start, approved plugins only                          |
| that it was answered at the computer        | partly, from its next report | the same; the answer itself comes with the tool's result                                                               |
| that our answer was taken                   | no                           | nothing direct: the hook handed it over, and then the session goes on                                                  |

**So: can a reply be sent into a running session at all?** Into one that has finished its turn: yes,
by the documentation. But it reaches Claude as a system reminder, not as a message from you, so we
must see how well it follows it. Into one in the middle of its work: no, except with channels.

**The catch.** A hook that answers must wait for you. For a choice, the question does not show in the
terminal while it waits: someone at the computer would look at a silent session. For a permission the
documentation does not say whether both show. "Answer it there" ends the wait, and the terminal then
asks as usual. So waiting must be something you switch on, at least until we have tried it.

**Privacy.** Today the plugin sends the hub a headline and the question's first line. For this the
whole question, and the last message of a turn, would go to your own hub, and to its small model if
it shortens them. They are kept only while the question is open. It needs its own switch, like
`headline=off` today, and a line in the README.

## The first small version

**The grid asks, and you can read it.** The question moves into the grid, the grid turns orange, the
middle button opens the question with its short text, and there are "Later" and "Answer it there". No
answer leaves the shrimp, so it depends on nothing we have not tried. It already ends the pile, and
it works for every integration there is.

# What it needs

Small is a pull request of a day or less, medium a few days, large needs an epic of its own.

| Part         | What                                                                                                                                     | Size        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| hub          | the agent's entry carries its question; no own widget any more; order and waking by question; "Later" and its 30 minutes                 | medium      |
| hub          | the short text: the small model, the rule without it, kept only while open                                                               | small       |
| hub          | the way back: an integration waits for an answer; sent, taken, not delivered, first answer counts                                        | medium      |
| hub          | a dictated reply that goes to the agent and not to the assistant                                                                         | medium      |
| schema       | an entity may ask (text, kind, options); a grid that asks is orange. Reverses a rule, see below                                          | small       |
| protocol     | "this question was opened", "put off", "picked n", "reply to this question"; all added, nothing changed                                  | small       |
| firmware     | the orange grid, its black icons, the pointer that stays on a question                                                                   | medium      |
| firmware     | the opened card with pills (they exist), the list with pages (new), undo, "what it heard"                                                | medium      |
| phone app    | one pane per project, the whole text, choices, "Yours, over there"; talking comes with round 11                                          | medium      |
| plugin       | send the whole question; then wait for an answer, behind a switch                                                                        | small, then medium |

- **It reverses a rule.** [ADR 0002](../../adr/0002-widget-format.md) says of the grid's element: "the
  root never asks (an item that asks has its own ask widget beside the grid)". If the owner agrees,
  the first pull request amends it.
- **Memory on the small board:** several grids at once are already tight there (#305). An opened
  question is sent when you open it, not with every grid. To be measured, not assumed.
- **Older firmware** does not know an asking grid. For it the hub keeps today's widget beside the grid.

## The order of small pieces

1. **The spike, half a day:** does a waiting hook silence the terminal, and does a woken session follow
   a reply? It changes pieces 4 to 6, not 2 and 3.
2. **The grid asks** (hub, schema, firmware): orange, the question, the order, waking.
3. **The question opened, to read:** the short text, "Later", "Answer it there". With this the first
   small version is done.
4. **The whole text on the phone.**
5. **Yes, no and a choice** from the shrimp, with undo and "taken", behind the switch.
6. **A dictated reply** to an agent that waits.
7. **Later:** channels when they are no longer a preview, and other agent programs.

## Against the principles

- **1, glanceable:** one headline, the question. Reading more is a press away, and is meant to be.
- **2, the OS owns layout:** the hub says "this agent asks, these are the options". Where they stand
  is the shrimp's business.
- **5, safe by default:** nothing is answered by one careless press, a command is never summed up, and
  waiting for answers is off until switched on.
- **6, bring your own brain:** every program that can report a text gets the orange grid.
- **9, playful, not noisy:** a question lights the screen once. A finished agent does not call you.

# For the owner to judge

1. **The grid: A, B or C?** Recommended: **A**, the whole grid turns orange.
2. **The opened question: P, L or T, and is the three-second "Undo" right?** Recommended: **P, with the
   undo**.
3. **Does a finished agent call you only when its last message asks something?** Recommended: **yes**;
   otherwise every finished turn is orange.
4. **May the whole question and an agent's last message go to your hub and its small model?**
   Recommended: **yes, with a switch to turn it off**.
5. **Does "Later" come back by itself after 30 minutes?** Recommended: **yes**; "Answer it there" does
   not.
6. **May a session wait silently for the shrimp's answer while the terminal shows nothing?**
   Recommended: **only where you switch it on**, until the spike shows that both can ask.

## Not checked

- Nothing was tried with a real session; section 4 is from the documentation alone.
- The pale icons on orange must be seen on the real panel. On the board at real size they are faint.
- Whether a small model shortens a long technical question well enough.
- The heap on the small board with an opened question and several grids.

## Left out on purpose

- Answering straight from the grid, without opening: with several agents you would not know which one
  you answer.
- One answer for all who ask, and "always allow": both are too easy to press and hard to take back.
- Several questions in one go (Claude Code may ask up to four): they come one after the other, as
  "the next question" does.
- Reading the question aloud.
