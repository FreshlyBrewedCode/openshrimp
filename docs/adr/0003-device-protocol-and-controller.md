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
