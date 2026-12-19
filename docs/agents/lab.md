# Design lab

`packages/lab`: the React design lab, the _design reference_ ([ADR 0001](../adr/0001-renderer.md)).
It draws widgets with the same rules the Rust core will follow and shows the design boards as
live pages.

## Run it

```sh
nix develop -c bun install      # first time
nix develop -c bun run lab      # Vite on http://127.0.0.1:7971 (7970 is the hub's)
```

Pages (hash routes): `#/simulator` (the landing page, below; with the hub: [Hub mode](#hub-mode-the-simulator-as-a-device)),
round 5's refined boards drawn by the lab's layout (`#/r5-sizes`, `#/r5-lengths?status=working`
(or `ask`, `done`, `failed`, `warning`, `info`), `#/r5-compare`, `#/r5-outcomes`, `#/r5-mixed`,
`#/r5-moments`, `#/r5-icons`; under each specimen what gave way, as the boards note it),
`#/talk` (the shrimp overlay in every state over the boards' Pasta timer, as the simulator draws
it; `?bare#/talk?state=<name>` one screen at 480 × 480, the names of `shrimp-render --bin
overlay`),
`#/r3-elements`, `#/r4-elements`, `#/r3-ladder`,
`#/r4-handoff` (the older boards' screens, in the version-2 design), `#/sizes` (every element at the five sizes) and `#/scenarios` (the
scenario viewer; `#/scenarios?id=<scenario>` opens one). Query flags: `?bare` hides the
navigation, `?freeze` stops the clock (time values show the scenario's start). Everything is
offline: Space Grotesk is bundled (`packages/lab/fonts/`, OFL).

## The OS simulator

`#/simulator` (`#/simulator?id=<scenario>` opens one): the device at the panel's 480 × 480
pixels and at its real size (the screen is 39 mm wide, drawn in CSS millimetres: right only if
the monitor's DPI is what the browser assumes), scenes from `packages/os`, animated.

- **Buttons:** the real hardware has three buttons on the device's **top edge**, so the frame
  draws them there, in a row, left to right: up (`top`), select (`middle`), down (`bottom`)
  (click or tap; hold for a long press), or the keyboard: ↑ top, Enter (or →) middle, ↓ bottom;
  hold 800 ms for a long press (the device's long left / right). The order is the real board's (confirmed on the device
  2026-12-07): left is up, right is down; from an even split, right opens the first pane and
  every further right press the next, left the last pane and then the previous (the user's rule,
  2026-12-11). The table is in `docs/design/README.md#buttons`.
  **A grid alone full screen** (#222) takes left, right and middle itself, as the board does
  (`sim/grid.ts`): left and right step its pointer, middle opens the pointed agent full screen
  and goes back; at the ends the press goes on to the OS (or the hub).
  **Holding left to put away** (round 9, #251, `sim/hold.ts`, the twin of `shrimp_core::shelf`
  and the release rule of `shrimp_core::press`): as left goes down on the widget you look at
  (`lookedAt`: alone, or the open pane), `putAwayOf` says "Dismiss" (finished) or "Hide" (alive;
  in hub mode only to a hub whose `welcome` said `shelf`). `HoldMark.tsx` draws the mark with its
  glyph and the word in the byline's time slot from 0.3 s; at 0.8 s it is armed and the release
  puts the widget away: the local OS's `put-away`, or `dismiss` to the hub (`usePutAwayHold`,
  and `holdOf` / `onButtonUp` on `Device` and `useButtonKeys`). A question's hold acts at 0.8 s
  while held, as before. **The shelf** (#252, `leftHold`, `shelfAt`): where something is on the
  shelf the hold is the ladder, and at 1.6 s (0.8 s where nothing is looked at) it opens the shelf
  while held, the mark with the shelf's glyph (`markGlyphOf`): the local OS's `shelf` input, or
  the `shelf` event to the hub (`client.openShelf`). The shelf is the grid `os:shelf` that
  `shelfSpec` (`packages/os`) composes; in the local simulator `playback.ts` adds it while open
  (`withShelf`), and middle or a tap on its hero chooses (`shelfChoice`: the OS's `choose`, or
  the hub's). A flick right from the left edge (`SHELF_BAND`) opens it too, and does nothing when
  the shelf is empty. Where nothing is looked at the mark says "Shelf" (`markWordOf`). Stepping
  the open shelf tells the OS or the hub it is in use at most every 10 s (`IN_USE_EVERY_MS`),
  and the pointer stays on its item's id when the shelf changes.
  Space plays and pauses, `r` restarts.
- **Touch (#145):** the screen is the device's glass, for the mouse and for fingers (pointer
  events; `TouchSurface` in `parts.tsx`): the samples go to the device's recogniser
  (`sim/touch.ts`, the twin of `shrimp_core::touch`) and its gesture to the same rule set: a tap
  on a pane opens it (again: full screen, again: back to the stack; the hub gets a `tap` event),
  a tap on an option answers at once once the scene has been still 0.4 s, flick up / down are the
  right / left buttons, a flick to the side puts away what is not a question (dismisses a notice,
  hides what is alive; in hub mode a hub without `shelf` gets only notices), a flick down from the top band
  says it would open the tiles (the simulator has no control centre), and while the shrimp
  overlay is up every touch is its (`overlay.ts` `touch`). On a grid alone full screen (#223) a
  tap on a roster icon or "+N" points at it, a tap on the pointed one opens it and a tap on the
  opened item goes back, as on the board (`gridTouch`, `gridPoint`); flicks step it as the
  buttons do. The panel says what the last gesture
  did. Hold a press on the glass 0.5 s: nothing (a grip); two fingers: nothing.
  An answered choice shows confirmed (the chosen button filled with a check, the other
  dimmed) while the OS holds the widget 1 s before it goes (the "got it"). A pane you opened or
  focused with the buttons stays when an ask that came along leaves (the OS folds back only what
  it opened); nothing on screen marks it yet.
- **Playback:** pick a scenario (or **Sandbox**: nothing scripted), play / pause / restart,
  speed 0.1×–2×, the scrubber and the step list (with the steps' notes) seek. Seeking replays
  the scenario from the start; things done by hand are dropped. Time values in widgets tick
  with the scenario clock.
- **Frame stepping:** paused, everything stands still (the scenario and the animation clock).
  **◀ Frame / Frame ▶** or `,` and `.` (they pause first) step one frame, 1/30 s, the device's
  rate. Back shows the frames drawn before (the last 10 s are remembered, while playing too);
  past those it replays the scenario to 1/30 s earlier, which drops things done by hand. Press a
  device button or poke while paused, then step through the transition it starts. The readout
  under the controls shows the scenario time in ms and, during a transition, its progress (0…1,
  linear and eased) and a content cross-fade's.
- **Content motion:** Morph, the rule ([design README](../design/README.md#content-motion-what-moves-what-scales-what-fades)).
  Under **Debug** (the bottom of the panel) Cross-fade and Snap stay to compare; the disclosure
  opens by itself while one of them is picked. A choice is remembered in the browser;
  `content=<snap|fade|morph>` in the hash overrides it (screenshots). Hub mode has the same
  picker and a motion speed (0.1×–1×, the animation clock only); no stepping there.
- **Poke:** add an agent in a status, change any widget's status, dismiss one. A hand-made
  agent that asks goes back to work when you answer it (the hub's job later). **Clear** stands
  in for the control centre's tile (#255; the simulator has no tiles): it puts everything away
  as the hub's `clear` does (`clearAll`) and says the tile's line ("5 of 6", or "nothing to
  clear" and disabled: `sim/clear.ts`, the core's twin). In hub mode the same button sends the
  `clear` event, only while the hub's scene carries `clearable`.
- **Reduce motion:** follows `prefers-reduced-motion` (cuts instead of moving); the checkbox
  overrides it.

How it is built (`src/sim/`):

- `frame.ts`: motion as data. `frameOf(scene)` places the panes (rectangles in design units);
  `interpolate(a, b, t)` is the frame between two frames; `transitionMs`, `ease` (from
  `tokens.json` `motion`), `cornersOf`, `separatorsOf`, `layoutSize`. Pure, tested
  (`frame.test.ts`); the Rust core will follow it.
- `SceneView.tsx`: **the seam.** `<SceneView scene widgets now time onInput />` draws a `Scene`
  with the widget specs by id and animates whenever the scene changes (from wherever the panes
  are, also mid-transition). `useMotion` and `<FrameView>` are its parts (the page keeps the
  motion in its own state and draws one frame twice). It knows nothing about where scenes come
  from.
- `motion.ts`: what a view remembers to animate (the transition in progress, each widget's
  content with the spec before while it cross-fades, and when a new scene interrupts a move
  what each pane showed then): `startMotion`, `follow`, `frameAt`, `layersAt` (`hold`: a change
  that came with a move keeps its old spec until the move ends; `start`: the snapshot the
  interrupting move morphs from). Pure, tested (`motion.test.ts`).
- `content.ts`: what a pane's content draws in one frame, as data (items and touch targets):
  `restContent` (its layout, laid out for the corners of its end, never of the moving
  rectangle), `movingContent` (two ends, or a snapshot and an end, interpolated by
  `render/interpolate.ts`), `paneContent` (either, as `SceneView` decides). Pure, tested
  (`content.test.ts`).
- `transitions.test.ts`: every transition of every scenario, Morph and Cross-fade: the first
  frame of a move is the picture before it (also when it interrupts another move), its last
  frames are one frame of eased motion from rest, and frame by frame (1/30 s) every element
  follows a straight line in the move's progress (a jump of more than a unit fails).
- A moving pane in a frame carries `ends` (both rectangles, both layout sizes and corners, the
  eased progress); `SceneView` draws `content.ts`'s items in Cross-fade and Morph, and
  `WidgetPane` at rest. Panes sit at whole units plus a sub-unit `translate`, so at the slow ends
  of a move they creep smoothly instead of stepping a unit at a time.
- `grid.ts`: a grid's device state (#222), the twin of `shrimp_core::hub::Hub`'s: each grid's
  pointer (held by item id, else the first) and an opened item. `gridPress` takes a short press
  as the board does on a grid alone full screen with a pointer (left and right step, middle opens
  the pointed item as an ordinary widget, `openedSpec`, and goes back; at the ends nothing is
  taken), `gridFollow` closes the opened item when the grid is not alone full screen any more,
  the item left or the grid fell to text rows, and `drawnSpecs` gives the specs as drawn (the
  pointer as the Entities element's device-only `~pointer` prop, which `layoutEntities` reads,
  or the opened item in the grid's place). Both simulators run presses through it before the OS
  or the hub (`playback.ts` `send`; Hub mode's `gridTakes`); touch and the OS see the specs as
  sent (`sentSpecs`). Not yet the board's carry rule (the pointer to the item that changed
  last, #226). Tested (`grid.test.ts`).
- `touch.ts`: touch as the device does it (#145): the recogniser (`Recogniser`: a tap, a flick
  in four directions, the top edge, the grip and palm rules), the hit areas (`optionAreas`,
  `targetAt`, the grid's roster: `rosterAt`) and the rule set on the scene (`sceneAction`; its
  `grid` is the grid whose roster takes taps), on `metrics.Touch`. Tests
  (`touch.test.ts`) play the shared gesture traces (`packages/schema/touch-gestures.json`) that
  the core's tests play too.
- `shelf.ts`: the shelf's hint (ADR 0017) as the device draws it
  (`shrimp_core::display::shelf_hint`): a handle on the left edge while the frame's `shelf` or
  `overflow` is set, in the quiet ink of the pane under it; `FrameView` draws it last. The
  scenario `shelf` plays putting away and bringing back. A widget that was not on screen (on the
  shelf, waiting for room) arrives with its new content instead of cross-fading from its old one
  (`follow` in `motion.ts`), as the core morphs only panes at both ends of a move.
- `dots.ts`: the position dots (#81) as the device draws them (`shrimp_core::dots`, the same
  numbers): `followDots` keeps their clock in the view's memory (`Motion.dots`: a move or
  arriving in focus starts the 2 s), `dotsAt` says what to draw at a time (all of them, the
  shrink, then only the asks), `FrameView` draws them over the panes. Frame stepping and
  `?capture` replay them like the panes (a scene seeked to shows all of them, as `shrimp-render`
  draws them; `play=2500` shows them at rest). The device's wake and `tune dots=` have no
  counterpart here; `dotsAt` takes the mode. Tests: `dots.test.ts`.
- `playback.ts`: the local scene source: a scenario played through the reducer as the clock
  runs (`advance`, `seek`), plus inputs and hand-made widgets (`send`, `put`, `remove`,
  `setStatus`). Tests: `playback.test.ts`. The hub is the other source ([Hub mode](#hub-mode-the-simulator-as-a-device)): it
  sends `scene` and the widget specs; button presses and touches go to it as `event`s instead of `send`.
- `Device.tsx`: the case and the three top-edge buttons (touch targets of at least 44 px); `sandbox.ts`: hand-made agent widgets;
  `parts.tsx`: what both sources share (the source switch, the two screens); `useButtonKeys.ts`.

## Responsive: phones to wide desktops

The lab is used on a phone as much as on a desktop (the hub serves it at `/`). From 360 px wide
up, portrait and landscape, no page scrolls sideways:

- **Simulator:** the device is the hero and is scaled to fit the viewport (`useFit` in
  `sim/parts.tsx`, `unitFor` in `sim/Device.tsx`: as wide as the column, as tall as the
  viewport minus the navigation, at most 2.5 px per design unit; a phone's address bar sliding
  away does not rescale it). Portrait: device on top, controls below. Landscape and wide: the
  device stays in view on the left, the controls scroll on the right. The real-size device
  shows beside the hero from 1200 px.
- **Touch:** each button's touch target is at least 44 px (it reaches into the room above the
  case and onto the bezel, never onto the screen), `touch-action` stops double-tap zoom and the
  300 ms delay, and there is no text selection or callout on a long press. Controls are 44 px
  high on phones and touch screens.
- **Navigation:** one row that scrolls sideways inside the bar. **Boards:** less padding, grids
  reflow to fewer columns, the collapse ladder scrolls inside the page.
- The viewport meta has `viewport-fit=cover`; padding follows the safe-area insets.
- Nothing drawn inside the 240 × 240 screen depends on the viewport. `?bare` is unchanged: the
  case at 2 px per unit for screenshots.

## Hub mode: the simulator as a device

The simulator's **source switch** has Scenario, Sandbox (both local, above) and **Hub**: it then
connects to the hub as a device and draws what the hub sends, end to end.

```sh
nix develop -c bun run demo      # builds the lab, starts the hub; open http://127.0.0.1:7970/
```

A page served by the hub lands in Hub mode (the hub answers `/health` as one); the dev server
(`bun run lab`) lands on Scenario, and `#/simulator?source=hub` or `?hub=<url>` opens Hub mode.
The hub URL is the page's own origin (`ws://…/device`, `wss://` behind https) when a hub served
it, else `ws://127.0.0.1:7970/device`; `?hub=ws://127.0.0.1:7975/device` (or `127.0.0.1:7975`)
overrides it. `?bare` shows just the screen.

- **What you can do:** the three buttons and Choice / Toggle touches go to the hub as `event`s,
  numbered and re-sent after a reconnect until acknowledged; the hub decides what follows. There
  are no playback controls: nothing is played locally. [Shared checklist](#paired-checklists-367)
  edits are sent once.
- **Talking (the shrimp overlay, #118):** press the middle button twice (Enter twice, within
  250 ms) and the shrimp rises, listening (`listen-start`); type in the text field (it stands in
  for your voice: the level moves while there is text), then the middle button (or Enter in the
  field) sends it (`listen-end` with the text); left dismisses; on a question left is No and
  right is Yes. A single middle press goes to the hub 250 ms later, as on the board. Listening
  with an empty field closes after 8 s. As on the board (the first spoken playtest): listening
  shows the microphone until something is typed, then the level; when the hub turns this
  page's exchange to listening (a reply that awaits) it sends `listen-start` by itself; a
  `stop` `cap` shows the dots with "Stopped at 30 s"; the link dropping while it listens or thinks shows "I lost the
  connection. Try again."; and while the shrimp is up, scene changes underneath cut instead of
  moving. Typing and **Say** without opening the overlay sends a
  `say` as before. A reply keeps its own clock (design round 8): a bar that fills, parts of three
  lines that turn once each (right or a tap: the next part), held while the mouse button or a
  finger rests on the screen or after a middle press (again: it goes on); to a hub that sends
  `paced` it says `shown` and `hold`. Round 8's listening is there too: the waves grow out of
  the microphone, the microphone pales at 6 s with nothing typed, a bar fills under the waves
  from 25 s, a reply that awaits ends its bar in a small microphone, and a reply with no text is
  the nod; an error leads with the warning mark, has the bar and the cross eye, and the link drop
  waits 10 s before "Still no connection" or "I'm back. Say it again?" (`#/talk` has each as a
  screen). The overlay is `sim/overlay.ts` (pure: the state machine,
  the double press, the timers, the text fit, the reply's clock, `overlayDraws`) and `sim/Overlay.tsx` (draws it; the dim is a black
  layer at half), the same numbers as the core's `overlay`. `sim/vectors.test.ts` replays the
  core's round-8 vectors (`crates/shrimp-core/tests/overlay-vectors.json`: the reply's clock, the
  question guard and got it, the header and its cutting, the link drop's one automatic listen)
  step by step, so a change in the core fails the lab until it follows ([core.md](core.md)).
- **The encrypted link (protocol version 3, #121):** the simulator speaks version 3 like a board
  will: `?v=3`, a Noise `NK` handshake through `@openshrimp/link` (the board's Rust as
  WebAssembly, [link.md](link.md)), a `hello` signed over the handshake hash with its own Ed25519
  key, every message sealed. **Its key** is a seed in this browser's `localStorage`
  (`openshrimp.simulator.seed`: one identity per browser profile; a private window gets a new one
  per load). **The hub's key** is pinned at pairing (#125): the simulator **pairs like a
  board**. Not paired, it shows "Ready to pair · openshrimp device pair" (full orange); once
  someone runs that on the hub's machine, it shows the QR code and six digits, the hub's name in
  the byline, and after the code is typed "Checking the code", then the celebration and "Here I
  am.", and it connects over `NK` to the key it pinned (`openshrimp.simulator.hubs` in
  `localStorage`, per hub URL). A wrong code: "Wrong code" for 2 s, then the new code ("2 of
  3"); three in a row: "Pairing paused · Press or tap to retry" (any button or a tap). A hub that
  cannot prove the pinned key: "Can't verify the hub"; the panel's **Forget hub** unpins it and
  pairs again. The screens are design round 7's as the board draws them (#147, `sim/splash.ts`
  and `sim/Splash.tsx`, the core's numbers): the title card while it connects ("Connected" held
  1.2 s, then the first pane grows over it), P2 with the QR code of the pairing address
  (`pairingAddress` from the link's WebAssembly, encoded by `uqr` at version 6, level M: the
  same modules as the core, tested against `crates/shrimp-core/tests/pairing-qr.json`; a tap on
  it or the middle button shows it larger), the "Reconnecting" strip and the sleeping card after
  two minutes. `#/splash` draws every state (`?bare#/splash?state=<name>`: one at 480 × 480, the
  names of `shrimp-render --bin splash`). **Under
  `serve --dev`** (the lab's dev flow, `bun run demo`) the hub gives its key at `GET /link-key`
  and lets the unpaired key in: no pairing. The page closes its link on `pagehide`.
- **Another protocol version (`?protocol=5`):** the simulator says that message version in its
  `hello` (default: this build's), to stand in for a shrimp newer or older than the hub. A hub
  that does not serve it fully keeps it on the lifeline (ADR 0015, section 5;
  `device/lifeline.ts`, the core's rules). The simulator then shows the device's own "Older hub"
  card (round 10's H1, `UpdateCardView` `older`); it stands. With an image in the hub's
  `<data dir>/firmware/` that the simulator will take (signed by the hub's key only after its Yes
  to that key), the card has the pill "Go back": a short right press or a tap on it opens
  "Downgrade to <version>?" in place. The question is guarded like the trust question: nothing
  begun before it appeared plus 500 ms counts. A long press of the right button (the whole hold)
  sends `update-request`. A tap may say Cancel but never Go back. The long middle press, a flick
  up, a short middle, the left hold, a tap on Cancel and 20 s without a press (`olderLapse`)
  bring the card back. `#/splash` draws the card and the question (`cc-hub-older…`,
  `cc-shrimp-older`, the names of `shrimp-render --bin splash`). An overlay approval
  and the trust question come first: the core's one order (`LAYERS` in `sim/screen.ts`, from
  `shrimp_core::screen::Layer`); the simulator's tick closes an outranked screen unanswered and
  opens one only while the overlay is closed, its guard restarted (`olderSeen`, `trustSeen`). When the hub turns the Yes
  down, the screen shows again with its words. A new `lifeline` that says something else
  replaces the open screen (the guard restarts). The simulator takes no firmware: an offer
  from the owner's command (`origin` `owner`) is ignored. **"Update?"** (design round 10, #265;
  `device/update.ts`, the core's `update::ask` rules): the hub's own offer (`openshrimp device
update --ask`, `origin` `auto`) on the encrypted link to the pinned hub asks on the screen
  (`sim/Splash.tsx` `UpdateCardView`) when it is the layer `question`'s turn, the link is up, the
  hub's scene shows, the overlay is closed and nothing was pressed or touched for a minute. A
  whole hold of left (Later) or right (Update), the pill filling from 0.3 s, or a tap on a pill
  (begun 0.5 s after it showed) answers. Later sends `refused` `approval` at once (and the same
  image is answered so at once for 24 h, until the page reloads); Update wears its check 1 s,
  then sends `refused` `slot` (the page has no firmware to write). The rules are the core's case
  for case: `update.test.ts` replays the core's `update/ask-vectors.json` (`SHRIMP_ASK_WRITE=1
cargo test -p shrimp-core ask_vectors` writes them after a deliberate change). `#/splash` draws every update
  card (`u1-…` to `u5-…`, the names of `shrimp-render --bin splash`).
  After the restart (#266): `device/after.ts` mirrors the core's `update::after` (the reason
  table, the card's and the strip's moments) and `after.test.ts` replays its
  `update/after-vectors.json`; `#/splash` draws "Connected · 0.3.0" (`4-connected-after-update`),
  the strip (`u6-…`), "Went back" (`u7-…`) and "Stopped" (`u8-…`). The simulator never restarts
  into an update, so these show on the splash page only. The hub lists no way back to a simulator and refuses its ask unless it runs
  with `--dev`. Trust answers and `update-request` go out only when the core's `outgoing` rule
  says so (the same vectors). The rules are checked against the core's `lifeline-vectors.json`, and the
  core's recorded `lifeline-exchange.json` is played through them.
- **Status line** (right side): _Connected to the hub · encrypted · n widgets_ (or _not
  encrypted_ on version 2), _Connecting …_, _Lost the hub,
  reconnecting …_ (the last screen stays, time values keep ticking, retries every 0.5–4 s) or _Hub
  not running at … Start it with: openshrimp serve_. A hub that refuses the device (version,
  catalog) ends the retries and says why.
- **Empty screen:** the empty state (#147, E1): black but for a shrimp of 36 in the orange at
  half strength, stepping 2 units round a square every 15 s (the scenario simulator draws it
  too, on the scenario's clock). Never beside a widget, never while the hub is away.
- **Clock:** time values (`$elapsed`, `$countdown`, `$progress`) tick on the browser's clock,
  corrected by the hub's clock from `welcome`.

How it is built (`src/device/`): `state.ts` and `rows.ts` are the device in pure functions (apply
`welcome` / `define` / `patch` / `scene` / `forget` / `ack` / `error`; number, keep and re-send
events), `client.ts` is the thin WebSocket shell (version 3: connect to the pinned hub, or pair
and show the code, or the `--dev` key; version 2's hello without `secure`; backoff,
subscriptions; the socket is injected), `secure.ts` the simulator's key, its pins and the `--dev`
key, `renderable.ts` turns a compiled widget (what `define` carries: flat, bindings
resolved, time bindings left) into the spec the renderer draws (a `Widget` root over the
elements in keep-order; no re-validation), `hub-url.ts` the URL and the status text. Tests:
`state.test.ts`, `client.test.ts` (fake socket and timers), `renderable.test.ts`,
`hub-url.test.ts`, and `live.test.ts`: the real client over a real WebSocket against a real hub
on a free port (MCP `show`, `ask` answered from the device, the agents API, a button, reconnect;
and over version 3: a scene and a talk exchange with no clear text on the wire).
The client is the reference for the Rust firmware.

### Paired checklists (#367)

Follow the [receiver contract](../../packages/protocol/README.md#checklist-edits) and the
[focused layout](../design/README.md#focused-shared-checklist). Only a pinned encrypted
v3 connection that advertised row edits gets the echo. `device/rows.ts` checks the whole
drawing before the client publishes a patch. The focused page object identifies the
pixels and offer together. Changing either or turning a page replaces that object.
The first focus picks the latest unfinished row. Subsequent patches keep the reader’s page.

At rest `HubSimulator` draws that page directly, skips the content morph and waits for
a paint before starting the 400 ms guard on the real clock. Hiding or waking the tab,
a local cover or a button cancels the press and restarts the guard on redraw. The
unused offer survives a local cover. Hub talk needs a new offer. `sim/rows.ts` keeps
the original index and checks every pointer position, including the lift. A cancelled
row tap stays consumed even if a different pane appears. Flicks still navigate.

The edit shares the event counter and never enters the retry queue. A missed frame
or a ten-second timeout reconnects for full state. Only new drawings move the marks.
The byline reports a conflict or unconfirmed save for up to three seconds while
the drawing stays on screen. See the [paired Chromium playtest](../design/builds/checklist-simulator.md).

## Screenshots

With the lab running:

```sh
nix develop -c bun run lab:shots /tmp/lab-shots
```

`scripts/shots.sh` renders each board page with nix Chromium at 2× and the board's own size
(as `docs/design/rounds/render.sh` does), and puts it next to the board PNG
(`<Board>-vs-lab.jpg`, board left, lab right). Look at every pair yourself.
`bun run lab:r5 /tmp/openshrimp-r5` does the same for round 5's refined boards (`R5bSizes`,
`R5bLen*`, `R5bCompare`, `R5bOutcomes`, `R5bMixed`, `R5bMoments`, `R5bIcons`) and the `#/r5-*`
pages: the pages draw only the boards' refined frames, so compare those. For interactive
checks use the `playwright-cli` skill; on NixOS point it at nix Chromium with a config file
(`browser.launchOptions.executablePath`) and run it with `env -u LD_LIBRARY_PATH`. The current
comparisons are in [docs/design/lab/](../design/lab/).

Motion strips, with the lab running:

```sh
nix develop -c bun run lab:motion /tmp/lab-motion
```

`scripts/motion.sh` renders each motion (peek rising and settling, split to thirds, the
accordion opening, focus growing, dismissal) frame by frame in capture mode and puts the strip
under the matching motion-board frames (`<motion>-vs-boards.jpg`). Capture mode is
`?capture&bare#/simulator?id=<scenario>&seek=<ms>&play=<ms>`: the simulator seeks to `seek` at
rest, plays `play` ms in 10 ms steps and stops, so every frame is exact. With `?capture`,
`window.__sim` (`advance`, `seek`, `step`, `press`, `add`, `play`, `pause`) steps it from
playwright (`step(n)`: n frames of 1/30 s; `add(status)`: a hand-made agent). `CONTENT=snap`
(or `fade`, `morph`) picks the content motion.

Every frame of one transition, per content motion, as contact sheets:

```sh
nix develop -c bun run lab:frames /tmp/frames peek split-in-motion 4900 40 "snap fade morph"
```

`scripts/frames.sh <out> <name> <scenario> <seek-ms> [frames] [modes]` renders frame n at
`play = n/30 s` (one capture page load each, six at a time) and writes `<name>-<mode>.jpg` with
the frame number under each frame. Step through them looking for jumps: an element that moves
or resizes by more than a few units between neighbouring frames while the rest moves smoothly.
Jumps where moves start and end, checked on screenshots:

```sh
nix develop -c bun run lab:jumps /tmp/jumps outcomes-4s outcomes 4000 960 morph
```

`scripts/jumps.sh <out> <name> <scenario> <at-ms> [move-ms] [mode] [frames]` renders the rest
frame before the scene change at `at-ms`, the first and last 4 frames of the move and the rest
frame after, finds the vertical shift that lines up each neighbouring pair, flags 3 px or more
(exit 1) and writes `<name>.jpg`: the frames with reference lines and the difference images.
`LAB_URL` points it at another lab (e.g. a checkout of `main` on 7972) for before/after.

Seeks that show the common moves: `split-in-motion` 4900 (peek settles into the split), 7950
(focus opens), 13950 (thirds), 18950 (an ask leaves, 1 s after its answer); `accordion-in-motion` 2950 (accordion),
7950 (focus); `agents-and-timer` 7950 (Working → Done in place, white).

## On the real panel

To judge a design (a board from `docs/design/rounds/png/`, a lab screenshot) on the board's
AMOLED at true size: `crates/shrimp-firmware/preview.sh` streams any PNG or JPEG to the panel
over USB, `--crop x,y,w,h` cuts one device screen out of a larger board. See
[firmware.md](firmware.md#panel-preview-a-design-on-the-panel).

## Where things live

- `src/render/`: the renderer, separate from the pages.
  - `interpolate.ts`: a pane's content between two display lists, as data: `interpolateContent(a,
b, size, k, { mode })` → items (a placed draw, an opacity, for text a scale about an origin).
    Matching by key, fades, text scaling, colour mixing. Pure, tested (`interpolate.test.ts`:
    exact ends, continuous and monotonic text, differing text cross-fades). The Rust core will
    follow it.
  - `layout.ts`: widget + pane size → display list. Picks the step (`stepFor`), applies the drop
    table, the element cap and the space budget, sizes the value, places elements by type.
    Pure; text widths come from an injected `measure`. Tests: `layout.test.ts`.
  - `draw.ts`: the display list types (text runs, rects, glyphs, QR, edge gauge). Every draw has
    a stable `key` (`<element>/<part>`, e.g. `shrimp/body`, `bar/fill`, `list/row:Tests/dot`),
    unique in its list and the same at every size; motion matches draws by it.
  - `WidgetPane.tsx`: `<WidgetPane widget size={{w, h}} now />` paints the display list. Also
    takes `corners` (the radii the pane sits in), `surface` (the OS's alternation), `step`
    (catalog pages only) and `onInput` (touch targets: the layout's `hits`, Choice buttons and
    Toggles, the rectangles the device will hit-test too).
  - `DeviceFrame.tsx`: the 240 square with its 46-unit corners, scaled.
  - `tokens.ts`: typed access to `packages/schema/tokens.json`; `Glyph.tsx` draws
    `packages/schema/glyphs.json`.
- `src/pages/`: the board pages, the scenario viewer and the simulator. Board pages only
  compose panes; the scene policy (focus, stacks, peeks) is `packages/os`, drawn by `src/sim/`.

Every number and colour comes from `tokens.json` and every shape from `glyphs.json`. A visual
constant that lives only in the lab is a bug: the Rust core reads the same files.

## Add an element

1. Catalog and props in `packages/schema/src/catalog.ts`; drop row (form per step) and metrics in
   `tokens.json`; any new shape in `glyphs.json`. Run `bun run generate` in `packages/schema`.
2. In `layout.ts`: give it a place in `columnOrder` (`tokens.json`) and a block in
   `columnBlocks` (full, half), and a slot in `layoutRow` if it shows at a third or below.
3. Add it to the cards in `src/pages/Elements.tsx` and a row in `src/pages/Sizes.tsx`, and a
   collapse test in `layout.test.ts`.
4. Render the pages, compare, and put the screenshots in the PR.

## Keeping the Rust core in step

The core's tests compare its layouts, frames and content morph with the lab's, scene by scene
(`crates/shrimp-core/tests/fixtures/`, written by `src/core-fixtures.ts`: each transition's
frames and, at the same moments, the items `movingContent` draws in content motion `morph`).
After changing `layout.ts`, `frame.ts`, `render/interpolate.ts`, `sim/content.ts`, the tokens or
a scenario, run `nix develop -c bun run core:fixtures`;
a lab test fails while they are stale, and the core's test then shows where the two now differ
([core.md](core.md)). The recorder plays scenarios the way `sim/playback.ts` does (a widget the
OS still holds after its dismissal keeps its spec, an answered Choice is drawn with its answer):
change both together.
