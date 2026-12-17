# 0003: A transport-independent device protocol; the controller is a role

- Status: accepted (2026-12-04)

## Context

The device needs something that decides what it shows, talks to the user's harness and does
speech-to-text. A self-hosted server works for developers but not for people who have never
self-hosted; the device is also pocketable and may be away from home Wi-Fi; and friends or
family might join someone else's setup ("the reef"). A Bluetooth companion app could act as the
hub, but iOS limits background work and a laptop harness can't reach a phone, so it can't
replace the hub for harness integration.

## Decision

- The device talks to exactly **one controller** through **one protocol** (`hello`, `define`,
  `patch`, `scene`, `event`; later audio and pairing), defined once in `packages/protocol` and
  independent of the transport: WebSocket over Wi-Fi now, Bluetooth GATT later.
- "Hub" is a role. The first controller is a **local Bun process** (`openshrimp serve`) next
  to the user's harness; the same code runs on a home server. A phone app can become a
  controller later ("pocket mode"), and a friend's shrimp can use someone else's controller.
- The scene policy (what is on screen) lives in the controller as pure TypeScript; the device
  animates between scenes and handles input locally.
- The hub exposes **MCP tools** to harnesses (`show`, `update`, `ask`, `dismiss`), and later
  drives harnesses through **ACP** for voice.
- Companion app: a **PWA** served by the hub for handoff first; an **Expo app** later for
  Bluetooth setup, pocket mode and iOS data. iOS Safari has no Web Bluetooth, so setup over
  Bluetooth needs the native app.

## Consequences

- No cloud is ever required; the simplest setup is a process on the user's own machine.
- Every message must make sense over a slow, lossy link (Bluetooth): small messages, idempotent
  `define`, resumable state after reconnect.
- The simulator in the design lab connects to the hub exactly as a device would.

## Amendment 1 (2026-12-04): what building `packages/protocol` and `packages/hub` settled

- **The `Scene` schema lives in `packages/protocol`** (Apache-2.0); `packages/os` (FSL) imports
  and re-exports it. An Apache-2.0 package can't depend on an FSL one without making the wire
  format FSL in practice, and other firmware must be free to implement it.
- **Full state on every `hello`, no resume.** The hub answers `welcome` (the device drops what it
  holds), every `define`, then the `scene`. Simpler than tracking what a device still has, and
  correct after any loss; a define is a few hundred bytes. A "you still have rev N" shortcut can
  come with BLE if it proves necessary.
- **`define` carries a compiled widget, not the spec:** elements in keep-order as
  `{key, type, props}`, `$state` resolved, fallbacks applied per device (the device lists the
  elements it draws in `hello`), only time bindings left. Flat and tagged, for a Rust parser with
  little RAM.
- **Patch or define is decided by the widget's shape** (status, surface, element keys, types
  and which props are set). Same shape: a `patch` under the same `rev`, rate-limited to two per
  second per widget, last value wins. Other shape: a new `rev` and a `define`, sent at once.
- **Events may be numbered and are acknowledged** (`n` / `ack`), so a device can re-send
  unacknowledged events after a reconnect; the hub drops numbers it has seen.
- **The hub owns the reducer and drives its time** (`nextDeadline` → `tick`). Wave 1 has one
  scene for all connected devices and the `square-240` profile; per-device scenes come with
  more profiles.
- **Integrations get a small HTTP API, not just MCP:** `PUT/DELETE /api/agents/:id` with
  `{label, state, detail?, startedAt?}`; the hub builds the agent widget, so every harness
  integration looks the same and its hooks stay dumb. Same bearer tokens as MCP.
- **MCP is stateless streamable HTTP** (one JSON answer per POST). `ask` holds its request open
  until the answer (default 120 s, then the question is removed).
- **Wave-1 security:** loopback only, host and origin checked on every request, bearer tokens
  (hashed, in the user's config dir) for MCP and the API, an unauthenticated device socket until
  pairing exists.

## Amendment 2 (2026-12-08): the position dots are part of the scene

The position dots (#81, chosen on #69: in full screen, where you are and which other widgets ask)
need to know what focus hides. Two ways were possible:

- **Derived on the device** from what it already holds: it has every widget's `define` (with its
  status), but not the order left and right page through (the OS's stack order, without parked
  widgets), nor which widgets the OS counts as on screen. The device would have to re-implement
  part of the reducer, and the lab's simulator the same part again.
- **A field of the scene** the OS fills (`dots: {at, statuses}`): the paging order by status
  (a quiet notice is calm) and the index of the widget in view, only in focus with two or more
  widgets; at most six entries (the OS never pages through more).

**Decision: the scene carries it.** One optional field, filled by `sceneOf` from what the
reducer already pages through, so the hub's simulator, the lab and the device draw the same dots
from the same data with no policy on the device (principles 2 and 3). It is additive: an older
device ignores the unknown field, and the core reads it leniently (a field that does not parse
leaves the scene as it was). **Timing stays on the device:** all the dots for 2 s after a move
(another widget in view), on arriving in focus and after a wake, then only the asks; the 2 s,
the shrink and the setting (`tune dots=brief|always|off`) live in `shrimp_core::dots` and the
lab's `sim/dots.ts`, so no timer crosses the wire and a status change elsewhere only redraws
the dots.

## Amendment 3 (2026-12-17) — item changes on a negotiated link (#285)

Sending an entire grid for a single headline makes memory usage depend on unchanged
items. It also queues a separate frame for every project. Keep the widget catalog and
the meaning of `patch` intact. A hub offers `gridPatches` in the extensible version 3
handshake. A device that can apply [grid patches](../../packages/protocol/README.md#grid-patches)
echoes it in `hello` only after that offer, because earlier hubs read `hello` strictly.

A change to one Entities element replaces whole items by stable id. Its name and count
can travel in the same change or on their own, even when added or cleared.
Send the final id order only for adds, removals and reordering. Changes due together
can share a frame within the device's single-read budget. Each keeps its own widget id,
revision and element key. The same rules cover the shelf. Other peers and changes to other props
keep the ordinary patch path. Each connection starts from full definitions, so
replacing or rolling back either end needs no saved patch history.
