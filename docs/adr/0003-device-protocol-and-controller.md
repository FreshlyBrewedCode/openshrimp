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
