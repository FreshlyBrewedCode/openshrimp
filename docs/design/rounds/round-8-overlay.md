# Round 8: the shrimp overlay, after two days of spoken use

> A design round for the device
> ([#101](https://github.com/FreshlyBrewedCode/openshrimp/issues/101)). The overlay was built
> basic on purpose ([#118](https://github.com/FreshlyBrewedCode/openshrimp/issues/118)), to be
> used first and designed afterwards. It has now been used for two days, spoken to in English
> and German. This round takes that feedback and draws **six moments**, each with two or three
> options where there is a real choice, and one recommended: opening and listening, what shows
> behind the bubble, replies and their time, approvals, errors, and an answer without words. A
> last section says how the overlay grows with the phone app.
>
> **Decided on 2026-12-12: see [What the user decided](#what-the-user-decided)**, which wins
> over the recommendations further down where they differ. Nothing is implemented here: the
> design README, the tokens and the code are untouched, and the build follows in epic
> [#101](https://github.com/FreshlyBrewedCode/openshrimp/issues/101). The rendered boards win
> over this text on how things look; the decisions win over the boards.

## What the user decided

2026-12-12. The pick for each moment, what changes against the recommendation, and the new
rules. The boards are not redrawn for the changes; where a change and a board differ, the
change wins.

| Moment                    | Pick                                                        | Changes against the recommendation                                      |
| ------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------- |
| microphone to waves       | **M2**, as recommended                                      | none                                                                    |
| before the cap            | **C1**, as recommended                                      | only for whatever limit remains: lifting the cap is wanted (below)      |
| nothing heard             | **H2**, as recommended                                      | none ("I didn't catch that." after a send with no words stays)          |
| behind the bubble         | **A1**, not A2                                              | what the answer made stays in its place, as today                       |
| when the bubble closes    | **B1**, as today                                            | B2 falls with A2 (it lights the pane on top); not contested             |
| time on screen            | **1 s + 70 ms a character, at least 2 s**, a bar that fills | none                                                                    |
| which part                | **P2**, segments alone                                      | none                                                                    |
| the type in parts         | **F2**, three lines of 17                                   | none                                                                    |
| hold to pause             | **yes** (finger on the glass, or the middle button)         | **no pause mark**: it would cause a layout jump                         |
| a reply that awaits       | **W2**, as recommended                                      | none                                                                    |
| a server's question       | **S2**, with a change                                       | the header **names the tool, not only the server**: "Gmail · send mail" |
| the detail of an approval | **as drawn**                                                | to be tried for real; it may not often be useful                        |
| a row of small approvals  | **I6 and I2**                                               | **I3 not for now**; I1 open (see below); I4 and I5 not built            |
| what an error looks like  | **E2 plus E3's cross eye**                                  | the warning mark leads the words and the shrimp's eye is a cross        |
| the two-step link drop    | **yes**                                                     | none                                                                    |
| a reply with no text      | **N1**                                                      | the check, while the made widget lands in its place (A1), not on top    |

New rules:

- **An approval names its tool at a glance.** The header of a server's question says the server
  and the tool ("Gmail · send mail"); which tool is called is the most important thing an
  approval shows.
- **An approval's bubble is orange**, like the asks on widgets already are.
- **An icon in a bubble is centred vertically** in the space between the bubble's top edge and
  the bar, or the bottom edge when there is no bar. This holds for the warning mark (on the
  board it sits at the first line) and for any icon in a bubble.
- **Holding a reply shows no mark.** The bar stops; nothing is added that moves the layout.

Not decided:

- **I1, the count** ("1 of 3"): unsure. The tool's header takes the place the count was drawn
  in, and a line of its own adds empty space to the bubble. To be settled when I2 is built.

Beyond this round:

- **Lifting the 30 s cap.** The audio is already streamed, so the hub could transcribe in chunks
  in the background and drop the cap; C1 then only matters for whatever limit remains. This is
  a hub and voice change, not part of this round.
- **The phone app gets its own design round** for talking to the shrimp. The direction: not
  another chat or AI thread app; the phone keeps the device's style of conversation, with voice
  as the first way to talk and typing as an option; with more screen it can show the full
  transcript to scroll through, and asks can carry more detail. The section "How this grows
  with the phone app" below is the starting point, not the decision.

The build follows in epic [#101](https://github.com/FreshlyBrewedCode/openshrimp/issues/101):
the builders' PRs fold these decisions into the design README, the tokens, the core, the
protocol and the hub, as "What it would change" lists, with A1, B1, the tool's header, the orange
approval bubble, the cross eye and no pause mark in place of the recommendations they replace.

## The feedback, restated

Fine as it is: the dim, how the bubble reads, the short wait before sending, the level bars, the
shrimp's rise.

Wanted:

- which part of a longer reply this is (for example 1/3), and a calm bar that fills until the
  bubble closes or moves on; a press and hold on the glass pauses it
- a bubble stays longer than its words need: tie the time to the length
- a microphone first, which turns into the level waves once speech starts
- the screen behind the overlay updates, so a widget the answer makes appears at once
- a clear message when voice fails or the link drops, instead of a silent stop
- a visible cue before the 30-second cap cuts a sentence
- approvals: a Yes for every small step of one request wears thin, and a server's own long
  question could not be read in the bubble
- a reply that only repeats what was asked should be shorter, or absent when the result shows

## What stands

Earlier decisions this round keeps and builds on: the pills at the top edge, No left and Yes
right, under the side buttons; left dismisses while it thinks; an awaiting reply shows, then
listens; sending only on a middle press; no speech closes after about 8 s; the right button is
unassigned while it listens; no transcript while it listens; the overlay ranks above the widget
UI; a bubble holds 140 characters at most and aims under 80; talking back stays in bubbles.
Touch is round 7's: a tap is direct, a flick maps onto a button.

## The boards

Generated by `r8-boards.cjs` (`render.sh` runs it) from the pieces of the earlier rounds and the
overlay's numbers as built (`metrics.Overlay`), so every frame is the language as it is today:
no new colour, no new type size, no new kind of element. Three device frames to a row, 920 wide.
Above a frame stands what the left, middle and right button do there. **Blue is the boards'
annotation colour and never on the device.**

| Board                                | Shows                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------ |
| [`R8Listen.png`](png/R8Listen.png)   | microphone to waves, the last five seconds before the cap, nothing heard       |
| [`R8Behind.png`](png/R8Behind.png)   | thinking, the reply arriving, what shows behind the bubble, where the eye goes |
| [`R8Reply.png`](png/R8Reply.png)     | time by length, the time bar, parts, hold to pause, a reply that awaits yours  |
| [`R8Approve.png`](png/R8Approve.png) | the hub's question, a server's quoted question, the detail, ideas for a row    |
| [`R8Errors.png`](png/R8Errors.png)   | the link dropped, voice not available, no answer from the brain, the cap       |
| [`R8Done.png`](png/R8Done.png)       | a reply with no text, because the result shows                                 |
| [`R8Build.png`](png/R8Build.png)     | the builders' sheet: every recommendation in units, milliseconds and presses   |

## The recommendations in short

| Moment                    | Options                                                         | Recommended                                                               |
| ------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------- |
| microphone to waves       | M1 a cut · M2 it grows · M3 side by side                        | **M2**: the waves grow out of the microphone, three steps of 80 ms        |
| before the cap            | C1 the bar · C2 a count · C3 the waves pale                     | **C1**: a bar under the waves, from 25 s to 30 s                          |
| nothing heard             | H1 it just closes · H2 pale, then it sinks · H3 it says so      | **H2**: the microphone pales at 6 s and sinks at 8 s, without a word      |
| behind the bubble         | A1 in its place · A2 on top, as a quarter · A3 full screen      | **A2**: what the answer made rides on top as a quarter pane               |
| when the bubble closes    | B1 all at once · B2 lit first, then its place · B3 arrive after | **B2**: the made widget lights first, then moves to its place             |
| time on screen            | one rule                                                        | **1 s + 70 ms a character, at least 2 s**, shown by a bar that fills      |
| which part                | P1 "2/3" and a bar · P2 segments · P3 both                      | **P2**: the bar has one segment per part (three at most)                  |
| the type in parts         | F1 four lines of 15 · F2 three lines of 17                      | **F2**: parts of three lines at 17, each shown once                       |
| hold to pause             | one rule                                                        | a finger on the glass, or the middle button, holds the bar                |
| a reply that awaits       | W1 no cue · W2 the bar ends in a microphone · W3 question stays | **W2**: the same bar, with a small microphone at its end                  |
| a server's question       | S1 one text · S2 a frame and a quote · S3 the hub's words only  | **S2**: "Gmail asks" in the dim colour, then the server's words, quoted   |
| the detail of an approval | one rule                                                        | the middle button, or a tap on the bubble: up to four labelled lines      |
| a row of small approvals  | six ideas, I1 to I6                                             | ideas only: I6, then I1 with I2, then I3; **each needs a decision**       |
| what an error looks like  | E1 plain · E2 the warning mark · E3 the oops eye                | **E2**: the warning mark leads the words; the middle button listens again |
| a reply with no text      | N1 a check · N2 it sinks · N3 the widget's name                 | **N1**: the thinking dots become a check for 1.2 s                        |

## 1 · Opening and listening

![The microphone, the waves, the last five seconds, nothing heard](png/R8Listen.png)

**Microphone to waves.** The cut that is built can read as a flicker. In **M2** the microphone's
stand goes, its capsule becomes the two middle bars, and the rest grow outward: three fixed
steps of 80 ms, 240 ms in all, no easing, then the live level. It redraws one box of 105 × 36,
7 % of the screen, at a rate the level is redrawn at anyway. M3 keeps a small microphone beside
seven bars: it always says "this is the microphone", but it splits the bubble's one hero in two.
With reduced motion M2 is the cut.

**Before the cap.** In **C1** a bar appears under the waves at 25 s and is full at 30 s. It is
the same bar every bubble that goes on by itself gets in this round, so it has one meaning
everywhere: this moves on when I am full. A count (C2) is one more thing to read while forming a
sentence; paling waves (C3) make the level mean two things. Before 25 s nothing counts: most
sentences are short, and a clock from the start would hurry every one of them.

**Nothing heard.** Closing without a sign reads as a fault. In **H2** the microphone goes pale
for the last 2 s (from 6 s), then the shrimp sinks without a word. A sentence (H3) would turn
every accidental double press into a bubble. One sentence is owed in one case: when you pressed
send and no words were found, the shrimp says "I didn't catch that." and listens once more.

Buttons and touch are unchanged: left dismisses, middle sends, right does nothing; a tap on the
bubble sends, a flick down dismisses.

## 2 · Thinking, the reply, the screen behind

![What the answer made, behind the bubble](png/R8Behind.png)

The scene behind the overlay already changes while the bubble is up. Two questions were left.

**How much of it shows.** The bubble and the shrimp cover the lower two thirds of the screen,
which is where a new widget usually lands (A1, as built). Full screen behind the bubble (A3)
fails too: a full-screen widget is centred exactly where a three-line bubble is. The room that
is always free is the top 60 units. In **A2** the widget this exchange made or changed is the
first pane while the overlay is up, a quarter high (59): its icon, its name and its value in one
row. That is a size the language already has; the widget's own collapse draws it. The tallest
bubble at 17 has its top edge at 71, so the pane is always clear of it. The hub names the
widgets an exchange made or changed; with several, the last one rides on top.

**Where the eye goes when the bubble closes.** In **B2** the pane on top stands in full colours
the moment the bubble goes, while the rest is still dimmed and the shrimp sinks (640 ms): for
that time the new widget is the one bright thing on the screen. Then the rest lights, the pane
holds until 1.2 s after the bubble went, and it moves to where the OS puts it (the ordinary
move, 960 ms). Any press ends the hold early. An exchange that made nothing closes as it does
today.

## 3 · Replies

![How long a bubble stays, and a reply in parts](png/R8Reply.png)

**Time follows length.** A bubble stays **1 s plus 70 ms for every character, and never under
2 s**: a second to find the words, then about fourteen characters a second. In parts, every part
gets its own second.

| A reply                          | Characters | Today  | Proposed |
| -------------------------------- | ---------- | ------ | -------- |
| "Clearing it."                   | 12         | 4.0 s  | 2.0 s    |
| one line                         | 22         | 4.0 s  | 2.5 s    |
| two lines of 17                  | 35         | 4.0 s  | 3.5 s    |
| three lines of 17, a full bubble | 55         | 4.0 s  | 4.9 s    |
| four lines of 15                 | 80         | 12.5 s | 6.6 s    |
| the longest reply, three parts   | 140        | 21.0 s | 12.8 s   |

**The bar.** Every bubble that goes on by itself carries a bar under its text: 4 units high,
filling left to right, linear, in steps of 100 ms. A bubble without a bar waits for you (an
approval). When the bar is full the bubble closes, turns to the next part, or the microphone
opens. For this the device runs the reply's clock, not the hub: it knows its parts and it is the
one that pauses. It tells the hub when the reply has been shown.

**Which part.** In **P2** the bar is the count: one segment per part, the earlier ones full, the
current one filling. A reply has at most three parts, and three segments are counted at a
glance, which a "2/3" at 14 units at arm's length is not. If the number is missed on the desk,
P3 adds it and changes nothing else.

**The type in parts.** Today a long text turns pages of four lines at 15, the floor size, and
starts again. In **F2** a text that does not fit one bubble is shown in parts of three lines at
17, each part once. A part ends where a sentence ends when the rest still fits the parts that
are left. One bubble is: three lines of 17, else four lines of 15, else parts.

**Hold to pause.** A finger on the glass holds the bar from touch-down, and a pause mark shows
at its end; letting go runs it on with at least 1 s left. The middle button does the same with a
short press, so nothing here needs the touch panel. A held bubble runs on by itself after 30 s.

| While the overlay shows              | Left      | Middle                | Right         | Touch                                             |
| ------------------------------------ | --------- | --------------------- | ------------- | ------------------------------------------------- |
| a reply that ends (or its last part) | away      | **holds it, goes on** | away          | tap: away · **hold: holds it** · flick: away      |
| a part with more to come             | away      | **holds it, goes on** | **next part** | **tap: next part · hold: holds it** · flick: away |
| a reply that awaits yours            | dismisses | listens now           | nothing       | **hold: holds it** · flick: dismisses             |

Two things change here and need a yes. The middle button holds a reply instead of sending it
away (left and right still do that). And a hold on the glass is an exception to round 7, where
touch has no hold: while a bubble with a bar shows, a contact that rests pauses it, which is
also what you want when you pick the device up to read. There is no way back a part on the
buttons: left stays the way out.

**A reply that awaits yours.** Today nothing says the microphone will open. In **W2** the same
bar ends in a small microphone: when it is full, the microphone opens. W3 keeps the question in
the bubble while you answer; it is the better picture for a question you have to remember, and
worth trying if questions are forgotten by the time the microphone shows. An awaiting reply is
one bubble, at most 85 characters.

## 4 · Approvals

![One short question, and what the Yes rests on](png/R8Approve.png)

**The hub's question** is at most 60 characters in the hub's own words, with one optional detail
line at 15 in the dim colour (the event a delete would remove). An approval has no bar: it waits
for you. The chosen pill fills with a check for 400 ms; no press answers during that time.

**A server's own question.** In **S2** the hub's frame ("Gmail asks") stands in the dim colour
and the server's words follow in quotation marks at 17, cut after two lines. The words a Yes
rests on belong on the screen that asks for it, and the marks keep the security rule visible:
the hub's words are the hub's, everything else is quoted.

**The detail.** When the hub has more than the bubble shows, a third, quiet pill sits under the
middle button. A press there, or a tap on the bubble, shows up to four labelled lines at 15 (To,
Subject, Body, File; a command with its start and its end). The pills stay, so Yes and No answer
from there too. The middle button and not a long press: a hold means nothing in the overlay, and
the middle button is the one press an approval has free. Anything beyond four lines is on the
phone.

**A row of small approvals: ideas only.** None of these is recommended to build without a
decision, and none adds a default, a time-out that means Yes, or a Yes that carries over to a
tool that changes things.

| Idea                           | What it does                                                             | Weakens approvals? |
| ------------------------------ | ------------------------------------------------------------------------ | ------------------ |
| I1 · a count                   | "1 of 3" leads the question when the hub holds several of one turn       | no                 |
| I2 · one rhythm                | the next question is cut into the same bubble; the shrimp stays up       | no                 |
| I3 · ask once more, then never | after the second Yes to the same read-only tool in a day, offer the rule | an explicit Yes    |
| I4 · one Yes for several       | tools that only read are asked in one bubble                             | yes                |
| I5 · hold: Yes to the rest     | holding Yes answers the same tool until the shrimp sinks                 | yes                |
| I6 · fewer asks at the source  | the hub hands the brain the time, so no shell command asks for it        | no                 |

Recommended order: I6 first (a hub change, not a design), then I1 and I2 together, then I3 for
tools that only read. I4 and I5 trade safety for comfort and are not recommended.

## 5 · Errors

![When it does not work, it says so](png/R8Errors.png)

An error is a short bubble the shrimp speaks: first person, what happened, then what to do. No
codes, no "error". In **E2** the system's warning mark leads the words, where an icon leads a
pane, so "this is not an answer" is said before a word is read; no red, no orange. An error has
the bar and goes by itself (the reply rule, at least 3 s); left and right close it, and the
middle button listens again at once.

| What happened                           | The bubble says                          | Then                   |
| --------------------------------------- | ---------------------------------------- | ---------------------- |
| the link dropped, listening or thinking | I lost the connection. One moment.       | waits up to 10 s       |
| the link is back in time                | I'm back. Say it again?                  | listens                |
| the link stays down                     | Still no connection. Try again later.    | closes                 |
| voice is not set up                     | Voice isn't set up yet. (and where)      | closes                 |
| voice failed this once                  | I couldn't hear you just now. Try again? | closes; middle listens |
| sent, but no words in it                | I didn't catch that.                     | listens once more      |
| the brain failed or timed out           | My brain didn't answer. Try again?       | closes; middle listens |
| the cap cut the sentence                | (the dots) Stopped at 30 s               | thinks on              |

The link drop is two steps instead of one, because a short drop is the common case: waiting ten
seconds turns most of them into "say it again" with the microphone opening by itself. At the cap
the sentence is sent as it is; the thinking dots carry one dim line, "Stopped at 30 s", and the
hub tells the brain the sentence was cut, so it can ask for the rest instead of guessing.

## 6 · A reply with no text

![When the widget is the answer](png/R8Done.png)

When what was asked for shows on the screen, the assistant may answer with no text. In **N1** the
thinking dots become a check in the same small bubble for 1.2 s, with no tail, because nothing
is said. The made widget is already on top (A2) and the check covers nothing of it. Then the
sequence of B2 runs. Sinking without a sign (N2) is what a dropped link looked like. Naming the
widget (N3) says twice what the pane on top already says; it is the right bubble where the
result is not on screen (a reminder for tomorrow, an app without a widget). The reply tool's
description would say: if what you did shows on the screen, reply with no text. Whether the
model follows is prompt work; the overlay is ready for both.

## The builders' sheet

![The recommended overlay in numbers](png/R8Build.png)

| Time                         | ms                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------- |
| a bubble stays               | 1,000 + 70 a character, at least 2,000; per part                                 |
| an error stays               | the same, at least 3,000                                                         |
| the bar steps                | every 100, linear                                                                |
| microphone to waves          | 3 steps of 80                                                                    |
| the microphone pales, closes | 6,000 and 8,000 without speech                                                   |
| the cap's bar                | from 25,000 to 30,000                                                            |
| "got it" on a pill           | 400                                                                              |
| the nod                      | 1,200                                                                            |
| the made widget              | lit at the bubble's end, the rest at 640; holds until 1,200; then the move (960) |
| link lost: waits             | 10,000                                                                           |
| a held bubble runs on        | after 30,000, with at least 1,000 left                                           |
| unchanged                    | rise and sink 640, dots 300 a step, double press 250                             |

Lengths: a reply is at most 140 characters and aims under 80; three lines of 17 hold about 55
characters, four lines of 15 about 85; a reply has at most three parts; an awaiting reply is at
most 85 characters; the hub's question at most 60; a quote is two lines, about 35 characters; the
detail view has at most four lines.

## Checked against the principles

- **Glanceable at arm's length.** One hero per bubble: the words, the microphone or the waves.
  The bar is 4 units and carries no type. Parts are set at 17 instead of 15. Nothing is under
  14 units.
- **The OS owns layout and motion.** The made widget on top is the widget's own quarter size,
  placed by the OS; the reply names nothing about layout.
- **Safe by default.** Approvals stay one question, one Yes. The server's words are always
  quoted. The two ideas that weaken an approval are marked and not recommended.
- **Approachable before powerful.** Every state says what the buttons do through what is on
  screen (pills, the bar, the pause mark); an error says what to do next.
- **Playful, not noisy.** The shrimp nods, and stays silent after an accidental double press. No
  new colour; orange stays the shrimp's.

## What it costs on the ESP32-C6

Nothing here animates the screen. The bar is a rectangle a few units wide, redrawn ten times a
second. Microphone to waves is three redraws of one small box. Every change of a bubble is a
cut. The scene under the overlay only cuts, in the dimmed palette. At the close there are two
partial redraws (the top pane, then the rest) and the shrimp's box for 640 ms. The one move is
the made widget going to its place after the shrimp has sunk: a move the OS plays today, with
nothing else on screen. No frame draws the dim and a move together, which is what the board
cannot afford. No new font size is baked; the microphone at 14 and the warning mark at 20 are
new sizes of glyphs that exist.

## How this grows with the phone app

The overlay is the short form of a conversation; the phone is where the long form lives. The
app already answers an ask and shows connections and approvals. What each moment would have
there:

| Moment on the device      | Its counterpart on the phone                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| an approval               | the same question with every detail line, answered on either; the other shows it is done |
| the detail of an approval | everything beyond the device's four lines: the whole mail, the whole command             |
| a row of small approvals  | the standing rules (I3) and what each connection may do without asking                   |
| a reply in parts          | the whole text at once, and the conversation so far                                      |
| what was heard            | the transcript the device never shows, and typing instead of speaking                    |
| an error                  | the fix: voice setup, a connection's sign-in, the hub's state                            |
| the reading pace          | a setting (slower, faster) behind the 70 ms a character                                  |

**"Sent to your phone."** When an answer is more than three parts, or holds something the
device cannot give (a link, a list, something to type or to copy, a picture), the assistant
sends it to the phone, and the overlay says so in one short bubble with the handoff mark. That
is the watch deferring to the phone, and it keeps the 140 characters honest: a longer answer is
not squeezed, it is moved.

**Answered on your phone.** An approval answered there shows on the device as the "got it" pill
(400 ms) and the exchange goes on; an approval answered on the device disappears from the phone.

What the overlay should leave to the phone: anything over 140 characters, detail beyond four
lines, history, the transcript, setting up and repairing voice and connections, and managing
what may run without asking. The overlay asks, confirms and says what went wrong; it never
becomes a place to read or to configure.

## What it would change

If the recommendations are accepted, the builders' PRs fold them in; this round changes none of
it.

- **Design README:** the overlay section gains the time bar, parts, the nod, the error mark, the
  detail view and the made widget on top; the "nothing holds" rule of round 7 gains its one
  exception.
- **Tokens (`metrics.Overlay`):** the bar, the reply rule's numbers, the middle pill, the
  microphone's steps; `messageMs` and `lineMs` go.
- **Core and simulator:** parts instead of pages, the bar and its clock, hold, the three steps
  from microphone to waves, the check, the warning mark, the detail view.
- **Protocol:** one event from the device when a reply has been shown; an approval's frame,
  quote and detail lines as fields; the widgets an exchange made or changed; a reply may be
  empty.
- **Hub:** it no longer times a reply; it marks a sentence cut at the cap; the two-step link
  bubbles are the device's own; the reply tool's description (no text when the result shows,
  short when a widget carries the facts, at most 85 characters when it awaits).

## For the user to judge

1. **The middle button holds a reply** instead of sending it away, and a finger resting on the
   glass pauses a bubble: yes?
2. **Segments alone (P2), or segments with "2/3" (P3)?**
3. **The made widget rides on top as a quarter pane** while the overlay is up (A2): yes, or keep
   it in its place?
4. **A reply that awaits:** the bar ending in a microphone (W2), or the question staying while
   you answer (W3)?
5. **Small approvals:** which of I6, I1 with I2, and I3 should be built?
6. **The two-step link drop** (wait up to 10 s, then "Say it again?" with the microphone open):
   yes?

The reading pace (70 ms a character) is a first setting; it is tuned on the desk, not decided
here.

## Deliberately left out

- **Organising widgets** (order, pinning, removing by hand) is its own round.
- **Onboarding** (the first double press, learning the buttons) is its own round.
- A status word while the assistant thinks for a long time, and a way back a part: neither was
  asked for, and both wait for use.
- Speaking replies aloud: talking back stays in bubbles.
- Translating hub-written bubbles: they are English for now, like the approval questions.
