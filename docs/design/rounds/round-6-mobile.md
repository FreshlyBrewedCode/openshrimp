# Round 6: the design language for mobile

> A design round for the phone app, a PWA first
> ([#106](https://github.com/FreshlyBrewedCode/openshrimp/issues/106)). The user's words: "a
> dedicated design round for the pwa/mobile app … focusing on the general design language for
> mobile. Exploring e.g. a fully custom vs more native design (iOS liquid glass)."
>
> **Decided on 2026-12-09: A · Ember, with changes; confirmed on 2026-12-10** (see
> [What the user decided](#what-the-user-decided)). The first pass drew four directions and
> recommended D; that stays here as history. The second pass draws A refined. The language has
> since moved into the design [README](../README.md#phone) and is built in `packages/app`; the
> user's changes of the second pass win over the boards, which are not redrawn for them.

## What the user decided

**The first pass (2026-12-09):** A · Ember, with changes; the details are in the next section.

**The second pass (2026-12-10): build the phone app's shell in this language, with the changes
below; no third pass.**

| Point                                                                       | Verdict                                                                                                  |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| refined A as a whole: the shrimp dialled back, A's character                | **yes**, as drawn                                                                                        |
| the first run: the three bubbles, their timing, the hand-over               | **yes**, with one change: **no copy of the shrimp's screen after pairing** (below)                       |
| finding the hub: a hub command prints a QR code and a one-time link         | **yes**, as drawn (it was an assumption)                                                                 |
| the home stack: its order, the state as headline, asks on top               | **yes**, as drawn                                                                                        |
| an ask opened, not answered in place; phone and shrimp both show it         | **yes**; the first answer counts                                                                         |
| the one ask the phone cannot answer (loosening only on the shrimp)          | **reversed** (below)                                                                                     |
| open point 1: approvals in a fixed order                                    | **yes**: two fixed panes, the waiting row orange where it stands                                         |
| open point 2: names for places, sentences for steps                         | **yes**                                                                                                  |
| open point 3: Space Grotesk with a floor of 15, the system font as fallback | **yes**; judged on the renders, no verdict recorded from a real phone                                    |
| "Decided while drawing the second pass"                                     | no verdict recorded point by point; the one on which shrimp confirms a loosening falls with the reversal |

Changes against the boards:

- **No copy of the shrimp's screen after pairing.** "Paired" is a success screen without a
  thumbnail; once the shrimp has moved over, the phone says "Continue on your shrimp's screen"
  (the boards say "Look at your shrimp" and show the device).
- **A shrimp's screen as a thumbnail only on Shrimps and the home stack,** where it is the
  status. Not on the typed code, the ask on the phone, an approval's row, the pairing or the
  hand-over.

New rule (reverses the first pass): **the phone is a trusted device.** A loosening (asks to
runs) made on the phone applies at once, with an undo, and needs no Yes on the shrimp. What
the guard is really for is the agent loosening its own rules through the hub's MCP server
(for example after a prompt injection): a loosening the agent asks for is an ordinary orange
ask, answerable on the phone or the shrimp (epic
[#104](https://github.com/FreshlyBrewedCode/openshrimp/issues/104)). A passkey or Face ID for
loosening tools that write to the outside may come later.

Deferred, beyond this round: a wrong code, three shrimps or more, a connection with forty tools,
notifications, the phone's larger-text setting, talking to the shrimp from the phone (it gets
its own design round, see [round 8](round-8-overlay.md#what-the-user-decided)), and what
merging the language with native elements means for native apps later.

Open on the boards, not fixed here: `R6rOnboarding` still shows the device on "Paired" and the
hand-over, and says "Look at your shrimp"; `R6rHome` section 3 and the approvals screens of
`R6rLight` and `R6rDark` still draw the loosening that waits for a Yes on the shrimp, with a
thumbnail in the row; the typed code and the ask on the phone still carry thumbnails. These
are redrawings rather than small fixes (a success screen, the undo in place of the waiting
row), and the built app in `packages/app` and the design README's [Phone](../README.md#phone)
section already follow the decisions, so the boards stay as the record of the second pass.

## Decided (2026-12-09): A · Ember, refined

The user's review of the first pass. In their words: "I think I prefer the A design. Possibly
we dial it back with the shrimp a bit."

- **The pick is A · Ember,** not the recommended D. For native apps later: "we might merge it
  with some of the native elements". Not now.
- **The shrimp is mostly off screen.** No stage with the shrimp on every screen: "Keep it off
  screen most of the time and reserve it for special moments." It comes in for the first run,
  says the idea, and after the pairing "it disappears on the phone and shows in the overlay on
  the device".
- **The bottom strip** is back and the screen's one action.
- **Navigation:** A's home stack, no tab bar.
- **The typed code:** A's big digits and the **system's** number pad. A's own keypad is dropped.
- **Approvals:** "A, chips from C, toggle style from D": A's panes and its orange for what
  waits, C's filter chips (all, asks, runs), D's Runs | Asks control on every row.
- **The word is "Connections"** (not "MCP servers", not "Reach").
- **Light mode: yes,** warm white, following the phone's setting.
- **The rules for approvals.** Tightening a tool (runs to asks) applies at once, with no Yes.
  Loosening one (asks to runs) needs a Yes **on the shrimp only**: the phone may not confirm
  it instead. A fallback for "no shrimp at hand" comes later.

## The second pass: A refined

Generated by `r6r-boards.cjs` from `r6r-ember.cjs` (`render.sh` runs it), on the kit of the
first pass. Phones at three quarters, two to a row. Where a frame shows the phone and the
shrimp at the same moment, the shrimp is drawn at its own size (240 units, the panel's
480 × 480 in the image).

| Board                                                                                | Shows                                                                       |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| [`R6rLight.png`](png/R6rLight.png)                                                   | the first pass's eight screens, redrawn, in light                           |
| [`R6rDark.png`](png/R6rDark.png)                                                     | the same in dark                                                            |
| [`R6rOnboarding.png`](png/R6rOnboarding.png)                                         | the first run: finding the hub, the shrimp's three bubbles, the hand-over   |
| [`R6rHome.png`](png/R6rHome.png)                                                     | the home stack (one shrimp, two, with an ask) and answering an ask          |
| [`R6rOpen.png`](png/R6rOpen.png)                                                     | three open points, drawn as variants, with a recommendation                 |
| [`R6rTrueLight.png`](png/R6rTrueLight.png), [`R6rTrueDark.png`](png/R6rTrueDark.png) | the densest screen alone, 390 wide: open it on a phone to see the real size |

`node r6r-boards.cjs --check <dir>` writes every frame in light and dark as plain pages.

### The screens, redrawn

| Light                                 | Dark                                |
| ------------------------------------- | ----------------------------------- |
| ![Refined A, light](png/R6rLight.png) | ![Refined A, dark](png/R6rDark.png) |

What changed against the first pass's A:

- **No shrimp, no speech bubble.** What the shrimp said is one line of text where a screen
  needs it ("Your shrimp shows it for five minutes."), or gone.
- **The strip:** back on the left; on the right the screen's one action, the side the device
  answers on. A screen without an action has only back. The panes scroll under it.
- **The typed code:** the digits over bars as on the device, and the phone's own number pad
  (drawn roughly: it belongs to the system). The strip rides on the pad. It pairs at the sixth
  digit, so there is no key for it; the strip's action is the other way in ("Scan it").
- **Approvals:** the chips filter (All 8, Asks 3, Runs 5); every row has the Runs | Asks
  control; the tool whose change waits for a Yes on the shrimp is orange, says "Still asks.
  Say Yes on your shrimp to let it run." and shows the shrimp's screen with the question.
- **Apps** use the same control (On | Off).
- **Bylines and headlines.** The byline says whose page it is (the hub, or the connection),
  the headline is the place's name. See the open points.
- **Light and dark** follow the phone, with no setting of our own. Light: warm white `#F4EFE8`
  and `#E9E3DA`, black ink, detail text `#5A5652`. Dark: the device's tokens. The lowest
  contrast on the boards is detail text on the second tone: 5.7 : 1 in light, 4.85 : 1 in
  dark. Orange is the same in both and never text.

### The first run

![The first run](png/R6rOnboarding.png)

- **How the phone finds its hub (assumed, not decided).** The hub serves the app itself, over
  an encrypted address: [ADR 0010](../../adr/0010-device-pairing-flow-and-link-encryption.md)
  asks for that before a code may cross this link. A command of the hub (drawn as
  `openshrimp phone`) prints that address as a QR code and as a link, with a code in it that
  works once, for ten minutes. Opening it is finding the hub: no address to type, no search of
  the network. Later visits open the app, which remembers its hub.
- **The shrimp says the idea in three bubbles,** the [vision](../../vision.md) in its own
  words: it shows what your AI is doing; it asks when it needs you, and orange means your
  turn; it lives on the small screen. Above it the device shows what it would show. These
  frames have no headline: the bubble is the headline.
- **The pairing.** The first time, the shrimp stays up and says the hint. A later pairing is
  the plain screen of `R6rLight`.
- **The hand-over.** The shrimp says goodbye, sinks below the phone's edge (640 ms, the time
  it takes to rise on the device), there is a beat of 300 ms with no shrimp anywhere, and it
  comes up on the device in the shrimp overlay of round 5 (`R5dStage`) with its first words.
  The hub drives both, so the beat hides the delay between the two screens and the shrimp is
  never up on both. The phone turns calm and says "Look at your shrimp". The hand-over ends
  every pairing; the three bubbles are for the first run only.
- **These are the only places where the shrimp is on the phone.**

### Home, and answering an ask

![Home and an ask](png/R6rHome.png)

- **What the app opens on: the home stack.** Its headline is the state ("All calm", "Needs
  you"), as a widget's headline is on the device. From the top: what needs you, one orange
  pane per ask, the newest first; then the four sections in an order that never changes:
  Shrimps (their screens, live), Apps, Connections, Settings. Two shrimps share the pane.
  Only the orange panes come and go, so nothing you look for moves.
- **A pane that needs you opens the ask. It has no Yes of its own:** a pane that arrives
  pushes the others down, and a Yes under a thumb that aimed at something else would be an
  accident.
- **The ask on the phone** is the device's ask at phone size: the orange pane grown to the
  whole screen (the surface travels with it), the question as the headline, the two answers
  in the strip with yes on the right. The phone has room for what the shrimp cannot show:
  here the mail itself, on the calm surface of light or dark.
- **The shrimp meanwhile** shows the same ask and can answer it too; whichever answers first
  counts. After a Yes on the phone, both show the answer for a second, exactly as after a
  press on the device, and the shrimp's ask settles into its calm notice as always.
- **The one ask the phone cannot answer** is the request to let a tool run without asking.
  The row on the approvals screen is orange and says where the Yes is; there is no Yes or No
  on the phone and no pane on the home stack. Setting the row back to Asks drops the request.
- **No strip on the home stack:** there is nothing to go back to and no action for all of
  it. Pairing another shrimp is the action of Shrimps.

### Three open points, drawn, with a recommendation

![Open points](png/R6rOpen.png)

1. **Approvals: grouped by state, or a fixed order. Recommended: the fixed order.** With a
   control on every row, a row that jumps to another pane the moment you touch it is the
   wrong answer to a touch: the next tap lands on another tool. Keeping a changed tool in
   place until you leave the screen (the review's proposal) fixes that, but then the panes
   lie until you come back. So the tools keep the server's order, in two panes that cannot
   change (what only reads, what changes things), the control is the state, and the waiting
   row is orange where it stands. "Show me what asks" is what the chips are for.
2. **Headlines: a question, or the place's name. Recommended: names for places, sentences
   for steps.** A place you come back to is headed by the word you tapped to get there
   (Connections, Approvals, Shrimps, Apps, Settings). A step of a flow keeps its sentence
   ("Scan the code", "Sign in to Mail"). What the question was good for is one quiet line
   under the name ("What your shrimp may reach.").
3. **Space Grotesk at small sizes: it holds, with a floor.** Measured: its small letters are
   0.50 of the type size high, against 0.53 (Roboto) and 0.55 (Inter), so it reads about one
   size smaller than a system font; it runs as wide as Inter. On the densest screen, 16 and
   17 for sentences read well, 15 at weight 600 for a word or two is fine, 12 works only in
   capitals at weight 700. Mixed-case text under 15 does not hold; the first pass had 14 and
   13 in pills and controls, and they are gone. **The floor:** nothing in mixed case under
   15, sentences at 16 or more, capitals at 12 for labels only. **The fallback** if a real
   phone says otherwise: keep Space Grotesk at 17 and above (headlines, names, keys, digits)
   and set detail text and labels in the phone's own font. This was judged on renders;
   `R6rTrueLight.png` and `R6rTrueDark.png` are for judging it on a phone.

The other boards follow the three recommendations already.

### Decided while drawing the second pass (say if any is wrong)

- **When the shrimp is on the phone:** the first run and the hand-over at the end of every
  pairing. Nowhere else.
- **The home stack's order** is fixed and only the asks sort themselves; the Shrimps screen
  keeps its own order too.
- **Which shrimp confirms a loosened approval:** any paired one ("Say Yes on your shrimp").
- **While a loosened approval waits,** the tool still asks, the control shows what you chose
  (Runs), and the orange says it is not in force yet.
- **The typed code pairs at the sixth digit.** A wrong code is not drawn.
- **The mail in the ask** is sample content; what detail an ask may carry to the phone is a
  question for the protocol, not settled here.
- **Sample data** as in the first pass, plus `robin@example.com` and `https://hub.example`.

## The first pass: what the round asks

_From here to "Still open": the first pass as it was put to the user, kept as history. Where
the review overruled it, a note says so._

How should the phone app look and behave: like the shrimp, like the phone it runs on, or
something in between? The device's language ([Ember](../README.md)) was made for a 39 mm screen
at arm's length that is never held. A phone is held, scrolled and typed on, and it comes with
its own habits. The four directions:

| Direction                        | The idea in a line                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------- |
| **A · Ember all the way**        | fully custom: the device's language carried to the phone, nothing from a platform         |
| **B · Liquid glass**             | native-leaning for iOS, in the style of iOS 26                                            |
| **C · Material Expressive**      | native-leaning for Android, in the style of Material 3 Expressive                         |
| **D · Shrimp in a system shell** | in between: the system's structure and behaviour, the shrimp's colour, type and character |

The same eight frames in every direction, for five screens:

1. **Pairing a shrimp:** the QR scan (the shrimp shows a code, the camera reads it) and the
   fallback, six digits typed (five of six typed on the boards).
2. **Connecting a server:** choosing what the shrimp may reach (Calendar is connected, Mail is
   next) and the step before the login at the mail provider.
3. **Approvals per tool:** Mail has eight tools. Five run without asking, two ask on the
   shrimp, and one was just changed from asking to running: that change itself waits for a Yes
   on the shrimp.
4. **The lists:** two shrimps (the one on the desk; the simulator, which is asking something
   right now) and two apps (Reminders is on, Pomodoro is paused).
5. **Settings:** the brain per role (the assistant: Claude Code over ACP; the cheap model: a
   local model) and the secret store that protects the credentials.

What the screens are about: pairing ([#103](https://github.com/FreshlyBrewedCode/openshrimp/issues/103)),
the MCP proxy and approvals ([#104](https://github.com/FreshlyBrewedCode/openshrimp/issues/104)),
the roles ([ADR 0012](../../adr/0012-the-brain-over-acp.md)) and the secret store
([ADR 0013](../../adr/0013-the-secret-store.md)).

## The first pass: the boards

Generated by `r6-boards.cjs` (`render.sh` runs it) from `r6-kit.cjs` (the phone, the icons, the
shrimp's screen in small, the camera view, the sample data) and one file per direction
(`r6-a-ember.cjs`, `r6-b-glass.cjs`, `r6-c-material.cjs`, `r6-d-hybrid.cjs`). Phones are 390 × 844,
drawn at three quarters, two to a row, so a board reads on a phone.

| Board                                                  | Shows                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------- |
| [`R6aEmber.png`](png/R6aEmber.png)                     | A: every frame in light, four in dark                         |
| [`R6bGlass.png`](png/R6bGlass.png)                     | B: the same                                                   |
| [`R6cMaterial.png`](png/R6cMaterial.png)               | C: the same                                                   |
| [`R6dHybrid.png`](png/R6dHybrid.png)                   | D: the same                                                   |
| [`R6Screen1Pairing.png`](png/R6Screen1Pairing.png)     | the scan and the typed code, the four directions side by side |
| [`R6Screen2Connect.png`](png/R6Screen2Connect.png)     | choosing a server and the login step                          |
| [`R6Screen3Approvals.png`](png/R6Screen3Approvals.png) | approvals per tool                                            |
| [`R6Screen4Lists.png`](png/R6Screen4Lists.png)         | the shrimps and the apps                                      |
| [`R6Screen5Settings.png`](png/R6Screen5Settings.png)   | settings                                                      |

**Light and dark.** Every direction is drawn in both. The overview boards show all eight frames
in light and four in dark (the typed code, approvals, the shrimps, settings); the comparison
boards show every frame in light and one frame per screen in dark (the login step is the fifth
dark frame). Not on a board in dark: the scan (a camera view is dark anyway), the list of
servers and the apps. `node r6-boards.cjs --check <dir>` writes all 64 frames as plain pages for
a closer look.

## A · Ember all the way

![A · Ember all the way](png/R6aEmber.png)

**The idea.** The phone as a bigger shrimp. Full-width **panes** in the two calm tones instead
of cards and lists, a **byline** (kind icon, name, a count or a step) and **one headline** per
screen, opaque fills, Space Grotesk everywhere. **The surface is the status:** the simulator
asks, so its pane is orange; the approval that waits is an orange pane between "runs" and
"asks". At the bottom edge is the **stage** of round 5: the shrimp rises there and says the one
hint a screen needs, between a back key (or home) and the screen's one action, on the right,
where the device answers too. No tab bar: a home stack of panes leads to each section.

**Good at.** Character: nobody mistakes it for another app, and the device and the phone are
one thing. Calm: one question per screen suits the people the [vision](../../vision.md) names
first. The two-pane "who asks first" and the orange pane for a shrimp that asks are the
clearest statements of state in the round.

**What it costs.** Everything is ours: the keypad (so no system autofill, no hardware keyboard
habits for free), focus order and screen-reader behaviour, scrolling inside panes, text
scaling, long lists (a server with forty tools does not fit "one headline, a few panes";
round 5 fought the same fight on the device). One code base and one look for both platforms,
and it never dates when a platform restyles. But it feels like neither phone, and every new
screen is a design problem rather than a list.

## B · Liquid glass

![B · Liquid glass](png/R6bGlass.png)

**The idea.** What Apple would build: large titles, inset grouped lists, sheets, a floating
tab bar and round toolbar buttons of glass, system type (Inter stands in for SF Pro on the
boards), pull-down values, switches. The shrimp gives its orange as the tint and appears as a
thumbnail of its screen.

**Good at.** Familiar at once on an iPhone, dense where it must be (eight tools and their
values on one screen, with room), and every pattern is already solved by the platform: where
the back button is, what a sheet does, how a list scrolls under a bar.

**What it costs, and what glass can be in a web app.** Liquid glass is a system material.
Native apps get it from the system: it bends what is behind it like a lens, its highlights
move, bars shrink and merge as you scroll, and it picks light or dark from what lies
underneath. **A web app gets none of that from the system.** What the boards show is what CSS
can do on an iPhone: `backdrop-filter` with blur and saturation, a translucent fill, a bright
inner edge and a shadow. That reads as frosted glass, not as liquid glass. The lensing can be
faked with an SVG displacement filter as a backdrop, but only Chromium runs that, and in
practice every browser and installed web app on an iPhone runs on WebKit: the one platform where the look is at
home is the one where it cannot be done. Large blurred backdrops also cost frames on older
phones. On a plain list the glass has almost nothing to show (see settings); it lives over the
camera and in sheets. Free on Apple devices: the system font (`system-ui`), the keyboard, the
pickers. Not free: everything else is drawn by us to look like the system's, and a near miss
looks worse than something that never tried. On Android this look is foreign, so it means a
second skin to keep (C) or an iOS look for everyone, and it dates the day Apple restyles
again. Orange becomes "anything you can tap", which is not what it means on the shrimp.

## C · Material Expressive

![C · Material Expressive](png/R6cMaterial.png)

**The idea.** What Google would build: a tonal colour scheme grown from the shrimp's orange,
Roboto Flex, Material Symbols, big rounded and scalloped shapes, segmented lists, switches with
a check, filter chips, a navigation bar with a pill, an extended action button, full-screen
dialogs with a wavy progress line.

**Good at.** The warmest of the four and expressive in itself; the tinted surfaces suit the
shrimp better than iOS grey does. Good components for our cases: filter chips for a long list
of tools, a step line for "choose, sign in, approvals", the action button for pairing.

**What it costs.** No web library draws Material 3 Expressive: Material Web is in maintenance
mode, so the shape set, the wavy progress, the shape changes on press and the springy motion
are ours to build, and half of the style is that motion. A web app cannot read the phone's own
colours (Material You), so the scheme is fixed, grown from our orange: the "dynamic colour"
that makes an Android app feel at home is not there. The scheme brings an olive second colour
and tinted surfaces; the shrimp's language has one accent and says "no second bright colour".
On an iPhone it is foreign: again a second skin (B), or an Android look for everyone.

## D · Shrimp in a system shell

![D · Shrimp in a system shell](png/R6dHybrid.png)

**The idea.** The bones every phone already has: a tab bar, a back button, cards of rows,
switches, a two-way control, sheets, the system keyboard and pickers. Drawn once, for both
platforms, in the shrimp's skin: warm white or true black, Space Grotesk for names and titles,
opaque fills, ink buttons (black on warm white, warm white on black), the shrimp's own solid
icons. **Orange only where something needs you:** the card for the approval that waits, the
"needs you" tag on a shrimp that asks, a dot on the tab that holds it. The shrimp's screen is
a live thumbnail wherever a shrimp or an app is named, and the shrimp says a line where a hint
helps.

**Good at.** Nothing to learn (tabs, back, rows) and still clearly the shrimp. Orange keeps
the meaning it has on the device, so the phone and the shrimp teach one language. Dense enough
for long lists, and a pattern exists for every screen that comes later. One design, one code
base, and the tokens are the device's.

**What it costs.** We own a small set of components (card, row, switch, two-way control, pill,
tab bar, sheet), each on top of a plain HTML control so keyboard and screen readers come with
it. It matches neither platform pixel for pixel, on purpose: an iPhone user sees a tab bar
that is not glass, an Android user a switch that is not Material. It will not date with either
platform, and it will never be mistaken for a system app either.

## Side by side

| Pairing                              | Connecting                              | Approvals                                |
| ------------------------------------ | --------------------------------------- | ---------------------------------------- |
| ![Pairing](png/R6Screen1Pairing.png) | ![Connecting](png/R6Screen2Connect.png) | ![Approvals](png/R6Screen3Approvals.png) |

| Shrimps and apps                            | Settings                               |
| ------------------------------------------- | -------------------------------------- |
| ![Shrimps and apps](png/R6Screen4Lists.png) | ![Settings](png/R6Screen5Settings.png) |

|                                   | A · Ember           | B · Liquid glass             | C · Material                     | D · Hybrid               |
| --------------------------------- | ------------------- | ---------------------------- | -------------------------------- | ------------------------ |
| Navigation                        | home stack, a stage | four tabs, sheets            | three destinations, a gear       | four tabs                |
| Looks to keep, for both platforms | one                 | two (with C), or iOS for all | two (with B), or Android for all | one                      |
| At home on                        | neither, by intent  | iPhone                       | Android                          | both, roughly            |
| Dates when a platform restyles    | no                  | yes                          | yes                              | no                       |
| Components we draw ourselves      | all, and the keypad | all, to imitate the system   | all, to imitate the system       | a small set              |
| What orange means                 | needs you           | anything you can tap         | the brand, with olive            | needs you                |
| The shrimp on screen              | everywhere          | a thumbnail                  | a thumbnail, one glyph           | thumbnails, icons, hints |
| Long lists and forms              | hard                | easy                         | easy                             | easy                     |

**On "native" in a PWA.** In a web app, both native-leaning directions are imitations: we
would draw Apple's and Google's components ourselves and keep them in step with two platforms
that restyle every year or two. What a web app really gets from the system is small and worth
keeping in every direction: the keyboard, the pickers, the share and file dialogs, scrolling,
the safe areas, light and dark, the system font. A real native look comes with a native shell
(a later idea in #103's list of flows), and D's structure (tabs, a stack of pages, sheets)
is the one that such a shell could take over without redesigning the screens.

## The first pass's recommendation: D (not chosen)

> **Not chosen.** The user picked A on 2026-12-09 (see "Decided" at the top). From this
> section the refined A takes the filter chips (from C) and the Runs | Asks control (from D).
> The reasoning is kept as it was written.

**D · Shrimp in a system shell.** The reasons, against the [principles](../../principles.md):

- **Approachable before powerful (8).** The structure is the one people know from every app on
  their phone. A asks them to learn ours; that is the wrong place to spend a newcomer's
  patience, on screens whose content (servers, tools, grants, models) is already new.
- **Orange when it needs you (9).** Only A and D keep the meaning. On the phone it pays off
  most: approvals are the trust-critical screens, and "orange is waiting for you" is learned on
  the shrimp. B and C spend the orange on every button and switch.
- **One code base, at prototype stage.** B and C are honest only as a pair, which doubles the
  design and the visual checks for a look we can only approximate. A and D are one look; D is
  the cheaper of the two, because it builds on plain HTML controls and known patterns.
- **Trustworthy.** A near-native app that is not quite native feels off in a way people notice
  and cannot name. An app that is plainly itself does not have that problem.

Carried over into D when it is refined:

- **From A: the pairing moment and the surface as status.** Pairing happens once and is the
  first meeting; it can afford A's stage (the viewfinder in the shrimp's own shape, the shrimp
  speaking). And a shrimp that asks could turn its whole card orange, as A's pane does, instead
  of a tag.
- **From B: sheets for short flows.** The login step as a sheet over the list it came from
  keeps the context; D draws it as a page.
- **From C: the step line and the filter chips.** "Choose, sign in, approvals" as visible
  steps, and chips (all, asks, runs) once a server has more tools than fit a screen.

What speaks against D: it is the safe choice, and it has the least to show in a screenshot.
If the phone app should above all be a statement, A is the one; I would then still build the
approvals and the settings as D draws them.

## Decided while drawing the first pass

- **Words.** "Connections", not "MCP servers"; "MCP" appears only on the escape hatch ("Paste a
  server's address"). "Shrimps" for the devices. A calls connections "Reach", to try a verb.
  _(The review: "Connections" it is; "Reach" is dropped.)_
- **Approvals.** A tool either **runs** or **asks**. Loosening a tool (asks → runs) is the
  change that waits for a Yes on the shrimp, shown with the question the shrimp would show.
  Whether tightening also asks, and whether the phone may confirm instead of the shrimp, is not
  drawn. _(The review: tightening applies at once; the phone may not confirm a loosening.)_
- **Sections.** Four: Shrimps, Apps, Connections, Settings. C puts Settings behind a gear, as
  Android apps do.
- **Light mode in the shrimp's language** (A and D) is new: warm white `#F4EFE8` as the calm
  surface, `#E9E3DA` as the second tone, `#FDFBF7` for cards. Proposed, not tokens yet. Orange
  is never text on a light surface (2.9 : 1 on white); it is a surface with black on it
  (7.4 : 1), or a dot. B needs a darker orange for tinted text (`#E04E1B`, 4 : 1).
  _(The review: light mode yes, following the phone's setting.)_
- **Sample data** is invented and neutral (`sam@example.com`, `mail.example.com`, "Home hub");
  the QR code is a drawing and encodes nothing. The camera view is drawn, not photographed.
- **The shrimp's own screens** in the thumbnails (the code, the QR) are placeholders: the
  pairing moment on the device gets its own round (#103).
- **Stand-ins.** Inter for SF Pro; the system number pads are drawn roughly. B's glass uses
  only what WebKit can do, although the renderer (Chromium) could do more.

## Still open (at the time of the second pass)

Answered on 2026-12-10, see [What the user decided](#what-the-user-decided). For the user to
judge, on the second pass:

- **The refined A as a whole:** is the shrimp dialled back far enough, and does A still have
  its character without the stage?
- **The first run:** the three bubbles and their words, the hand-over (the timing, the beat
  with no shrimp, "Here I am."), and the assumption about how the phone finds its hub.
- **The home stack:** its order, the headline as the state, and that a pane which needs you
  opens the ask instead of answering it.
- **The three open points** and their recommendations (the fixed order for approvals, names
  for places, the floor for Space Grotesk). The type needs a look on a real phone:
  `R6rTrueLight.png`, `R6rTrueDark.png`.

Not drawn yet:

- The handoff from a widget (`R4Handoff`), talking to the shrimp from the phone (the place of
  the strip on the home stack is free for it), notifications, wide screens, motion beyond the
  hand-over, the phone's "larger text" setting, a wrong code, an ask that times out, three
  shrimps or more on the home stack, a connection with forty tools.
- The screens behind the panes: one shrimp (name, forget), one connection (disconnect), the
  choice of a provider and a model, the secret store's choice.
- The fallback for loosening an approval with no shrimp at hand.
- The pairing moment **on the device** (the code, the QR code, the celebration): its own
  round ([#103](https://github.com/FreshlyBrewedCode/openshrimp/issues/103)).
- What "merge it with some of the native elements" means for native apps later.

The mobile language has since moved into the design [README](../README.md#phone) and the tokens.
