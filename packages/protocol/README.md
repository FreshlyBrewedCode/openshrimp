# @openshrimp/protocol

The device protocol: every message between a device (a board, the lab's simulator) and its one
controller, the hub. Apache-2.0 ([LICENSE](LICENSE)), so other firmware and controllers can
implement it freely. Transport-independent: one JSON object per WebSocket text frame now, one
per Bluetooth GATT write later. Decisions: [ADR 0003](../../docs/adr/0003-device-protocol-and-controller.md).

## Messages (version 1)

Every message is a flat JSON object tagged with `t`.

| `t`       | Direction    | Says                                                                                                                    |
| --------- | ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `hello`   | device → hub | `v`, `device` id, `profile`, `catalog` version, `elements` it draws (optional), `touch`, `audio`, `buttons`, `firmware` |
| `event`   | device → hub | tagged by `kind`: `button` (top/middle/bottom, short/long), `choose`, `toggle`, `dismiss`; optional `n`                 |
| `welcome` | hub → device | `v`, hub version, the hub's clock (`now`, epoch ms). Drop every widget you hold.                                        |
| `define`  | hub → device | a compiled widget: `id`, `rev`, `status`, `surface?`, `elements` in keep-order                                          |
| `patch`   | hub → device | `id`, `rev`, `set[elementKey][prop]` = new whole value                                                                  |
| `scene`   | hub → device | `scene`: what is on screen (`Scene`, below)                                                                             |
| `forget`  | hub → device | `id`: the widget is gone, free it                                                                                       |
| `ack`     | hub → device | `n`: the event numbered `n` is handled                                                                                  |
| `error`   | hub → device | `code`, `message`, `fatal?` (then the hub closes the connection)                                                        |

A connection: the device sends `hello`; the hub answers `welcome`, then a `define` for every live
widget and the `scene`. From then on: `define`/`patch`/`scene`/`forget` as things change, and
`event`s from the device. A reconnect is the same: full state after every `hello`, no resume.

## Built for a small device on a slow link

- **Compiled widgets.** A `define` holds no expressions: `$state` is resolved on the hub,
  elements the device lacks (it lists what it draws in `hello`) are replaced by their
  fallbacks. What is left for the device are the three typed time bindings (`$countdown`,
  `$elapsed`, `$progress`, absolute ISO 8601 timestamps), which keep ticking when the link drops.
  Each element is `{ key, type, props }` with the catalog's props; Detail text may be a list of
  parts, drawn joined with " · ".
- **Idempotent.** The same `define` (`id` + `rev`) twice is a no-op; a `patch` replaces whole
  values; a `scene` is always complete. Lost or repeated messages heal with the next one.
- **Small.** A define is a few hundred bytes (at most 8 elements); patches carry only changed
  values, at most two per second per widget. A device message is at most 1 KB.
- **Events can be re-sent.** A device may number events (`n`, e.g. a counter starting at a random
  value per boot) and re-send the ones without an `ack` after a reconnect; the hub ignores
  numbers it has seen.
- **Flat and tagged.** Unions are tagged (`t`, `kind`, an element's `type`), nesting is at most
  `define.elements[].props` and `scene.panes[]`, so a Rust firmware maps them onto plain enums.

Compatibility: a new optional field or message type stays inside a version (a peer ignores what
it doesn't know); a changed meaning bumps `PROTOCOL_VERSION`, and the hub refuses a `hello` with
another version (`error` code `version`).

## The scene

`Scene` (also exported from `@openshrimp/os`, which makes them) lists the panes in stack order,
each with widget id, size class (`full` … `strip`), exact length in design units and surface; one
may be `open` (accordion); an optional `peek` rises over a focused pane; `overflow` counts
widgets with no room. It lives here so the wire format stays Apache-2.0 while the policy is FSL.

## Files other languages read

[`generated/`](generated/): `device-message.schema.json` and `hub-message.schema.json`, JSON
Schemas of both directions, generated from the Zod schemas by `bun run generate` (a test fails
when they are stale).

## TypeScript API

`DeviceMessage`, `HubMessage` and each message's Zod schema; `parseDeviceMessage`,
`parseHubMessage`, `encode`; `PROTOCOL_VERSION`; `Scene` and its parts; `jsonSchemas`.
