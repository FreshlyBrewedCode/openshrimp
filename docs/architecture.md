# Architecture

> Status: agreed at the kickoff brainstorm (2026-12-04); the schema, the OS, the protocol and the
> hub are built. Decisions are in [docs/adr/](adr/); this document is the map. Update it when the
> shape changes.

## The parts

```
 harness (Claude Code, Codex, …)            phone (PWA now, Expo app later)
     ▲ ACP (voice → agent)  │ MCP (agent → screen)      ▲ handoff links, later Bluetooth
     │                      ▼                           │
 ┌──────────────────── controller ("hub") ─────────────────────┐
 │ device link · scene policy · widget validation · data        │
 │ bindings · widget library · speech-to-text · pairing, keys   │
 └──────────────────────────▲──────────────────────────────────┘
                            │ device protocol (WebSocket over Wi-Fi, later BLE GATT)
                    ShrimpOS on the device
       draws scenes · animates · buttons, touch · mic, speaker · clock
```

- **Device (ShrimpOS):** draws what the controller sends, animates between scenes, handles
  input locally so it feels instant, and reports events. It holds no secrets beyond its pairing
  key and never runs generated code.
- **Controller:** a _role_, not a server. First a local Bun process (`openshrimp serve`) next
  to your harness; the same code on a home server; later the phone app ("pocket mode"). A
  friend's shrimp may use your controller ("the reef"). See [ADR 0003](adr/0003-device-protocol-and-controller.md).
- **Harness:** whatever agent the user already runs. It reaches the screen through the hub's
  MCP tools; the hub reaches it through ACP for voice. A small built-in agent is the default for
  people without one (later). Its **status** (working, needs you, done) reaches the screen
  through a thin integration per harness that only reports to the hub's agents API
  (`PUT /api/agents/:id`); the hub builds the agent widget, so every harness looks the same.
  The first is the Claude Code plugin (`integrations/claude-code/`: hooks, one POSIX shell
  script, no runtime to install; `openshrimp connect claude-code` sets it up). See
  [agents/claude-code.md](agents/claude-code.md).
- **Phone:** handoff for anything too fiddly for the device. A PWA served by the hub first; an
  Expo app later for Bluetooth setup, pocket mode and iOS data (calendar, reminders).

## Widgets

A widget is **content**, not layout ([ADR 0002](adr/0002-widget-format.md)):

- **Envelope:** a json-render spec using our **device catalog**: a `Widget` root with a
  **flat, ordered** list of elements from the 18-element catalog
  ([design/README.md](design/README.md#element-catalog)), plus `schemaVersion`. Root props:
  `status` (`calm | working | notice | needs-you`) and an optional `surface`.
- **Keep-order is the order of the root's children**, most important first: as the pane shrinks,
  the OS fills the space it has from the front of that list and drops the rest. It is not a
  visual order: the OS places elements by type (label above or left of the value, detail below,
  …). One list means the two can't drift apart, and the widget can't smuggle layout in
  (principle 2). Where each element drops out is the profile's **drop table** in
  `packages/schema/tokens.json`.
- **Strict rules on top of json-render:** no nesting beyond the root, only device-catalog
  elements, size limits per element (e.g. up to 7 steps, 12 trend bars). Loosening a rule later
  is a schema change, not a format migration.
- **The OS owns layout.** The widget never says where things go. A **form-factor profile**
  (first: `square-240`, 240×240 design units, 46-unit corner radius, rendered at 2× on the
  480×480 panel) defines pane sizes, stacking rules and drop thresholds. A new screen shape is a
  new profile, and existing widgets keep working.
- **Fallbacks:** each element declares a simpler fallback (e.g. steps → bar) for profiles or
  devices that lack it. The device announces its profile and catalog version in `hello`.
- **Source of truth:** `packages/schema` (Apache-2.0) holds the catalog, `validateWidget()`
  (errors written for the model to fix), the time-value evaluator, `tokens.json`, the scenario
  files and JSON Schemas generated from the Zod schemas.
- Phone screens use a richer, nested phone catalog in the same json-render envelope.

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

- `hello` (device → hub): protocol version, device id, form-factor profile, catalog version, the
  elements it draws (if not all), capabilities (touch, audio, buttons), firmware version.
- `welcome` (hub → device): the hub's version and clock. The device drops what it held; the full
  state follows (every `define`, then the `scene`), so a reconnect needs no resume logic.
- `define` (hub → device): a compiled widget: elements in keep-order, `$state` resolved,
  fallbacks applied for this device, only time bindings left. `id` + `rev`; idempotent.
- `patch` (hub → device): changed prop values for a defined widget (≤ 2/s per widget, last value
  wins). A change of status, surface or structure is a new `rev` and a `define` instead.
- `scene` (hub → device): which widgets are shown and how (the `Scene` below).
- `forget` (hub → device): a widget is gone for good.
- `event` (device → hub): `button`, `choose`, `toggle`, `dismiss`; optionally numbered, so a
  device can re-send unacknowledged events (`ack`) after a reconnect.
- `error` (hub → device): with `fatal`, the hub closes the connection (wrong version, unknown
  profile, no `hello` first).
- Later: audio frames for push-to-talk, pairing messages.

JSON on the wire for now; a compact binary encoding (e.g. CBOR) is a later optimisation behind
the same schema. In the hub, devices connect at `ws://127.0.0.1:7970/device`
([docs/agents/hub.md](agents/hub.md)).

## Scene policy (the "OS")

Decides what is on screen. Built as `packages/os`: a pure reducer, `reduce(state, input, now)`,
plus `sceneOf(state)`. It runs in the hub per device and in the lab's simulator, so both behave
the same; the device animates between the scenes it is sent.

**Inputs** are the scenario step kinds: widget added, updated, status changed, dismissed; button
pressed (short or long); touch input on a widget; plus `tick` for time rules. The OS keeps only
what the policy needs per widget: its status, its own surface override (white behind a code to
scan), its insertion order and when its status last changed. Never the content: collapse is the
renderer's job, driven by the pane's size class.

**The scene** (`Scene`, defined in `packages/protocol` so the wire format stays Apache-2.0, and
re-exported by `packages/os`) is plain JSON:
the profile; the layout (`focus`, `stack`, `accordion`) and, for stacks, the direction; the panes
in stack order, each with widget id, size class (`full`, `half`, `third`, `quarter`, `strip`),
exact length in design units and surface, one of them `open` in an accordion; an optional `peek`
(widget, edge, size, surface); and `overflow`, the count of live widgets with no room. A renderer
animates by matching panes by widget id. No panes is the empty screen.

**Rules** (each has a test in `packages/os`):

- **Focus:** a lone widget is full screen. The user (middle button) or a hint can focus one of
  several; widgets that arrive calm or working then wait behind it without a peek.
- **Peek:** a widget that newly wants attention (notice or needs-you) while another is focused
  rises as a strip (34) from the bottom edge, over the focused pane. After 2 s it settles into a
  split (R2Motion: full → peek → half); a more urgent newcomer takes over a peek.
- **Stack:** up to four equal panes (half, third, quarter) in one direction, new widgets at the
  end. **Accordion:** one open pane plus strips, always vertical; more than four widgets always
  form one (six at most: one open plus five strips). Its open pane gets what the strips leave.
- **Seventh widget** (and beyond): it waits off screen and the scene counts it in `overflow`. A
  newcomer that needs attention takes the place of the lowest-ranked widget on screen (the oldest
  among equals; never the focused or open one). A freed place goes to the waiting widget with the
  highest rank, back in its old position. Six panes is already the limit of glanceable.
- **Priority** needs-you > notice > working > calm decides who peeks and who takes the open pane
  when a status changes. An ask (needs-you) opens when the stack has more than two panes (equal
  panes are then too small for its choice); a notice only opens in an accordion. An equal or
  lower newcomer never takes the open pane. When the ask is answered or dismissed, the pane the OS
  opened folds back (an ask still on screen opens instead).
- **Stability:** widgets keep their position; nothing reorders on a status change; an `update`
  without a status (or surface) change returns the same state.
- **Surfaces:** by status (calm black, working grey, notice white, needs-you orange) unless the
  widget sets its own. A calm pane is black unless the pane before it is black, then calm 2;
  computed over the stack order in every layout, so a pane keeps its surface when it opens or
  grows. A notice goes quiet (calm) after five minutes on screen.
- **Dismissing gives the screen back:** the focus a peek interrupted returns once nothing on
  screen wants attention; the last widget left is full screen.
- **Buttons:** see the proposed mapping in [design/README.md](design/README.md#buttons).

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
- **Rust core** (`crates/`): the _device truth_. Widget + pane size → layout → **display list**
  (flat draw commands) → rasterizer that draws any rectangle of the screen into a buffer. On the
  C6 it renders in horizontal bands (no PSRAM); on the S3 it can render full frames from PSRAM.
  The same core compiles to WebAssembly and draws into a canvas, so the browser shows the
  device's exact pixels. If our rasterizer is too slow on hardware, LVGL can become the backend
  behind the display list without touching layout or collapse logic.
- **Kept in step by** one shared tokens file (`packages/schema/tokens.json`: colours, surfaces,
  type scale, spacing, pane sizes, drop table, element metrics, motion) and shared **scenario** files
  (`packages/schema/scenarios/*.json`: widgets, a scene hint and a timeline of the same inputs
  the OS reducer takes: widget added, updated, status changed, dismissed, button pressed, touch
  input). Later: a check that
  renders each scenario in both and compares screenshots.

## Saved widgets (later)

"Keep this" turns a one-off widget into a reusable one: the stored definition plus small
sandboxed queries that fetch its data (run on the hub, with declared capabilities) plus data
loads. It then works without model calls. The concept is explored in
[research/generative-apps-design.md](research/generative-apps-design.md) (written for
json-render + AI SDK code mode; the definition there is now our device catalog).

## Security model

- The device draws validated data only; the hub validates every widget against the catalog
  and rules before compiling it.
- The hub listens on 127.0.0.1 only. Every request must name a loopback host (no DNS rebinding)
  and, if a browser sent it, come from a loopback origin (no drive-by pages). MCP and the
  integration API need a bearer token per client; tokens are stored hashed outside the repo
  (`~/.config/openshrimp/`) and revoked with `openshrimp token revoke`. Refusals are logged.
- **Wave 1 limitation:** the device WebSocket is unauthenticated (any local process can connect
  as a device). Pairing comes before the hub listens beyond loopback.
- **Reverse-proxy opt-in (playtest / expert escape hatch):** `--allow-host <name>` (repeatable,
  env `OPENSHRIMP_ALLOW_HOSTS`) adds an exact host name to the Host and Origin checks, for a
  proxy on the same machine such as `tailscale serve`. Off by default, the hub still binds
  127.0.0.1, and it logs a warning at start: until pairing exists, anyone who can reach that name
  can see the screen and answer asks. Safe by default, open on purpose (principles 5 and 8).
- Generated code (saved-widget queries, later) runs only on the hub, sandboxed, limited to the
  tools it declared, after the user approved those capabilities.
- Agent approvals surface as orange "asks" on the device; the harness keeps its own permissions.
- Pairing: QR code plus short code compare (design round 4); each device has its own key.
- Firmware: never burn eFuses during development. Secure Boot and flash encryption are a later,
  deliberate release decision.

## Hardware

|                                    | ESP32-C6 board (now, bring-up)   | ESP32-S3 board (main target, arrives mid-December) |
| ---------------------------------- | -------------------------------- | -------------------------------------------------- |
| CPU                                | 1 × RISC-V 160 MHz               | 2 × Xtensa 240 MHz, vector instructions            |
| RAM                                | 512 KB SRAM, no PSRAM possible   | 512 KB SRAM + 8 MB PSRAM                           |
| Full 480×480 RGB565 frame (450 KB) | doesn't fit: band rendering      | fits in PSRAM                                      |
| Wake word                          | unverified                       | ESP-SR WakeNet supported                           |
| Radios                             | Wi-Fi 6, BLE 5, 802.15.4         | Wi-Fi 4, BLE 5                                     |
| Rust toolchain                     | stock (`riscv32imac-esp-espidf`) | Espressif's Xtensa fork (`espup`)                  |

Both: Waveshare 2.16" AMOLED, 480×480, CO5300 driver over QSPI, CST9220 touch, ES8311 codec +
ES7210 ADC with two mics and a speaker, QMI8658 IMU, PCF85063 RTC, AXP2101 PMIC, microSD, three
buttons, USB-C, 1000 mAh battery, 46 × 46 × 22.5 mm case. Docs:
[C6](https://docs.waveshare.com/ESP32-C6-Touch-AMOLED-2.16),
[S3](https://docs.waveshare.com/ESP32-S3-Touch-AMOLED-2.16).

Input: push-to-talk on a button first (no always-on wake word: battery, privacy, and the C6
can't do it reliably). Speech-to-text runs on the hub.

## Not decided yet

- Push-to-talk audio format and speech-to-text engine.
- The built-in agent for people without a harness.
- Reef connectivity across the internet (relay, tailnet, …).
