# Round 10: the update moments

> A design round for the device and, on one board, the phone app: task 6 of the epic
> [#174](https://github.com/FreshlyBrewedCode/openshrimp/issues/174) (firmware updates over the
> air, [ADR 0015](../../adr/0015-firmware-updates-over-the-air.md)). The ADR settled what an
> update is and left its screens to a round: "The question, the progress and "Your hub is older"
> need a design round." Eight moments, each with what it is, the choice where there is one, and a
> recommendation.
>
> **Decided on 2026-12-12 and 2026-12-13: see [What the user decided](#what-the-user-decided)**,
> which wins over the recommendations further down where they differ. **Moments 1 and 2 are
> built** ("Update?", "Plug me in", the shrimp that fills, "Checking", "Restarting": #265, see
> [What the build settled](#what-the-build-settled-265)); the rest is split into #266 to #271
> under task 7 of epic #174. The design README, the catalog and the tokens are untouched. Three boards are redrawn for the
> decisions; where a board still differs, the decisions win (listed under
> [Boards not yet redrawn](#boards-not-yet-redrawn)). The rendered boards win over this text on
> how things look; the decisions win over the boards.

## What the user decided

2026-12-12 and 2026-12-13. Every recommendation the round put to the user stands except one;
two answers add to it, and a rule from the trust question's build is confirmed for the round.
The moments without a question (after the restart, rolled back) stand as recommended.

| Moment                    | Pick                                                           | Changes against the recommendation                                                                        |
| ------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1 · the question          | **B**, the title card with pills, as recommended               | none                                                                                                      |
| 1 · answering it          | **a hold of 0.8 s or a tap**, as recommended                   | none: the ordinary "Update?" may take a tap (not so the trust and the downgrade questions, below)         |
| 1 · a dark screen         | **the question may wake the screen**                           | **against the recommendation** ("no, it waits for the next wake"): it lights a dark screen as an ask does |
| 2 · progress              | **P2**, the shrimp fills, as recommended                       | none                                                                                                      |
| 5 · the hub is older      | **H1**, the card with one "Go back" pill, as recommended       | the question reads **`Downgrade to <version>?`**, not "Back to …?"; and Yes is the hold only (below)      |
| 7 · the version and Check | **U2**, a page of its own behind "This shrimp", as recommended | none                                                                                                      |
| 8 · the phone app         | **as drawn**                                                   | **two settings more** under Updates: automatic updates, and when the daily check runs (below)             |

**A tap never says Yes on the questions that hand over the firmware.** On "Trust firmware key
…?" (and its "new key" form) and on `Downgrade to <version>?` a tap may say No, never Yes; Yes is
the whole hold of the right button; nothing begun before the question is visible counts; after a
No the shrimp does not ask again until it restarts. So on board 5 "tap Go back" becomes the hold
only. The ordinary "Update?" keeps the tap (answering it is a hold or a tap, above). Recorded in
[ADR 0015](../../adr/0015-firmware-updates-over-the-air.md), section 6.

**The phone app's settings, added.** Settings → Updates gains an option for **automatic updates**
and a setting for **when to check** (the time of the daily check), so the two combine: the
check at an hour the owner knows the shrimps are not in use, and the update without a question.
Automatic updates change ADR 0015's "one Yes per system update", so they are an open point there
for the releases work, with a proposal (off by default, release-signed images only, the power
rule still applies, never for a hub-signed or third-party image); the time of the check belongs
to the ADR's open points 12 and 13.

**What follows for the build** (the next iteration):

- The title card with pills for "Update?" (and the "Plug me in" card), answered by a hold of
  0.8 s or a tap; the question wakes a dark screen as an ask does; the rest of moment 1 as drawn.
- Progress as the shrimp that fills, the "Updated" strip, "Went back" and "Stopped" as drawn.
- "Your hub is older" as H1, with `Downgrade to <version>?` behind its pill, Yes by the whole hold.
- The version's page behind "This shrimp", with "Check".
- The phone app's "Updates" as drawn, plus automatic updates and the check time, once the
  releases work settles the first.

**Already built differently from the boards** (epic #174's tasks 4 and 5, on main): where they
differ, the build stands until the next iteration's work changes it on purpose.

- **The trust question is the control centre's plain question,** `Trust firmware key <fingerprint>
  from <hub>?` (`Trust the new firmware key … from <hub>?` when the key changed),
  not the "Trust?" title card of board 6: the question rests on the key's short fingerprint,
  which the CLI prints too, not on the hub's name. Whatever form the build gives it, the
  fingerprint stays on the screen. Defined in `crates/shrimp-core/src/control.rs` (`Page::Trust`)
  and `docs/agents/firmware.md` (the trust question).
- **`Downgrade to <version>?`** is built as the control centre's `Page::GoBack` after
  `Page::Older` ("Your hub is older (x) than this shrimp (y)"), with No and Yes, guarded like
  the trust question (`Page::matters`, `QUESTION_YES_BY_TAP` in `control.rs`); see
  `docs/agents/firmware.md`, "Versions and the lifeline".
- **Which full screen wins** is one order, `Layer::ORDER` in `crates/shrimp-core/src/screen.rs`:
  safe mode > an update under way > an overlay approval > the trust question > "Your hub is
  older" / "Downgrade to …?" > the rest of the overlay > "Update?" > the widgets. A question that is
  outranked closes unanswered and returns (ADR 0015, section 6). The boards do not draw it.

### What the build settled (#265)

Decided in the build, in the round's spirit (recorded in
[ADR 0015](../../adr/0015-firmware-updates-over-the-air.md), "Built: Update? and the progress"):

- **No new message:** "Update?" answers the hub's own offer (`origin` `auto`; for now
  `openshrimp device update --ask`); Update is the first `pull`, Later `refused` `approval`.
- **"Idle before the question shows"** (`R10Build`, part 4) is a minute with nothing pressed or
  touched, while the link is up, the hub's scene shows, nothing of the device's own is over it
  and the hub's scene asks nothing. Something that takes the screen closes it unanswered; it
  waits another quiet minute.
- **The pills:** 28 high with their top at 6, as wide as their word plus 24 (56 to 86), centred
  under the left and the right button; Later outlined, Update filled. A hold fills the held pill
  from its button's side with a straight edge, its word inverting where the fill has passed;
  the other pill dims to the orange's track colour. Got it: the chosen pill fills, wears the
  check before its word and grows 21 towards the middle, its outer edge staying, for 1 s.
- **The second line** says what the Yes covers: "this shrimp", or "starts once plugged in"
  below the power rule. "OpenShrimp <version>" falls back to the version alone where it does
  not fit (a pre-release fits whole, up to 16 characters).
- **"Plug me in"** after an Update below the power rule: the battery with its level, "to update
  to <version>", "<n> % · it starts above 50 %", for 5 s after the Yes and at every wake. Any
  press or tap dismisses it at once and does nothing else (the review of #273: a card that
  swallows every press for 5 s at each wake is in the way); the Yes stays given, and on the
  cable the update starts by itself, though never under the tiles or another screen the person
  has open.
- **The gauge:** eight parts (the head with the antennae, six segments, the tail fan), lit from
  the head, one per 12.5 %; the rest in the orange at half; the eye black. "from → to" is 17 /
  600 where it fits, else 14 / 500, else "→ to" alone; the arrow is a shape, not a character.
- **The progress card's second line:** "Keep me plugged in" on USB, "Leave me on" on the
  battery (dim), "Buttons pause for now" for 2 s after a press or a tap, "Waiting for <hub>"
  while the link is down (white).
- **"Checking"** (every part lit) shows from the last byte until the check is done, drawn
  before the check runs; then "Restarting" with "from → to" and "Back in a moment".

### What the build settled (#266)

Recorded in [ADR 0015](../../adr/0015-firmware-updates-over-the-air.md), "Built: after the
restart":

- **"Connected · 0.3.0"** on every boot that follows an update, the one that went back included
  (it names the firmware it is still on); "Connected" alone where the line would not fit.
- **The strip** waits for a lit panel and the hub's scene (the shelf included; not the tiles, a
  preview, a listen, the overlay, "Reconnecting" or a peek of the hub's own); its 6 s count from
  when it is first seen. A long version says "Now on <version>", then the version alone.
- **"Went back" and "Stopped"** never wake a dark screen; they open over the hub's scene or
  "Reconnecting" when nothing of the device's own is over it, the shelf is closed and nothing is
  held or touched, even with an ask in the scene. A press or a tap begun 0.5 s after the card was
  seen dismisses it (never a waking press); a middle hold still opens the tiles. Rolled back for
  any reason but `timeout` reads "did not start"; `memory` is hidden (the hub retries); a long
  version shortens the line to "It lost the hub" / "It did not start". "Stopped" only for an
  update the person saw (its progress showed, or they said Update).

### What the build settled (#267)

Recorded in [ADR 0015](../../adr/0015-firmware-updates-over-the-air.md), "Built: Older hub":

- **The card stands:** no press dismisses it; a middle hold opens the tiles over it, and it
  returns when they close.
- **The pill** answers from the right half of the top band, as on "Update?"; a hold of right on
  the card is a press. Cancel, a short middle, leaving the question and 20 s without a press
  bring the card back; the shrimp never opens the question by itself.
- **The other cases:** a shrimp older than its hub says "Older shrimp · Your hub updates it";
  a cable image says "hub 0.2.0" alone; after a turn-down the hub's words take the first line.
  None of them has a pill.
- **Not built:** the "got it" for a second after Go back: the progress follows when the hub
  offers.

### Boards not yet redrawn

Redrawn for the decisions (text in `r10-boards.cjs` only): **`R10Question`** (the card wakes a
dark screen: the timeline and the "Idle" rule), **`R10Hub`** ("Downgrade to 0.2.0?", its Yes the
whole hold, a tap only Cancel) and **`R10Build`** (the same in the buttons table, a row for the
trust card, the idle time). Still as drawn, where the decisions win:

- **`R10Trust`:** the "Trust?" card and its key-changed form say nothing of the key's
  fingerprint, and the builders' sheet's "tap a pill: answers" read for it too; the build asks
  `Trust firmware key <fingerprint> from <hub>?` and takes a tap only as No (above).
- **`R10Phone`:** Settings → Updates has no automatic updates and no check time yet.
- **This document's sections 1 to 8** below keep the round's text as it was put to the user
  ("Back to 0.2.0?", "a hold or a tap on Go back", "it does not light a dark screen").

What follows is the round as drawn and recommended, kept as the record.

## The boards

Generated by `r10-boards.cjs` (`render.sh` runs it) from the pieces of the earlier rounds, so
every frame is the language as it is today: no new colour, no new type size. Three device frames
to a row, 920 wide. Above a frame, where it matters, a strip says what the left, the middle and
the right button do there. **Blue is the boards' annotation colour and never on the device.**

| Board                                    | Shows                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| [`R10Question.png`](png/R10Question.png) | the question in three forms, then the recommended one in every variant          |
| [`R10Progress.png`](png/R10Progress.png) | progress in three forms, 0 % to "Checking", a press, a lost link, the rollout   |
| [`R10After.png`](png/R10After.png)       | "Restarting", the boot, the first minute, "Updated" in three forms, "Went back" |
| [`R10Hub.png`](png/R10Hub.png)           | "your hub is older" in two forms, and going back with an explicit Yes           |
| [`R10Trust.png`](png/R10Trust.png)       | "Trust firmware from …?" in pairing, on its own, and when the key changed       |
| [`R10Control.png`](png/R10Control.png)   | the version in the control centre and "Check for updates"                       |
| [`R10Phone.png`](png/R10Phone.png)       | the phone app's side: six screens in round 6's language                         |
| [`R10Build.png`](png/R10Build.png)       | the builders' sheet: units, type, tokens, buttons, times                        |

The placeholders: the hub is "studio", the shrimp "kitchen", the update goes from 0.2.0 to 0.3.0;
on the phone the hub is "Home hub" with the shrimps "Desk" and "Bedside".

## The recommendations in short

1. **The question is a title card**, the splash's "your turn" card: full orange, the black
   shrimp, "Update?", two lines, and "Later" and "Update" as pills under the left and the right
   button. Answered by a hold of 0.8 s or a tap.
2. **Progress is the same card on black, and the shrimp is the gauge:** its eight parts light
   from the head to the tail. Under it the percentage, "0.2.0 → 0.3.0" and "Keep me plugged in".
3. **After the restart nothing is said** until the new firmware has proved itself; then a strip
   at the bottom edge says "Updated to 0.3.0" for six seconds.
4. **A rollback is one calm card,** "Went back · 0.3.0 lost the hub · Still on 0.2.0", until any
   press.
5. **"Your hub is older" is today's "Hub too old" card, grown:** the two versions, and one pill,
   "Go back", that opens an orange question.
6. **Trusting the hub's firmware key is the same kind of card as the question,** between
   "Checking the code" and "Paired".
7. **The version has a page of its own** behind "This shrimp", and "Check" lives there.
8. **The phone app gains one place ("Updates") and no component.**

One rule carries most of it: **when the device comes to you by itself, the shrimp stands on
orange and asks, with pills** (the update, trusting a hub's firmware). **When you went to the
device, it is an ask in place, as today** ("Power off?", "Forget studio?", going back to an
older firmware).

**Is the shrimp on the update screens?** Yes, as the mark of the title card: black when it asks,
orange when it works, and during the transfer it is the progress. It is the splash's shrimp,
standing still. The overlay's shrimp, which rises and speaks, stays the assistant's and never
says anything about firmware.

# 1 · The question

**What it is.** Once a day the hub looks for a release. When a shrimp is idle it fills its
screen: "Update to 0.3.0? · hub + 2 shrimps · Later / Update". One Yes covers the hub and every
own shrimp. A forced full-screen moment, not a widget (ADR 0015).

**The choice.** Three forms from the language as it is ([`R10Question.png`](png/R10Question.png)):

- **A · the OS's ask.** The orange ask of "Power off?" and "Forget studio?": a byline, "Update
  to 0.3.0?" at 36, the scope, two buttons. Nothing new to build. Until the byline is read it is
  one more agent's ask.
- **B · the title card.** Round 7's splash, in its "your turn" colours. The word is "Update?",
  the first line "OpenShrimp 0.3.0", the second what the Yes covers. "Later" and "Update" are
  pills at the top edge, under the buttons that answer them (the overlay's pills, on a surface).
- **C · the shrimp asks.** Round 5's overlay: the shrimp rises over the dimmed scene and asks in
  its bubble. The most alive, but it is the assistant's voice, it looks like a talk nobody
  started, and overlay approvals answer on a short press.

**Recommended: B.** An update is the device speaking about itself, and the title card is the
form round 7 gave that. Its colours already say whose turn it is, so the whole update is one
card on one grid: you answer on orange, the surface turns black, the word under the shrimp
counts up, the shrimp restarts into the splash you know. A is the fallback and costs nothing.

**The variants** (all drawn in B). One line says what the Yes covers, in five forms and never
two at once:

| Situation                                               | The second line            |
| ------------------------------------------------------- | -------------------------- |
| the hub and one shrimp                                  | `hub + this shrimp`        |
| the hub and several                                     | `hub + 3 shrimps`          |
| only the hub changed (this firmware is the same)        | `the hub only`             |
| only shrimps (the hub runs it, or cannot update itself) | `2 shrimps`, `this shrimp` |
| alone, on battery at 50 % or below                      | `starts once plugged in`   |

- **Below the power rule** it still asks. After "Update" a card with the battery in the mark's
  place says "Plug me in · to update to 0.3.0 · 34 % · it starts above 50 %", for 5 s and again
  at every wake; on the cable the update starts by itself. With several shrimps the hub and the
  others go at once and this one follows.
- **The next day** after "Later": the same card, word for word, once a day. It never grows
  louder and never counts the days. If a newer release arrived, it asks for the newest.
- **Answering:** a hold of 0.8 s (the pill fills from the held button's side from 0.3 s, the
  other dims), or a tap on a pill. A short press does nothing: the card arrives by itself, and a
  press on its way to turn a page must not start an update. Then the chosen pill wears a check
  for a second.
- **When it shows:** the screen is on, no ask is open, no talk runs, nothing was pressed for a
  minute. It does not light a dark screen; the press that wakes the screen wakes it to the card.
  An ask, news, a talk or the control centre get past it, and it returns when the shrimp is idle.
- **After "Later"** the update waits in the control centre (moment 7), so it can be started when
  it suits.

# 2 · Progress

**What it is.** A full image is 5.4 MB and takes 92 to 120 s (measured, ADR 0015). The screen
has to say how far, from which version to which, and what not to do.

**The choice** ([`R10Progress.png`](png/R10Progress.png)):

- **P1 · a number and a bar** where the splash has its dots. Plain; the bar takes the line that
  would say "keep me plugged in".
- **P2 · the shrimp fills.** The mark is the gauge: seven segments and the tail fan are eight
  parts, lit from the head; the rest waits in the orange at half. The word is the percentage.
- **P3 · a value and the edge gauge,** the form of a widget: the largest number, and it reads as
  a timer someone set.

**Recommended: P2.** It keeps the one card, it is the only form with room for all three things,
and it is playful without a moving part: a part lights about every fifteen seconds, the number
changes every second or so.

- **The frames:** "0 %" (nothing lit), "42 %" (three of eight), "87 %" (six), then "Checking"
  (all lit) while the image is verified against its signed manifest.
- **What must not be done** is said as what to do: "Keep me plugged in", dim, in the device's
  own voice. On battery: "Leave me on". A request, no alarm: a power cut changes nothing, the
  update starts again.
- **Buttons do nothing here.** It reads so because nothing looks pressable. A press or a tap
  gets one line, "Buttons pause for now", in white for 2 s. Not even the control centre opens.
  Stopping an update is the hub's (the CLI, the phone app).
- **The link drops:** the number stands still and the line says "Waiting for studio". After ten
  minutes without the hub the transfer is given up (the core's `IDLE_MS`).
- **The screen stays on** for the whole update, dimmed on its timer.
- **One Yes, a hub and three shrimps:** the hub goes first, so the shrimp that was asked shows
  "Hub first · then this shrimp" for 3 s; while the hub restarts the bottom strip says "studio
  is updating"; then each shrimp counts in turn, without a question. A shrimp that waits shows
  nothing.

# 3 · Restarting, the first minute, "Updated"

**What it is.** The shrimp restarts into the new image, which has two minutes to prove itself: a
frame drawn, a minute up, and a welcome from its own hub ([`R10After.png`](png/R10After.png)).

- **"Restarting"** is the old firmware's last frame: the shrimp whole, "0.2.0 → 0.3.0", "Back in
  a moment". Then the panel is dark for about a second, then the splash, with the shrimp where
  it stood. On the first boot of a new image the splash's line carries the version: "Connected ·
  0.3.0".
- **The first minute shows nothing.** The scene arrives as after any boot and everything works.
  A minute of "checking myself" would be a minute of a device that cannot be used, for a proof
  that almost always passes.
- **"Updated" is said after the proof,** because it is the promise that the image stays.

**The choice** for "Updated to 0.3.0": **U1 · a strip** at the bottom edge, where the device
says "Reconnecting", for 6 s; **U2 · a full-screen card** with a check, the form of "Paired"
without confetti, for 3 s; **U3 · a calm notice** in the stack that leaves after five minutes.

**Recommended: U1.** An update that worked is the least important news of the day and gets the
smallest thing the device has. It sinks by itself; if the screen was dark it shows once at the
next wake. After that the version stands in the control centre and nothing else remembers.

# 4 · Rolled back

**What it is.** The new image did not prove itself and the shrimp is back on the firmware it had.

**No choice here:** the language already has the form, the title card with the warning badge
("Hub too old", safe mode). Black, the orange shrimp, three lines: **"Went back"**, the reason,
**"Still on 0.2.0"**. No orange surface: nothing is asked. It stays until any press or a tap,
then it is never shown again. An update that ended before the restart says **"Stopped"**
instead: the shrimp never left its firmware.

The reasons are the protocol's own (`UPDATE_REASONS`), grouped into eight lines:

| Reported      | Reason                                | The word  | The line             |
| ------------- | ------------------------------------- | --------- | -------------------- |
| `rolled-back` | `timeout`                             | Went back | 0.3.0 lost the hub   |
| `rolled-back` | `reset`                               | Went back | 0.3.0 did not start  |
| `refused`     | `signature`, `approval`               | Stopped   | No signature I trust |
| `refused`     | `board`, `chip`, `layout`             | Stopped   | Not for this shrimp  |
| `refused`     | `floor`                               | Stopped   | Too old to install   |
| `failed`      | `header`, `manifest`, `hash`, `image` | Stopped   | Damaged on the way   |
| `failed`      | `size`, `write`                       | Stopped   | Could not write it   |
| `failed`      | `gap`, `idle`                         | Stopped   | The hub went away    |

What the hub sorts out by itself never reaches the screen (`busy`, `pending`, `same`, `battery`,
`cancelled`, `slot`, `replaces`, `downgrade`, `sideways`). The hub stops the rollout and does
not offer that release again by itself; what failed where, and trying again, is the phone app's
and the CLI's.

# 5 · The hub is older than this shrimp

**What it is.** Beyond one protocol version apart the hub refuses normal use and keeps only the
update messages. The shrimp says so on its whole screen, with two ways out: update the hub (the
normal one), or go back to the hub's firmware (an explicit Yes, never below the floor).

**The choice** ([`R10Hub.png`](png/R10Hub.png)):

- **H1 · today's card, grown.** "Older hub · Update your hub · hub 0.2.0 · shrimp 0.3.0", and
  one outlined pill, "Go back", under the right button.
- **H2 · two columns.** The hub and the shrimp side by side, each with its version at 28 and a
  button under it ("Update", "Go back").

**Recommended: H1.** Updating the hub is the answer nearly every time and happens elsewhere, so
the screen says it in words and puts no button behind it; H2's left button could only explain.
Going back is the exception: small, and one press away. Black, not orange: the card can stand
for days.

- **Going back:** a short press of right (or a tap) opens an ask in place, "Back to 0.2.0? ·
  Cancel / Go back". A hold or a tap on "Go back" is the Yes. Then the same progress card with
  the numbers the other way round, the restart, and the strip "Back on 0.2.0".
- **Below the floor** there is no pill and the second line says "no way back to 0.2.0".
- **When the hub is updated** the card is gone without a word.
- How to update the hub is not on this screen: it depends on how the hub is installed.

# 6 · "Trust firmware from …?"

**What it is.** A shrimp installs firmware signed by the project's release keys or by its own
hub's firmware key, and the hub's key needs a Yes on the shrimp's own screen
([`R10Trust.png`](png/R10Trust.png)).

**It follows the pick of moment 1.** Drawn as the title card: orange, the black shrimp,
**"Trust?"**, the hub's name on a line of its own, "to install firmware here", and the pills No
and Yes. The ask it would be instead ("Trust firmware from studio?" at 28) is on the board.

- **In pairing** it sits after "Checking the code" and before "Paired": the pairing is done, the
  question decides one more thing, the celebration closes both. A No still pairs; the shrimp
  then takes releases and refuses what the hub signs itself.
- **For a shrimp that was paired before,** the same card, once, when it is idle.
- **When the hub's key changed:** the warning badge, the word **"New key"**, "studio · changed
  its firmware key", and the pills No and **Trust**. A surprise must look like one.

# 7 · The control centre

**What it is.** One version number for hub, firmware and app, shown as "OpenShrimp 0.3.0 ·
firmware 5c25cc2", and "Check for updates now" on the shrimp. The control-centre round kept
updates off the tiles ("one level down or on the phone, not here"), so there is no seventh tile
([`R10Control.png`](png/R10Control.png)).

**The choice:**

- **U2 · a page of its own.** On "This shrimp" the version row reads "OpenShrimp 0.3.0" and the
  middle button (until now a second "Back") opens it. The page: "0.3.0" as the headline, then
  "Firmware 5c25cc2", "Hub 0.3.0", "Checked today 09:12", and the buttons Back and Check.
- **U1 · everything on "This shrimp".** The hash joins the version row and the middle button
  checks. One press shorter; the name steps down from 36 to 28 and the page is full.

**Recommended: U2.** "Check" needs somewhere to say "Checking" and "Checked just now", and an
update that waits after "Later" needs somewhere to be found: there the row says "Ready 0.3.0"
and the right button reads "Update", which opens the question. Something new after a check
shows the question at once. Without the hub the button is dim.

# 8 · The phone app

**What it is.** The Yes can be given in the app, and the app is where the detail goes
([`R10Phone.png`](png/R10Phone.png), in round 6's language, PR #112).

1. **Home:** the update is the orange pane on top, like any ask; the shrimp's thumbnail shows
   its card.
2. **The ask, opened:** every device with its two versions and when its turn is, what is new,
   and the strip with "Later" and "Update".
3. **"Updating"** joins the home stack's headlines: a pane per device with its state.
4. **Done:** home is "All calm" and one line says what happened.
5. **A shrimp went back:** a pane with the shrimp's own words and what was not started.
6. **Settings → Updates:** the version, "Check now", the daily check and the pre-release
   channel, each shrimp with its version and hash.

**How the app grows:** one new place (Updates) and no new component. Whichever answers first,
shrimp or phone, counts. Only the phone has what is new, the order, trying again, stopping an
update, and the channel; none of it is needed to update. The Yes for a hub's firmware key is
never given on the phone.

# For the user to judge

1. The question: the title card with pills (B, recommended), the OS's ask (A), or the shrimp in
   its bubble (C)?
2. Answering it: a hold of 0.8 s or a tap (recommended), or a short press as in the overlay?
3. May the question light a dark screen? Recommended: no, it waits for the next wake.
4. Progress: the shrimp fills (P2, recommended), a bar (P1), or the edge gauge (P3)?
5. "Your hub is older": the card with one "Go back" pill (H1, recommended), or two columns (H2)?
6. The version and "Check": a page of its own behind "This shrimp" (recommended), or all on
   "This shrimp"?

# What it would change, if accepted

- **The design README:** the title card gains its words beyond "ShrimpOS", the pills, and the
  shrimp as a gauge; the rule "the device comes to you: a card; you went to the device: an ask".
- **The firmware and the simulator (task 7):** the cards of [`R10Build.png`](png/R10Build.png),
  drawn by the shrimp itself from numbers and names; the "Updated" strip; the version's page.
- **The protocol:** the question (a version, a scope, a count), that the hub is about to restart
  for its own update, that an update waits, when the hub last checked; from the shrimp the
  answers and "check now".
- **The phone app:** the place "Updates", the headline "Updating".

# What was left out

- A guest shrimp on another hub: it approves separately (ADR 0015), by the same card. Not drawn.
- "Update at night" without asking: a later opt-in in the ADR.
- The hub's own update failing: the ADR leaves how the hub checks itself open.
- Dark phone screens: they follow round 6's dark mode.
