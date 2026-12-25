# Architecture

> Status: agreed at the kickoff brainstorm (2026-12-04), extended after the first playtest
> (2026-12-07: ADRs 0006–0009, the assistant, apps, integrations, pairing) and again for Iteration 3
> (2026-12-09 and 10: ADRs 0010–0013). Built: the schema, the OS, the protocol and the hub; the
> Rust core, which lays out, composes and draws scenes on the board and in the browser (#31, #32,
> #34); the hub driving the assistant's brain over ACP (#107), the talk flow (#108), the shrimp
> overlay (#118, #123) and voice (#119); the encrypted link and pairing by a code, on the hub, in
> the simulator and on the board (#121, #125, #132); the secret store, connections with OAuth and
> apps that reach them (#127, #129, #137, #139); touch, the splash and the pairing moment on the
> board (#145, #147); the phone app, enrolled and on the hub over the owner role (#153, #156,
> #162); talk ownership (#100); setup over USB and safe mode on the board (#103, #105). Decisions are in
> [docs/adr/](adr/); this document is the map. Update it when the shape changes.

## The parts

```
 assistant's brain (your harness, later built in)   phone (PWA now, Expo app later)
     ▲ ACP (voice → agent)  │ MCP (screen, apps, gateway)  ▲ setup, handoff, later Bluetooth
     │                      ▼                              │
 ┌──────────────────── controller ("hub") ──────────────────────┐
 │ device link · scene policy · widget validation · apps        │
 │ (sandbox, store, schedule) · integrations (MCP client and    │
 │ gateway) · plugins (agents first) · secrets · pairing · STT  │
 └──────────────────────────▲───────────────────────────────────┘
                            │ device protocol (WebSocket over Wi-Fi, later BLE GATT)
                    ShrimpOS on the device
       draws scenes · animates · buttons, touch · mic, speaker · clock
```

- **Device (ShrimpOS):** draws what the controller sends, animates between scenes, handles
  input locally so it feels instant, and reports events. It holds no secrets beyond its own key
  ([ADR 0009](adr/0009-device-identity-and-pairing.md)) and never runs generated code.
- **Controller:** a _role_, not a server. First a local Bun process (`openshrimp serve`) next
  to your harness; the same code on a home server; later the phone app ("pocket mode"). A
  friend's shrimp may use your controller ("the reef"). See [ADR 0003](adr/0003-device-protocol-and-controller.md).
- **The shrimp assistant** ([ADR 0006](adr/0006-assistant-and-agent-roles.md)): the persona the
  user talks to, shaped by our MCP server. Its brain is the agent the user already runs, driven
  by the hub over ACP, or a model through an API, in one of two roles: the assistant, or a
  cheap model for short rewrites ([ADR 0012](adr/0012-the-brain-over-acp.md)). It **composes
  the screen** (`show`, `update`, `ask`, `put_away` and `bring_back`, apps, reading the screen)
  through a token with the compose grant.
- **Watched agents:** agents doing their own work (coding agents first) **report** their status
  (working, needs you, done, failed), their project and a headline (what they are doing, in plain
  words) through a thin integration per harness to the hub's agents API
  (`PUT /api/agents/:id`); the hub builds the agent widget (or, with `serve --agents-view grid`,
  one grid of all agents and an ask widget per open question), so every harness looks the same, and
  asks the cheap role for a short headline when the reported one is too long for a pane. They
  don't compose the screen. The first is the Claude Code plugin (`integrations/claude-code/`:
  hooks, one POSIX shell script, no runtime to install; `openshrimp connect claude-code` sets it
  up). See [agents/claude-code.md](agents/claude-code.md).
- **Phone:** handoff for anything too fiddly for the device, and the place where the hub is set
  up (connecting MCP servers, signing in, grants, paired devices, the list of apps). A PWA
  served by the hub under `/app/` first (`packages/app`, over HTTPS, or on loopback); an Expo app
  later for Bluetooth setup, pocket mode and iOS data (calendar, reminders). It is **a paired,
  trusted peer in the owner role** on the device link ([ADR 0014](adr/0014-the-phone-app-and-the-hub.md),
  proposed, partly decided, built): it sees the state (shrimps and their screens, asks, apps,
  connections, settings) and answers asks (naming each ask's revision, as a shrimp does), sets
  approvals both ways, pairs shrimps, signs in and picks models; programs and credentials stay at
  the hub's shell. It never owns a talk exchange: it holds no microphone.

## Widgets

A widget is **content**, not layout ([ADR 0002](adr/0002-widget-format.md)):

- **Envelope:** a json-render spec using our **device catalog**: a `Widget` root with a
  **flat, ordered** list of elements from the 18-element catalog
  ([design/README.md](design/README.md#element-catalog)), plus `schemaVersion` (2 since design
  round 5, [ADR 0002](adr/0002-widget-format.md) amendment 2). Root props: `status`
  (`calm | working | notice | needs-you`), an optional `surface`, and what the OS draws in the
  **byline**: `kind` (the icon: `agent`, `timer`, `reminder`, `mail`, `battery`, `device`, `app`),
  `mark` (the state badge: `check`, `cross`, `warning`, `info`, validated against the status;
  the OS adds `question` to an ask) and `since` (the time).
- **A byline over a hero:** every pane starts with the kind icon and its badge, the name (the
  `Label`) and the time, all drawn by the OS; then the **hero**, a `Headline` (a phrase in plain
  words) or a `Value` (a number, a time), never both, never a state word. The drop order is the
  same everywhere: the detail, the seconds of the time, the time, the headline steps down, the
  headline is cut, the name is cut. An ask keeps its buttons down to a third.
- **Keep-order is the order of the root's children**, most important first: as the pane shrinks,
  the OS fills the space it has from the front of that list and drops the rest. It is not a
  visual order: the OS places elements by type (the byline first, the hero under it, the detail
  below, …). One list means the two can't drift apart, and the widget can't smuggle layout in
  (principle 2). Where each element drops out is the profile's **drop table** in
  `packages/schema/tokens.json`; every other rule that is a number (sizes, gaps, the ask forms,
  the badge) is a token there too, so the lab and the Rust core read the same rules.
- **Strict rules on top of json-render:** no nesting beyond the root, only device-catalog
  elements, size limits per element (e.g. up to 7 steps, 12 trend bars). Loosening a rule later
  is a schema change, not a format migration.
- **The OS owns layout.** The widget never says where things go. A **form-factor profile**
  (first: `square-240`, 240×240 design units, 46-unit corner radius, rendered at 2× on the
  480×480 panel) defines pane sizes, stacking rules and drop thresholds. A new screen shape is a
  new profile, and existing widgets keep working.
- **Fallbacks:** each element declares a simpler fallback (e.g. steps → bar) for profiles or
  devices that lack it. The device announces its profile and catalog version in `hello`; the
  hub refuses a device on another catalog version, except version 1 (firmware from before #68):
  it gets each widget compiled down to version 1 (`packages/hub/src/catalog1.ts`), and a
  `define` carries the root's `kind`, `mark` and `since` next to `status` and `surface`.
- **Source of truth:** `packages/schema` (Apache-2.0) holds the catalog, `validateWidget()`
  (errors written for the model to fix), the time-value evaluator, `tokens.json`, the scenario
  files and JSON Schemas generated from the Zod schemas.

## Sent pages

A phone page has its own versioned catalog in `packages/schema` ([ADR 0018](adr/0018-pages-and-widgets.md)).
The author supplies a title and parts in reading order (text, links, comparisons and short trends).
The reader owns the layout and the hub supplies trusted sender information separately. Live parts
use typed hub resources independently of widgets. Each view has its own lifetime.
The assistant can [send a requested page](agents/hub.md#asking-for-a-page) with the write-only
MCP tool `send_page`. The hub binds the brain or verified compose token to the delivery.
Watched agents and scheduled apps have no page tools. The brain log records the outcome alone.
The hub keeps [one inbox](agents/hub.md#page-inbox) across the owner’s phones. Acknowledging a
read starts a seven-day clock unless kept. Unread pages wait, up to twenty. Each series replaces
its preceding unkept edition within that sender’s inbox history. After a fresh delivery
the hub can send [one encrypted alert](agents/hub.md#sent-page-notifications-337) per
opted-in phone. The delivery ID opens the page, even when newer pages have arrived.

The [encrypted owner role](../packages/protocol/README.md#sent-pages) offers a live list of
summaries to enrolled phones. Only the phone opening a specific delivery gets its body.
The client checks the catalog and delivery ID before handing it to the reader. A separate
read acknowledgement lets the reader wait until the page is visible. Page operations cannot
answer asks. Device messages, HTTP endpoints and MCP expose no inbox reads.

[Shared lists and countdowns](agents/hub.md#shared-resources) have their own private snapshot.
The hub derives timer work from the committed resources at startup and after every change.
Page expiry and widget visibility leave them alone. Only the built-in assistant’s in-memory token
can discover or call [`live_page`](agents/hub.md#live-pages-from-the-assistant) over MCP.
It creates and finds its own sources, changes them by exact version and delivers letters
with [Text parts bound to them](agents/hub.md#page-bindings). The v1 body stays static. An enrolled
phone can separately [watch one delivery](../packages/protocol/README.md#live-parts-on-one-open-page)
per link. The hub checks the current watch, offered rows and durable revision on every
edit under [ADR 0018](adr/0018-pages-and-widgets.md).

Only an explicit `live_page` **show** request binds the whole assistant source to a
[private widget](agents/hub.md#private-widgets) on every paired encrypted shrimp. The hub
stores that choice separately and rebuilds the List or countdown from committed
resource data. A [negotiated row offer](../packages/protocol/README.md#checklist-edits)
lets a paired shrimp set a row on the exact shared checklist it saw in focus. Countdowns
stay read-only. **Stop** removes the drawing without changing the source or a page.

## Live data

The device evaluates no expressions. Live data comes in four typed forms:

| Kind          | Example                                                 | Mechanism                                                                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Time-driven   | timer, stopwatch, "leave in 12 min", progress over time | A **time binding** sent once (`$countdown` to a timestamp, `$elapsed` since one, `$progress` between two). The device computes it every frame from its own clock; it keeps ticking when the link drops. This fixed, typed set is the only logic on the device. |
| Pushed values | CPU load, throughput, PR count                          | The hub resolves `$state` bindings and sends **patches** for changed values, rate-limited (e.g. ≤ 2/s per widget). The device animates between values.                                                                                                         |
| Series        | trend element                                           | The hub appends samples; the device keeps a ring buffer of the last 12.                                                                                                                                                                                        |
| Local input   | toggle, choice, phone option                            | The device reacts at once and sends an **event**; the hub confirms or corrects.                                                                                                                                                                                |

Where a value comes from (a harness via MCP, a saved widget's query, a Home Assistant sensor)
only matters inside the hub.

## Device protocol

Transport-independent: the same messages over WebSocket (Wi-Fi) now and Bluetooth GATT later.
Defined once in `packages/protocol` (Zod, JSON Schema generated), Apache-2.0; the details are in
[its README](../packages/protocol/README.md).

- **The link** ([ADR 0010](adr/0010-device-pairing-flow-and-link-encryption.md), #121): protocol
  version 3 runs every message inside a Noise channel. The device opens `/device?v=3` and speaks
  first: `NK` to connect (it knows the hub's link key), `NX` to pair (it learns it, only while a
  pairing window is open). The hub's handshake message carries the `hub` message (its
  id and name); then each frame is one Noise transport message with a kind byte (a JSON message,
  or binary bytes such as voice's audio) inside. One implementation, `crates/shrimp-link` (Rust,
  `snow`), runs on the board natively and in the hub and the browser as WebAssembly
  (`@openshrimp/link`). Version 2, the clear-text link with a `challenge`, is still served byte
  for byte to firmware released before version 3, and counted as not encrypted.
- `challenge` (hub → device, version 2 only): the first message on a clear-text connection: the
  hub's id and a fresh nonce, for the sign-in. Version 3 signs the handshake hash `h` instead.
- `hello` (device → hub): protocol version, device id, form-factor profile, catalog version, the
  elements it draws (if not all), capabilities (touch, audio, buttons), firmware version; a board
  signs in here: its Ed25519 public key and a signature over the challenge (domain separator,
  version, hub id, nonce, its key; version 3: `h` in the nonce's place, and the signature is
  required). The hub checks the signature, then whether the key is paired.
- `welcome` (hub → device): the hub's version and clock, and its time zone (`utcOffset`, #94: the
  control centre's clock; optional both ways) and the device's name in the hub's list (`name`, #147:
  the control centre's corner; optional). The device drops what it held; the full
  state follows (every `define`, then the `scene`), so a reconnect needs no resume logic.
- `define` (hub → device): a compiled widget: elements in keep-order, `$state` resolved,
  fallbacks applied for this device, only time bindings left. `id` + `rev`; idempotent.
- `patch` (hub → device): changed prop values for a defined widget (≤ 2/s per widget, last value
  wins). A change of status, surface or structure is a new `rev` and a `define` instead.
- `scene` (hub → device): which widgets are shown and how (the `Scene` below).
- `forget` (hub → device): a widget is gone for good.
- `event` (device → hub): `button`, `choose`, `toggle`, `dismiss` (the hub puts the widget away:
  dismissed if finished, to the shelf if alive, ADR 0017), `tap` (#145: a tap on a pane,
  the middle button on that pane), and for the talk flow `say`
  (a sentence), `talk` (`yes` / `no` to an approval, `dismiss`), `listen-start` (the overlay
  opened listening: the double press, #118) and `listen-end` (the middle button sent what was
  said; `text?` is the typed stand-in for speech, #119 adds audio); optionally numbered, so a
  device can re-send unacknowledged events (`ack`) after a reconnect.
- `talk` (hub → device): what the shrimp overlay shows (#108, drawn by the overlay of #118: the
  core's `overlay`, the lab's `sim/overlay.ts`): `state`
  (`idle`, `listening`, `thinking`, `reply`, `approval`, `error`), `text` (≤ 140), `awaits` for a
  reply that waits for the user, and for an approval its id and the `no` / `yes` labels. Its own
  message, not a widget: the overlay ranks above the widget UI. Sent on every change and after
  the full state when it is not idle; additive, so a firmware without the overlay ignores it (the Rust core
  reads an unknown `t` as `Unknown`, which the firmware drops).
- `error` (hub → device): with `fatal`, the hub closes the connection (wrong version, unknown
  profile, no `hello` first, a failed sign-in, a key that isn't paired).
- Voice (#119, epic #102): `listen-start` (`event`, with `format` and `rate` when audio
  follows), the audio as **binary frames** (a kind byte, a sequence number, 16 kHz mono raw PCM or
  IMA ADPCM), `listen-end` (send), and the hub's `stop` (stop streaming: the cap, refused, not set
  up, busy). Additive: a device that does not listen never sends a binary frame and never gets
  `stop`. On version 3 an audio frame travels inside the link as its binary kind (`0x02`), on
  version 2 as a binary WebSocket frame. Byte-exact in
  [the protocol README](../packages/protocol/README.md#voice).
  The board (#123) sends `pcm16` in 20 ms frames (645 bytes) and only after the hub's `ack` of
  its `listen-start`: a hub that refuses (`stop`) or does not know voice (`error`) answers before
  any `ack`, so no audio reaches it.
- Pairing (#125): the `pake-start`, `pake-reply`, `pake-confirm`, `pake-fail`, `pair` and
  `paired` messages inside `NX`, their own unions (`PairHubMessage`, `PairDeviceMessage`), read
  only by the hub's pairing core; on a connect link they are fatal. `pairing` (hub → device,
  #132, version 2 only): a pairing window opened or closed, so a board paired the old way asks to
  pair and moves to the encrypted link; additive.
- Firmware updates ([ADR 0015](adr/0015-firmware-updates-over-the-air.md), built by epic
  #174): `update`, `update-state`, `update-cancel` and a binary chunk frame, pulled by the device.
  They are the **lifeline**: stable across all versions, so a shrimp refused for everything else
  can still be updated. The hub speaks protocol N and N-1 instead of refusing every other
  version. How releases reach the hub: [Releases and updates](#releases-and-updates).

JSON on the wire for now; a compact binary encoding (e.g. CBOR) is a later optimisation behind
the same schema. In the hub, devices connect at `ws://127.0.0.1:7970/device`, and boards on the
LAN at the `--lan` listener ([docs/agents/hub.md](agents/hub.md)); `?v=3` on either is the
encrypted link.

## Scene policy (the "OS")

Decides what is on screen. Built as `packages/os`: a pure reducer, `reduce(state, input, now)`,
plus `sceneOf(state)`. It runs in the hub per device and in the lab's simulator, so both behave
the same; the device animates between the scenes it is sent.

**Inputs** are the scenario step kinds: widget added, updated, status changed, dismissed, put
away, brought back; button
pressed (short or long); touch input on a widget (a choice, a toggle) and a **tap on a pane**
(`tap`, #145: the middle button on the thing touched; flicks arrive as the buttons they equal);
plus `tick` for time rules. A notice the user opened goes quiet when they leave it (round 7:
seeing is quiet and by itself). The OS keeps only
what the policy needs per widget: its status, its own surface override (white behind a code to
scan), its insertion order and when its status last changed. Never the content: collapse is the
renderer's job, driven by the pane's size class.

**The scene** (`Scene`, defined in `packages/protocol` so the wire format stays Apache-2.0, and
re-exported by `packages/os`) is plain JSON:
the profile; the layout (`focus`, `stack`, `accordion`) and, for stacks, the direction; the panes
in stack order, each with widget id, size class (`full`, `half`, `third`, `quarter`, `strip`),
exact length in design units and surface, one of them `open` in an accordion; an optional `peek`
(widget, edge, size, surface); `overflow`, the count of live widgets with no room; `shelf`, the
count of widgets put away while alive (ADR 0017); `clearable`, what the control centre's tile
"Clear" takes (#255: all but the open questions); and in focus
with two or more widgets `dots`, the position dots' data (below). A renderer animates by
matching panes by widget id. No panes is the empty screen.

**Rules** (each has a test in `packages/os`):

- **Focus:** a lone widget is full screen. The user (middle button) or a hint can focus one of
  several; widgets that arrive calm or working then wait behind it without a peek.
- **Peek:** a widget that newly wants attention (notice or needs-you) while another is focused
  rises as a strip (34) from the bottom edge, over the focused pane. After 2 s it settles into a
  split (R2Motion: full → peek → half); a more urgent newcomer takes over a peek.
- **Stack:** up to four equal panes (half, third, quarter) in one direction, new widgets at the
  end. **Accordion:** one open pane plus strips, always vertical; more than four widgets always
  form one (six at most: one open plus five strips). Its open pane gets what the strips leave;
  an open ask is never left below a third (`stack.askMin`): the strips give way down to 30
  (`stack.minStrip`), so in an accordion of six the ask gets 80.
- **The shelf** ([ADR 0017](adr/0017-the-shelf-put-away-and-bring-back.md), design round 9):
  a live widget is in one of three places: on screen, waiting for room (`parked`), or on the
  shelf (`hidden`). **Putting away** (`put-away`: the device's `dismiss`, the assistant's
  `put_away`) dismisses what is finished (a notice, quiet or not), hides what is alive (calm,
  working) and spares an open question. A hidden widget frees its place (a waiting one takes it)
  and nothing points at it (focus, the open pane, a peek, the dots, stepping). It comes back by
  itself when it rings, asks, finishes or fails, or with news that wants attention (never for
  starting work again; the shelf never holds a finished widget), and arrives as any widget does.
  **Bringing back** (`bring-back`) puts it on screen full screen; with six on screen the
  lowest-ranked one nobody looks at waits instead, never a question or news (then the widget
  brought back waits for room). The scene
  counts the shelf (`shelf`), and the device draws a small handle on the left edge while
  anything is below the screen (`shelf` or `overflow`). One scene for every device today, so
  hiding is per hub until scenes are per device; not kept across a hub restart.
- **Seventh widget** (and beyond): it waits off screen and the scene counts it in `overflow`. A
  newcomer that needs attention takes the place of the lowest-ranked widget on screen (the oldest
  among equals; never the focused or open one). A freed place goes to the waiting widget with the
  highest rank, back in its old position. Six panes is already the limit of glanceable.
- **Priority** needs-you > notice > working > calm decides who peeks and who takes the open pane
  when a status changes. An ask (needs-you) opens when the stack has more than two panes (equal
  panes are then too small for its choice); a notice only opens in an accordion. An equal or
  lower newcomer never takes the open pane. When the ask is answered or dismissed, the pane the OS
  opened folds back (an ask still on screen opens instead); a pane the user opened or focused
  stays (no visual cue for that yet).
- **Stability:** a widget keeps its place unless its owner orders by attention; nothing else
  reorders on a status change; an `update` without a status (or surface) change returns the same
  state. **Ordering by attention** ([ADR 0011](adr/0011-widget-order-per-owner.md), #86): the
  agents by default (`serve --agents-order fixed` turns it off), no other owner yet. The
  hub sends an `arrange` input after every input, and the OS moves that owner's widgets among
  the places they hold (asks first, the
  oldest on top; failed; done, the newest first; working; calm). It waits while the user is on a
  widget: full screen among others or a pane they opened (at most a minute after their last
  press, the calm period), and 1 s after a choice.
- **Surfaces:** by status (calm black, working grey, notice white, needs-you orange) unless the
  widget sets its own. A calm pane is black unless the pane before it is black, then calm 2;
  computed over the stack order in every layout, so a pane keeps its surface when it opens or
  grows. A notice goes quiet (calm) after five minutes on screen; an `update` that replaces it
  with a different widget is news and restarts the five minutes (input `update` with `news`).
- **Got it:** an answered widget (a Choice `input`) that is dismissed within 1 s of the answer
  stays until then (`ANSWERED_MS`), so the device can show the choice confirmed before it goes.
- **Settled notices** (#94): `add` and `update` may say `quiet`: a notice that is quiet from the
  start (calm surface and rank, no peek, never opens; a long top still marks it seen). The hub
  shows an answered agent ask this way, a second after the answer: the chosen option with the
  check, not waiting for the agent's next report.
- **Position dots** (#81): in focus with two or more widgets on screen, the scene's `dots` lists
  their statuses in the order left and right page through (a quiet notice counts as calm) and
  `at`, the one in view. The renderer draws the column on the right edge and runs its timing
  (all of them for 2 s after a move, on arriving in focus and after a wake, then only the asks):
  the OS sends data, not timers ([ADR 0003](adr/0003-device-protocol-and-controller.md),
  amendment 2). A stack, an accordion and the device's own screens have none.
- **Dismissing gives the screen back:** the focus a peek interrupted returns once nothing on
  screen wants attention; the last widget left is full screen.
- **Buttons:** left / middle / right on the top edge; left (`top`) is always up, right (`bottom`) always down, in navigation and in answering. Short presses navigate; a long left / right (0.8 s) acts on the widget you look at (an ask's first / second option, "seen" on a notice); the long middle belongs to the device (its control centre, power off) and never reaches the hub (#69). The table is in [design/README.md](design/README.md#buttons).

## Rendering

Two renderers on purpose ([ADR 0001](adr/0001-renderer.md)):

- **React design lab** (`packages/lab`): the _design reference_ and the place to evolve the
  design language and motion quickly. Also hosts the OS simulator and the scenario viewer.
  The simulator draws a `Scene` plus the widget specs it names and animates between scenes
  (`SceneView`); where scenes come from is pluggable: the reducer playing a scenario in the
  browser, or the hub over the device protocol (**Hub mode**: the simulator is a device;
  buttons and touches go out as `event`s, `define`/`patch`/`scene` come in; the hub serves
  the built lab so `openshrimp serve` is also the simulator's address). Motion is data too: `interpolate(sceneA, sceneB, t)` gives the
  frame to draw, timed by the `motion` tokens, so the device can animate the same way.
- **The phone app** (`packages/app`, a PWA the hub serves under `/app/`): round 6's language
  for the owner's phone (pairing, connections and approvals, asks, settings). It draws a
  shrimp's screen with the lab's `SceneView` at thumbnail size and talks to the hub through one
  `HubClient` interface; today a mock stands behind it. The hub's side of the real link is built
  (ADR 0014, #156): the phone is a paired peer of kind `phone`, enrolled by `openshrimp device invite`
  (a QR code, a link and a code that work once), speaking the **owner role** inside the same
  encrypted link (`/device?v=3`; messages in `@openshrimp/protocol`, the client in
  `@openshrimp/owner-client`); the app's real `HubClient` on it comes next
  ([agents/app.md](agents/app.md)).
- **Rust core** (`crates/shrimp-core`, `no_std + alloc`): the _device truth_. Compiled widget
  (`define`) + pane → layout and collapse → **display list** (flat draw commands in 1/16 device
  pixels, each with its bounds) → **rasterizer** (feature `raster`) that draws any rectangle of
  the screen into an RGB565 buffer in wire order, integer only and without heap. A scene becomes
  pane rectangles (`frame_of`) and two scenes a frame in between (`interpolate`), the lab's
  motion line by line. Both boards render in column strips, right to left. Pacing follows
  the scan measured on the C6 (spike #22). The S3 has room for a full frame in PSRAM. Text is
  measured from Space Grotesk's metrics; glyphs are baked at build time as 4-bit bitmaps at every
  size of the type scale, the kind icons and badges at the sizes the layout draws them (about
  2.0 MB of flash), blitted crisp at rest and bilinear from the next larger size in between.
  The byline (kind icon with its badge, name, time) is the OS's: the core draws it from the
  root's `kind`, `mark` and `since` on every pane. A ticking time is measured in its
  widest form (the lab's rule), so it never re-fits. `crates/shrimp-render` (std) plays the shared scenarios on
  the host into PNGs through the same strip path and benchmarks it. Guide:
  [agents/core.md](agents/core.md).
  The same core compiles to WebAssembly and draws into a canvas, so the browser shows the
  device's exact pixels. If our rasterizer is too slow on hardware, LVGL can become the backend
  behind the display list without touching layout or collapse logic.
- **Kept in step by** one shared tokens file (`packages/schema/tokens.json`: colours, surfaces,
  type scale, spacing, pane sizes, drop table, element metrics, motion) and shared **scenario** files
  (`packages/schema/scenarios/*.json`: widgets, a scene hint and a timeline of the same inputs
  the OS reducer takes: widget added, updated, status changed, dismissed, button pressed, touch
  input). Every scenario's scenes, layouts and frames in motion are compared between the lab and
  the core (`crates/shrimp-core/tests/lab.rs`, fixtures written by the lab), and the core's
  renders are put next to the lab's screenshots of the same scenes
  (`crates/shrimp-render/scripts/core-vs-lab.sh`; by eye, not pixel by pixel).

## Apps

[ADR 0007](adr/0007-apps-on-the-hub.md). Three levels: a **one-off** widget the assistant shows
with its own tools; an **app**, something the shrimp keeps doing, written once by the assistant
and run by the hub without a model; a **plugin** for what an app can't do well. An app is a
manifest: widget templates, a small store, sandboxed functions that act only through tools
(`screen`, `store`, `schedule`, `mcp`), actions that agents can call, triggers, loads and device
events. "Keep this" saves it after validation and the user's approval of its grants. One app
holds many items (every reminder is an entry in the Reminders app, the first built-in app). The
app's widgets join the screen under the scene policy; an app's arrangement applies only while it
is opened. The concept comes from [research/generative-apps-design.md](research/generative-apps-design.md).

As built (#39): the manifest format and its static checks live in `packages/schema` (Apache-2.0,
so others can write tools for apps); the runtime in `packages/hub/src/apps/`. Functions are plain
JavaScript function bodies run in QuickJS-NG compiled to WebAssembly (`quickjs-wasi`), a fresh
instance per run, with limits on wall time, CPU, memory, stack, tool calls and sizes; runs take
turns on the hub's event loop one slice at a time, so a busy app cannot stall the hub. A run is
all or nothing: the store is written once and its screen and schedule calls are applied only
when it succeeds. Widgets from a template get the id `<app>.<template>.<key>`; the runtime
remembers which ones an app shows and puts them back after a restart. Saving validates the
templates, the wiring and test-runs every function on a draft. Guide:
[agents/apps.md](agents/apps.md).

Through MCP (#40), for tokens with the compose grant: running apps' actions are tools of their
own (`reminders_add`) up to a small budget, built-in apps first; `app_list` and `app_call` reach
every action; `app_define`, `app_test`, `app_keep`, `app_edit`, `app_pause` and `app_remove`
build and look after apps, with the manifest format taught only in `guide`'s answer (topic `app`)
so it costs nothing until used. The widget catalog works the same way: `show` carries a brief,
`guide` (topic `widget`) the whole catalog (#54). Validation errors come back as data a model can fix.
Grants at keep, wave 1: `screen`, `store` and `schedule` are approved automatically and the
answer says what the app may do; any other grant waits for `openshrimp app approve`. Built-in
apps (Reminders, a manifest in the repo) are installed and upgraded at start, keep the user's
items, and can be paused but not removed or overwritten. The CLI (`openshrimp app list / show /
pause / resume / remove / approve / revoke / answer`) reads the data dir and hands changes to
the running hub through request files, so the hub's memory and its files never disagree.

**Apps reach connections** (#139): `tools.mcp.call("mail", "list_unread", args)` in the
sandbox is bridged out to the hub's MCP client, which adds the credential; nothing secret enters
the sandbox. Each connection and tool the code names (string literals only) is a grant of its
own, `mcp:mail/list_unread`, shown in words and never approved automatically. At run time the
tool's own setting decides: a tool that runs, runs; one that asks shows the app's own orange
card (No / Yes), answered like any outside action (the hub's CLI, a paired shrimp on an
encrypted link), and a press on the app's own widget on such a shrimp is the consent for one
call. Caps (one place, `apps/mcp.ts`): 10 calls a run, 60 an hour per app and connection, 120
an hour per connection for all apps, 30 s a call, 60 s for a run that calls one. Test runs at
save never touch the world (approved read tools only; `mcpSamples` otherwise). A problem a person
fixes (a sign-in, a removed connection, access taken back) turns the app's calm widgets stale
(the warning badge, "mail: fix at the hub" in the Detail line) and is one line in `app_list`; a scheduled
firing it hits is settled, not retried. The example: "Mail count".

## The brain

[ADR 0012](adr/0012-the-brain-over-acp.md); how to configure, run and test it:
[agents/hub.md](agents/hub.md#the-brain-the-assistant-over-acp). The hub's `brain/` module puts
every provider behind one interface (`Brain`: `send(text)` → a stream of events: text, tool
calls, approval requests, the end with its reason; `cancel`, `answerApproval`, `status`, `stop`,
`session`, `rotate`, and `onUnprompted` for turns the brain starts by itself), in two **roles**:
the **assistant** (one persistent session) and the **cheap** model (one-off text jobs:
`compress`, `complete`). Each role is an ACP agent or a model through an OpenAI-compatible API,
configured in `brain.json` in the config dir (no keys in it); no file means no brain.

```
 hub ── stdio, ACP ──▶ claude-agent-acp (pinned) ──▶ Claude Code (bundled, unmodified)
  ▲                                                        │
  └──────────── /mcp over HTTP, the brain's own token ◀────┘   the hub's tools, nothing else
```

- **The ACP assistant (Claude Code first):** a child process the hub starts on first use and
  stops on shutdown (by PID, with its children); one session, its id in the data dir, resumed
  after a restart (a new one when that fails), **rotated daily** with a summary handed over; its
  own working directory under the data dir.
- **The harness's own tools** are the user's choice (`tools`: `default`, the assistant's
  default; `none`; or a list): Claude Code runs in its own permission mode `default`, and what it
  asks for comes to the hub as an approval.
- **Fenced, always:** none of the user's settings, plugins, hooks or MCP servers, none of the
  account's connectors or synced plugins and skills, no automatic approval mode, our instructions
  instead of the harness's. The hub checks exactly that plus the configured tools after every new
  and resumed session and on every turn (Claude Code names its tools only then: the first turn is
  held back until the check passes) and refuses the turn, closes the session and says why
  otherwise.
- **Tools and approvals belong to the hub:** the brain reaches the hub's MCP server with a token
  the hub mints for itself in memory. One table in `brain/policy.ts` says which tools run without
  asking (reading, `reply`, `say`, `send_page`, the screen tools for its own widgets, `app_call` and the
  running apps' own actions; of the harness's: web search, fetching a page, and reading and
  writing files inside its own folder) and which ask (creating, testing, keeping, editing,
  pausing or removing an app, a shell command, reading or writing a file elsewhere, and anything
  unknown); those become the talk flow's approval, Yes / No on the device. A Yes comes from the
  person (a device on the hub's machine, or `openshrimp say` there; LAN and proxied devices only
  with `--remote-talk`), never from a token, and names the question it answers. The tools that
  act through the user's account or outlive the session (`RemoteTrigger`, `PushNotification`,
  the claude.ai projects and pages, the account's other sessions) are denied (`deny`).
- **Turns the brain starts by itself** (its own background tasks and scheduling bring it back
  after `reply(done)`): Claude Code's session state marks them; they reach the talk flow as a
  turn like any other, under the same policy, at most 12 an hour. No turn runs longer than 10
  minutes; a cancel a wedged agent ignores stops its process after 10 s.
- **The cheap role:** Claude Code with `haiku`, no tools and no MCP server at all, a fresh
  session for every job on a warm process, no transcript kept. Its caller: the watched agents'
  headlines (a headline longer than a pane shows whole gets a short one, never a question the
  user answers; never waited for, cached, capped per minute, hour and day; `"agentHeadlines": false` in `brain.json` turns it off; #185), written from the turn's whole prompt (capped at 8,000 characters, used for the job and kept nowhere; `"agentHeadlineSource"` and `"agentHeadlineStyle"` in `brain.json`; #209).
  `openshrimp brain cheap` runs one job.
- **Credentials:** the login belongs to the harness; the hub never reads, copies, stores or asks
  for a login or a key.
- A scripted `FakeBrain` stands in for tests; one opt-in smoke test runs the real one.

### The talk flow

A sentence reaches the hub (`POST /api/say`, `openshrimp say`, a device's `say` event, or a
device's voice, below, as its transcript), goes to the assistant's brain as one turn, and
comes back as the **talk state**, one per hub. The hub sends a device's conversation only
to that device, including approvals and follow-up listening. Other screens keep their
widgets. The phone can still answer approvals. Announcements the brain starts, and turns
from the API or CLI, stay shared until a device takes them.

```
 idle ─listen-start─▶ listening ─listen-end (a sentence)─▶ thinking; (nothing said)─▶ idle
 idle ─say─▶ thinking ─reply(done)──▶ reply ──4 s after the turn (longer text: its time)──▶ idle
               │       ─reply(awaits)▶ reply (awaits) ─a message's time─▶ listening ─30 s─▶ idle
               ├─ approval (No / Yes) ─answer, or 120 s = No─▶ thinking
               └─ error (no brain, resting, failed) ──5 s──▶ idle
 dismiss: cancels the running turn, idle at once (after reply(done): closes the bubble, the turn works on)
 the brain by itself: say ─▶ reply (from idle; else it waits for idle)
```

- **The overlay on the device** (#118): a double press of the middle button opens it listening
  at once (`listen-start`, 30 s at most); one middle press
  sends (`listen-end`, with the typed sentence in the simulator); left dismisses (`talk`
  `dismiss`). **Timers:** the device owns the short ones: the double press's window (250 ms),
  closing a listening overlay after 8 s without speech (only on the device that opened it or
  sent last; it says `dismiss`), closing an error bubble after its time on screen (at least 3 s; it says nothing), the link
  drop's two steps (it waits 10 s for the hub, then asks again or says the link is still down) and turning
  the pages of a long text. The hub owns the exchange: how long a reply stays, when a reply that
  awaits turns to listening, the approval's time-out. A device that may not talk (`mayTalk`:
  a clear-text LAN link, or an unpaired device behind a proxy, without `--remote-talk`;
  docs/agents/hub.md) gets the `error` and, to it alone, a calm error bubble ("I can't talk over this link
  yet."), so its overlay never hangs.
- **Who holds the device's screen** is one order in the core (`shrimp_core::screen`): safe
  mode, an update under way, an overlay approval, the trust question, "Your hub is older" and
  "Downgrade?" (each gives way unanswered to what ranks above it and comes back), the rest of the
  overlay, the widgets. While
  anything covers the overlay (`screen::cover`: those cards, the splash, pairing, the control
  centre and its questions, a dark panel) a listen ends with `dismiss`, none starts, nothing
  streams and no input reaches it; an approval under safe mode or an update says `talk`
  `unshown` (`why`), and the hub points the person to the phone app and the CLI and names the
  reason if the approval times out (the brain itself only hears No: ACP has no reason).
- **One exchange at a time:** a sentence while the user's turn runs is refused ("busy"); no
  queue for sentences. The next sentence continues the session from any other state.
- **The bubble comes from `reply(text, done)`,** a tool the hub's MCP server offers only to its
  own brain: at most 140 characters (the description says so; a longer text is refused with the
  limit, so the model shortens it), and it aims for 80 or fewer (the description and the
  instructions say so: one bubble at the floor size, no paging). A reply that awaits shows for a message's time (4 s + 1.5 s
  per further line of ~17 characters; a reply past four lines for all its pages: the device
  pages four lines at a time, each a message's time, and the hub keeps it up until the last
  page has had its time, `pagesMs`), then the state is `listening` (the exchange stays open
  30 s; the device that sent the sentence opens its microphone for it by itself, see
  [Voice](#voice)). Plain text the model writes without it is a fallback,
  cut at the limit; neither is a short error bubble. A turn that ends at a usage limit shows a
  calm "resting" bubble.
- **`say(text, done)`** lets the brain speak up by itself later (after it said it would report
  back): from idle it opens the overlay; inside the user's turn it is `reply`; while the user is
  in an exchange it waits (up to 3) and shows once the overlay is idle. A turn the brain starts
  by itself opens the overlay only when it speaks or needs an approval; its plain text is not
  shown; the user's next sentence takes over from it.
- **The daily rotation:** the first sentence after the hub's local day changed (never while the
  shrimp waits for an answer) first asks the old session for a short summary, then the session
  rotates and the summary goes to the new one with that sentence.
- **The persona** for the overlay is one small file (`brain/instructions.md`): the shrimp on the
  desk, speech to text, answer through `reply`, short and spoken, never an echo of the request,
  do rather than describe, a widget for what should stay.
- **The line after every sentence** (`contextLine`): spoken or typed, the user's local time
  (weekday, date, time, zone, offset), after a spoken one the apps' names, and "cut off at the
  30 s limit" when the cap cut it, e.g.
  `(spoken; Friday 2026-12-11 20:24, Europe/Berlin, UTC+01:00; apps: Pomodoro, Reminders)`. The
  brain reads the time there (a timer's end, "in 15 minutes" as `+15m` to the reminders) instead
  of asking to run a command.
- **The brain log:** what was sent to the brain and what came back (sentences, tool calls with
  their results, approvals, replies, how each turn ended; no tokens), an append-only file in the
  data dir, read with `openshrimp brain log`.

### Voice

Double press, speak, press: a device streams the person's voice to the hub, which turns it into a
sentence for the talk flow (`packages/hub/src/voice/`, #119; epic #102, spike #88). The hub keeps
microphone audio in memory and sends only the transcript to the brain.

**Spoken replies** (experiment #386) are off by default. A trusted owner can enable them and
pick a German or English voice in Settings. The choice lives in `playback.json` independently
of speech recognition. At listen start, the hub warms a local Piper worker. During a spoken
turn it may synthesize the first clause from streamed text or the reply tool's input. That
audio stays in memory until the same words appear in an accepted bubble. An empty nod, an
approval, a typed request or an unsolicited announcement produces no speech. The hub asks
the brain for the chosen language and sends paced PCM blocks to the originating paired
speaker. Only that encrypted connection can receive them. A new listen, dismissal, settings
change or disconnect cancels playback. The screen still works if speech fails. See the
[frame format](../packages/protocol/README.md#voice) and [setup](agents/hub.md).

```
 device ── listen-start {format} ──▶ intake (in order, gaps counted, ≤ 30 s; `ack` at once)
        ── audio frames ─────────▶      │                              talk: listening
        ── listen-end ───────────▶ voice detector (Silero) ─ no speech ─▶ idle, quietly
                                        │ speech
                                   Parakeet TDT 0.6B v3 ─▶ the sentence (source: voice) ─▶ thinking …
```

- **Speech to text** is Parakeet TDT 0.6B v3 (int8, 25 European languages, English and German
  among them, the language found by itself) through sherpa-onnx's Node addon, in a **worker
  process** of its own: it loads when a device starts listening (so it loads while the person
  speaks, ~2.2 s) and stops after 10 idle minutes (`--voice-idle`); ~1 GB while loaded, nothing
  after. Silero VAD in front: silence and noise send no sentence (the recognizer makes words up
  on noise), and only the span of speech is recognized. ~0.3 s for a 5 s clip on this machine's
  CPU.
- **The model** (~670 MB) is fetched once by `openshrimp voice setup` into the data dir, each
  file checked against its SHA-256; without it the hub says "voice is not set up" and everything
  else works.
- **Listening the hub opens** (after a reply that awaits): the device that sent the sentence the
  reply answers starts capture for it by itself (`listen-start`, as for a double press).
  Other devices stay on their widgets with their microphones shut. **The cap:** at 30 s of audio the
  hub says `stop` (`cap`) and hears what it has at once, without the press; the brain is told the
  sentence was cut, and the device shows the cap coming (a bar fills in its last 5 s). The board keeps the
  first 500 ms of a listen out of the speech check (the codec settling) and sends nothing before
  the hub's `ack` of its `listen-start` ([the protocol README](../packages/protocol/README.md#voice),
  [agents/firmware.md](agents/firmware.md#voice-capture-123)).
- **A sentence is sent only on the person's press** (`listen-end`): no end-of-speech detection
  and no auto-send after a pause; no phrase grammar (everything goes to the brain); no hosted
  speech to text.
- A `FakeSpeech` stands in for tests; `openshrimp voice transcribe` and `voice say` try it with a
  WAV file and no board ([docs/agents/hub.md](agents/hub.md#voice-speech-to-text)).

## Integrations and plugins

[ADR 0008](adr/0008-integrations-plugins-and-secrets.md). The hub is an **MCP client** of the
outside services the owner connects (**connections**, `packages/hub/src/connections/`, #129;
`openshrimp connection …` now, the companion app later): Streamable HTTP or a program over
stdio, through the official SDK's client (the 2026-07-28 revision, falling back to older
servers). The hub's own brain reaches them through **three tools** of the hub's MCP server
(`connection_tools` to find a tool, `connection_call` to call one, `connection_set` to change
whether one asks), not one tool per upstream tool: they cost the same whatever is connected.
Each tool is **read** or **changes things** (the server's `readOnlyHint`; unknown changes
things) and set to **runs** or **asks** (reading runs, changing asks, fixed at first sight);
the hub enforces it, asks on the overlay itself, and writes an audit line per call. A Yes for
an outside action counts only from the hub's CLI key until the device link is encrypted and
paired. A connection may **sign in with OAuth** (#137, `connections/oauth/`): the MCP
authorization spec's discovery, PKCE, a client the owner registered (its id and secret in the
secret store) or the registration the server offers; `openshrimp connection login` opens the
browser, which comes back to the hub's own loopback listener (or, for a hub reached over SSH,
the person pastes the address it ended on); the tokens are one value in the secret store,
renewed before expiry and once on a 401, and a renewal the server refuses shows as "sign in
again", never a retry loop. **A server's own confirmation mid-call** (MCP form elicitation, how
Google's servers confirm sending) becomes an approval on the overlay by the same rule, in the
hub's frame, and is answered by the person's Yes to the hub's own question when it comes in that
same call's own reply in the one known shape (one Yes, not two; an allow-list); anything richer than a yes or no is declined. Apps reach the same connections
through `tools.mcp` (#139, [Apps](#apps)), with a grant per tool and the same per-tool setting;
other clients (the gateway, per-token grants) come next.
Credentials live in the hub's secret store: one interface, the strongest backend the platform
offers ([ADR 0013](adr/0013-the-secret-store.md)); a connection names its secrets, never holds
them. **Plugins** are hub
modules behind one interface (intake APIs, entity kinds, widget templates, MCP tools, OS behaviour), in three trust
tiers: built-in, official from a curated marketplace, anything a technical user installs. The
agents domain is the first built-in one.

## Security model

- The device draws validated data only; the hub validates every widget against the catalog
  and rules before compiling it.
- The hub listens on 127.0.0.1 only. Every request must name a loopback host (no DNS rebinding)
  and, if a browser sent it, come from a loopback origin (no drive-by pages). MCP and the
  integration API need a bearer token per client; tokens are stored hashed outside the repo
  (`~/.config/openshrimp/`) and revoked with `openshrimp token revoke`. Refusals are logged.
- **Secrets the hub must use** (an MCP server's key, a provider key) go through one secret
  store ([ADR 0013](adr/0013-the-secret-store.md), `packages/hub/src/secrets/`), never
  anywhere else on disk. The hub picks the backend and says which at start, in `/health` and in
  `openshrimp secret status`: **`systemd-creds`** in user scope with the host key (systemd 256
  or newer; the key is root's, the hub never sees it; a copy of the config dir is useless
  elsewhere, root on the machine can still read them), else **the encrypted file**
  (AES-256-GCM, the name bound to each value, its key outside the config dir: an env var, a
  mounted file, a systemd credential, or by default `~/.local/state/openshrimp/secrets.key`,
  which protects a copy of the config dir but not someone who can read the whole home). Values
  arrive on stdin or a prompt without echo (never an argument), and the hub log, the brain log
  and an agent's stderr redact every value the process has read or written.
- **Connections** (outside services, #129): only the hub's own brain reaches them so far, through
  the hub's MCP server. A tool that changes things asks by default; the setting is enforced at
  the hub, not by the harness. **A Yes for an outside action** (a connection's tool, loosening a
  setting) **counts only from `openshrimp say --yes` on the hub's machine and from a device on
  an encrypted (version 3), paired link** (one predicate, `mayApproveOutside`): never from a
  token, an unencrypted (version 2) device, an unpaired or `--dev` simulator, or because of
  `--remote-talk`; such a device gets a calm "I can't take a Yes over this link." and the
  question stays open. Tightening applies at once; loosening needs **a Yes on a shrimp** (from
  the brain's request: the CLI key or any paired device its record trusts, every paired device
  by default since 2026-12-10, the phone included; one the owner set to `device trust <name> off`
  gets "Say Yes on your shrimp.") or the owner at the hub's shell (`connection allow`) or on the
  phone (at once, with an undo; ADR 0014). An audit line
  per call. A stdio server runs without a shell, with `PATH` and its declared environment only
  (secrets from the store), in its own process group. Content from a connection is data: once a
  session has read some, the brain's web fetch asks for the rest of it.
- **Signing in to a connection** (OAuth, #137): the redirect lands on the hub's loopback listener
  and is accepted from this machine only (no proxy's headers), bound by an unguessable state to
  one waiting sign-in, once, for 10 minutes; the authorization server's `iss` is checked before
  the code is used; PKCE `S256` is required. Tokens live only in the secret store (one value per
  connection) and are redacted from every log; a pasted address is read without echo and sent
  in a request body. A server's own confirmation is shown as its words inside the hub's frame
  ("mail asks: …") and accepted only by a Yes that may approve an outside action; a Yes picks
  the server's "once" choice, never a standing permission there.
- Composing the screen is a grant on the token (`compose`: the assistant role,
  [ADR 0006](adr/0006-assistant-and-agent-roles.md)). A token without it (a watched agent; also
  every token from before grants) sees no MCP tools and reports through the agents API only.
- **Devices sign in** ([ADR 0009](adr/0009-device-identity-and-pairing.md)): each has its own
  Ed25519 key pair and signs a fresh per-connection challenge bound to this hub's id, the protocol
  version and its own key, under a fixed domain separator (byte-exact in
  [the protocol README](../packages/protocol/README.md#sign-in)); the hub keeps only public keys,
  in `devices.json` next to the tokens (the CLI and, for shrimps paired from the phone, the hub
  write it under its lock; the hub's last-seen times are in `devices-seen.json`). A phone is a
  record of kind `phone` ([ADR 0014](adr/0014-the-phone-app-and-the-hub.md)): it signs in with
  the owner role only, and only from the hub's shell is one enrolled (`openshrimp device invite`: a
  128-bit secret, one use, ten minutes, the same SPAKE2 as a shrimp's QR path). The hub serves
  the phone app over HTTPS (a proxy's `X-Forwarded-Proto`) or loopback only. Paired by the six digits the device shows (`openshrimp device pair`, the
  pairing core, #125) or by hand (`device add`); `list` and `remove` cover both (removal closes
  the live connection). The
  hub knows which device sent each event (who answered an ask). Failed sign-ins are answered
  after a delay and closed; logs show key fingerprints, never keys, and a flood of refusals is
  summarised once a minute instead of one line each.
- **Audio follows the talk rule:** devices on the hub's machine, paired devices on the encrypted
  link (its binary kind `0x02`), anyone else only with `--remote-talk` (the same switch as
  talking; no second one); the board's audio reaches the user's hub once its firmware speaks
  version 3.
- **LAN opt-in:** `--lan <address>[:port]` (env `OPENSHRIMP_LAN`) adds a second listener that
  serves `/device` alone, to paired devices with a valid signature; everything else there,
  browsers included, gets an empty 404. Off by default and logged at start.
- **The encrypted link** (protocol version 3, #121): Noise `NK` to the hub's link key (an
  X25519 key in `hub-link.key`, 0600, created at the first start, never logged; its fingerprint
  is printed), the device's signature over the handshake hash, every message sealed. A replayed,
  reordered, changed or truncated frame closes the link. A device that knows another key, or
  asks to pair while no window is open, gets no answer at all. **Who may talk to the brain** (a
  Yes can run a command): devices on this machine, and **paired devices on an encrypted link**
  wherever they are; a clear-text (version 2) LAN device or an unpaired one behind a proxy only
  with `--remote-talk`.
- **Pairing** (#125): every device pairs, the simulator too: a window opened on the hub
  (`openshrimp device pair`, over loopback with the hub's local key; 5 minutes, one shrimp at a
  time, three wrong codes close it), the six digits the device shows typed on the hub's machine,
  SPAKE2 bound to the handshake hash (measured on the board, #110), the device's identity only
  after the hub's confirmation, the hub's key pinned by the device. Watching needs pairing too.
- **Known limits:** a board flashed before #132 still speaks version 2, a clear-text LAN link that
  cannot authenticate the hub, until it is paired again by code (a key paired by code signs in
  encrypted only, ADR 0010 amendment 33); the hub serves both. A key read out of a board (no flash
  encryption) lets someone pose as it until `device remove`. `serve --dev` (development only) lets
  an unsigned or unpaired simulator in on loopback and gives it the hub's key (`GET /link-key`).
  `--lan-allow-unsigned` is a temporary, loudly logged development switch for version 2's first
  link check. No mDNS yet: the board uses the configured address.
- **Reverse-proxy opt-in (playtest / expert escape hatch):** `--allow-host <name>` (repeatable,
  env `OPENSHRIMP_ALLOW_HOSTS`) adds an exact host name to the Host and Origin checks, for a
  proxy on the same machine such as `tailscale serve`. Off by default, the hub still binds
  127.0.0.1, and it logs a warning at start: anyone who can reach that name can ask to pair
  while a window is open (they still need the six digits), and under `--dev` can see the screen
  and answer asks. Safe by default, open on purpose (principles 5 and 8).
- Generated code (app functions) runs only on the hub, sandboxed (QuickJS-NG in WebAssembly, a
  fresh instance per run: no network, file system or host globals, limits per run), limited to
  the tools it uses (its grants, derived from the code), after the user approved those grants
  (wave 1: `screen`, `store` and `schedule` are approved automatically, and the assistant tells
  the user what a kept app may do; a connection's tool, `mcp:<connection>/<tool>`, only after
  `openshrimp app approve`, and each call again by the tool's own setting). Integration
  credentials are encrypted at rest and never enter the sandbox; grants per client and per app
  are the real fence.
- Widgets have owners (`token:<name>`, `agents`, `app:<id>`; hub state, never sent to a
  device): `update`, `put_away` and `bring_back` work for the owner and for the compose grant. The
  assistant reads the screen with the `list` tool; a watched agent cannot.
- Agent approvals surface as orange "asks" on the device; the harness keeps its own permissions.
- The brain (when configured) is fenced and checked on every session and turn (see
  [The brain](#the-brain)); its MCP token lives in the hub's memory only, never in `tokens.json`.
- **Pairing and link encryption** ([ADR 0010](adr/0010-device-pairing-flow-and-link-encryption.md),
  accepted, epic #103; the link (#121), the pairing core with the CLI flow (#125) and the board's
  side (#132) are built): the device link runs inside Noise
  (`NK` to connect, with the hub's link key pinned at pairing; `NX` to pair), and the device
  signs in over the handshake hash. A new shrimp pairs only during a window opened on the hub (5 minutes, one at a time;
  unknown devices are refused silently otherwise): it shows a six-digit code that the user types
  on the hub's machine (`openshrimp device pair`) and a QR code for the phone (the scan comes with
  the phone app's link, ADR 0014). The code authenticates the
  handshake through a PAKE bound to the handshake hash (SPAKE2, measured on the board in #110:
  87 ms): one guess per attempt for an active attacker, a fresh code per attempt,
  nothing to test offline for a passive one. The QR path carries the device's key and a 128-bit
  secret and ends in the same stored keys. One pairing core with pluggable flows (CLI code, PWA
  QR) and transports (WebSocket now, Bluetooth later). Use USB to join the first Wi-Fi network.
- **Networks** ([ADR 0019](adr/0019-networks.md)). Once the shrimp is online, a paired phone
  can list its networks, prepare a second one or forget one it isn't using. Both encrypted
  links end at the hub. It forwards each edit once to that shrimp and never stores the
  password. Only a trusted phone can add a network or turn on remote access.
  On an S3 the owner can also sign the board into Tailscale by scanning a code on its screen.
  The hub supplies its own tailnet address and checks the peer's tag. Its optional
  `--tailnet` listener accepts only the encrypted device protocol from paired shrimps.
  The phone still reaches the hub through the owner's usual HTTPS address.
- **Firmware updates** ([ADR 0015](adr/0015-firmware-updates-over-the-air.md), accepted, not yet
  built): two 7 MB app slots, a signed manifest checked before a byte is written, and a new image
  that proves itself within 2 minutes or rolls back. A shrimp trusts the project's release keys
  and its own hub's firmware key (trusted at pairing with a Yes on the panel), nothing else, and
  never an unsigned image. Hub, firmware and phone app share one version number; one approval
  updates the hub first, then the shrimps.
- Firmware: never burn eFuses during development. Secure Boot and flash encryption are a later,
  deliberate release decision.

## Hardware

|                                    | ESP32-C6 board (first desk device) | ESP32-S3 board (main target)                      |
| ---------------------------------- | ---------------------------------- | ------------------------------------------------- |
| CPU                                | 1 × RISC-V 160 MHz                 | 2 × Xtensa 240 MHz, vector instructions           |
| RAM                                | 512 KB SRAM, no PSRAM possible     | 512 KB SRAM + 8 MB PSRAM                          |
| Full 480×480 RGB565 frame (450 KB) | doesn't fit: band rendering        | fits in PSRAM                                     |
| Wake word                          | unverified                         | ESP-SR WakeNet supported                          |
| Radios                             | Wi-Fi 6, BLE 5, 802.15.4           | Wi-Fi 4, BLE 5                                    |
| Rust toolchain                     | stock (`riscv32imac-esp-espidf`)   | Espressif's Xtensa fork (`xtensa-esp32s3-espidf`) |

Both: Waveshare 2.16" AMOLED, 480×480, CO5300 driver over QSPI, Hynitron CST92xx touch (both boards
report **CST9220**; Waveshare's board code names it CST9217; the family's
protocol is one) on I2C 0x5A, ES8311 codec +
ES7210 ADC with two mics and a speaker, QMI8658 IMU, PCF85063 RTC, AXP2101 PMIC, microSD, three
buttons, USB-C, 1000 mAh battery, 46 × 46 × 22.5 mm case. Docs:
[C6](https://docs.waveshare.com/ESP32-C6-Touch-AMOLED-2.16),
[S3](https://docs.waveshare.com/ESP32-S3-Touch-AMOLED-2.16).

The C6 is the first desk device: native rendering starts there, and the S3 is a port with more
headroom ([ADR 0005, amendment 1](adr/0005-hardware-and-firmware-base.md)).

**Firmware** (`crates/shrimp-firmware`, Rust std on ESP-IDF via `esp-idf-svc`, its own flake and
pinned compilers, outside the root workspace): joins Wi-Fi, connects to the hub as a device
(LAN first, with optional tailnet fallback on the S3), and draws the hub's scenes with the core in 48-column strips, right to
left, skipping strips whose commands did not change. One loop on the main task takes the
network's, the buttons' and the serial port's events from a channel; at rest it redraws at most
once per batch and when a time value ticks, and between two scenes it draws the core's
`interpolate` on an absolute frame schedule (30 fps, 20 once frames stop fitting). Time values
count on the device clock (SNTP, the hub's clock until SNTP answers) and keep ticking while the
link is down; the last scene then stays, with a "No hub" strip. The three buttons go to the hub
as numbered `button` events (re-sent after a reconnect until `ack`ed); one clock runs every
press (`shrimp_core::press`): left or right held 0.8 s on the ask you look at answers it on the
device, the middle hold opens the device's own control centre (tiles for sleep, battery,
brightness, speed, the hub link and power off: `shrimp_core::control`, no hub needed) and,
held on, powers the board off through its power chip (#69). Moves run
at a device speed factor (2× the tokens by default); after a while without a press or news the
screen dims, then turns off, and a press or a widget that wants attention wakes it (settings
kept in NVS). It signs in with its own Ed25519 key (drawn at first boot, kept in NVS) and pairs by the code it
shows (or by hand): the hub's key is then pinned and the link is Noise (version 3, #132); a board
not yet paired that way keeps to version 2 and signs only for the first hub that let it in. Its
own screens (the splash and the pairing moment of round 7 with the QR code and the empty state,
"no hub", "not paired" with the key's fingerprint) are drawn by the same core (#147). A double press of the
middle button opens the shrimp overlay over the dimmed scene (#118); touch (#145) is read on
the panel's interrupt by a task of its own, recognised by the core (`shrimp_core::touch`: a tap,
a flick in four directions, the top edge; no hold, no tracking) and applied with the core's rule
set as the presses it equals (a `tap` event for a pane, `choose` for an option, the buttons for
flicks, `dismiss` for a notice flicked away); while it listens, an audio
task reads the ES7210's MIC1 over I2S (16 kHz, gain 37.5 dB) and streams 20 ms frames to the hub,
and the overlay's level follows the microphone (#123). The Wi-Fi network, its password and the
hub's URL live in NVS (setup over USB, ADR 0010 amendment 34, #168): the default build carries
none, and `openshrimp device setup` writes them over the cable; a build with them (from `.local/`)
writes them there once, the migration. It keeps up to 8 networks and moves to the next when one is
gone (amendment 35), with one hub address for all of them; `openshrimp device wifi` lists and
forgets them. A separate setting on the S3 remembers the hub's tailnet address. CI builds
the secret-free image. It comes up in
stages (power, panel, the splash, storage, the network, touch, audio) and keeps the stage in
progress in RTC memory: three boots in a row that die before they are healthy (a frame drawn and
a minute up, the hub not needed) bring up **safe mode** (the panel, a calm card, the console and,
unless they are the suspect, Wi-Fi and the link; the suspect and what follows stay off), a power
or panel failure a halt with a slow retry (#105). No setup record, or a password that does not
join, is never a failure: "Set me up over USB" or "Joining Wi-Fi". Guide:
[agents/firmware.md](agents/firmware.md).

Input: a double press to talk, a press to send (no always-on wake word: battery, privacy, and
the C6 can't do it reliably). Speech-to-text runs on the hub (above, [Voice](#voice)).

## Releases and updates

One version for the hub, its firmware and the phone app; the hub leads and carries the firmware
for each board ([ADR 0015](adr/0015-firmware-updates-over-the-air.md), amended 2026-12-14). Guide:
[agents/releases.md](agents/releases.md).

- **A release** is made by GitHub's CI on a merge to `main` that changes what ships (a
  pre-release, `X.Y.Z-pre.N`, from the project's own version script), signed in CI: a signed
  index (`release.json`, `openshrimp/hub-v1`) naming the hub's tarball, Bun per target and the
  firmware per board. Publishing, the keys and stable releases are still to be built (#238,
  #277); today the workflow is a dry run.
- **The hub finds and checks releases** once a day (`packages/hub/src/update/`), on its channel
  (stable, or pre-releases opted in), with the keys compiled into it, and verifies before it
  downloads anything.
- **A release install** ([ADR 0016](adr/0016-hub-releases-and-self-update.md)) runs side by
  side in an install root under a POSIX-sh launcher that puts each new release on trial and
  goes back when it is not healthy. A checkout, a Nix build or another install is updated the
  owner's way.
- **The system update** (#237, `update/system.ts`): one approval, the hub first (it restarts into
  the new release and must prove itself), then each shrimp, one after another, as the owner's
  update command; automatic updates are an opt-in, and only a release install runs it. A shrimp
  trusts only the stable release keys and its own hub's key: a pre-release's firmware reaches
  it signed again by the hub (`update/stage.ts`).

## Not decided yet

- The rest of the phone's design: [ADR 0014](adr/0014-the-phone-app-and-the-hub.md) is
  proposed, partly decided and built (its open questions are listed there).
- How third-party plugins are isolated.
- How a watched agent's MCP call names its session (for a note on its own widget).
- Reef connectivity across the internet (relay, tailnet, …).
- A GitHub identity for agents apart from the owner's, and approving third-party firmware per
  source or per image (ADR 0015, open points 6 and 10, deferred).
- The brain over a direct API (the `api` provider and the cheap role through it are configured
  but not built).
