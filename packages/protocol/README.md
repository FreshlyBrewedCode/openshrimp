# @openshrimp/protocol

The device protocol: every message between a device (a board, the lab's simulator) and its one
controller, the hub. Apache-2.0 ([LICENSE](LICENSE)), so other firmware and controllers can
implement it freely. Transport-independent: one JSON object per WebSocket text frame now, one
per Bluetooth GATT write later; voice adds one kind of binary frame, the audio chunk
([Voice](#voice)). Decisions: [ADR 0003](../../docs/adr/0003-device-protocol-and-controller.md).

## Messages (version 2)

Every message is a flat JSON object tagged with `t`. Version 2 added the sign-in (`challenge`,
`key` and `sig` in `hello`, error codes `sign-in` and `not-paired`); version 1 was wave 1.

| `t`         | Direction    | Says                                                                                                                                                                        |
| ----------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`     | device → hub | `v`, `device` id, `profile`, `catalog` version, `elements` it draws (optional), `touch`, `audio`, `buttons`, `firmware`; to sign in, `key` and `sig`                        |
| `event`     | device → hub | tagged by `kind`: `button` (top/middle/bottom, short/long), `choose`, `toggle`, `dismiss`; optional `n`                                                                     |
| `event`     | device → hub | the talk flow: `say` (`text` ≤ 500: a sentence for the shrimp), `talk` (`answer`: `yes` / `no` to an approval, with its id, or `dismiss`)                                   |
| `event`     | device → hub | voice: `listen-start` (the overlay listens; `format`, `rate` when audio follows), `listen-end` (send what was said; `text?` ≤ 500: the typed stand-in); see [Voice](#voice) |
| (binary)    | device → hub | an audio chunk: kind `0x01`, a sequence number, the audio (see [Voice](#voice))                                                                                             |
| `challenge` | hub → device | `v`, `hubId`, `nonce`: the first message on every connection (see [Sign-in](#sign-in))                                                                                      |
| `welcome`   | hub → device | `v`, hub version, the hub's clock (`now`, epoch ms), its time zone (`utcOffset`, minutes east of UTC; optional). Drop every widget you hold.                                |
| `define`    | hub → device | a compiled widget: `id`, `rev`, `status`, `surface?`, `elements` in keep-order                                                                                              |
| `patch`     | hub → device | `id`, `rev`, `set[elementKey][prop]` = new whole value                                                                                                                      |
| `scene`     | hub → device | `scene`: what is on screen (`Scene`, below)                                                                                                                                 |
| `forget`    | hub → device | `id`: the widget is gone, free it                                                                                                                                           |
| `ack`       | hub → device | `n`: the event numbered `n` is handled                                                                                                                                      |
| `error`     | hub → device | `code`, `message`, `fatal?` (then the hub closes the connection)                                                                                                            |
| `talk`      | hub → device | what the shrimp overlay shows: `state`, `text?`, `awaits?`, for an approval `approval` (its id), `no` and `yes` (see [Talk](#talk))                                         |
| `stop`      | hub → device | stop streaming audio: `reason` `cap`, `refused`, `unavailable` or `busy` (see [Voice](#voice))                                                                              |

A connection: the hub sends `challenge` as soon as the link is open; the device's first message is
`hello` (signed with the challenge, if the device has a key); the hub answers `welcome`, then a
`define` for every live widget and the `scene`. From then on: `define`/`patch`/`scene`/`forget` as
things change, and `event`s from the device. A reconnect is the same: a new challenge, full state
after every `hello`, no resume.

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

## Talk

The talk flow (#108): the user says a sentence to the shrimp, the hub's brain answers in a
bubble. The hub keeps one talk state and sends it as `talk` on every change, and after the full
state of a `hello` when it is not `idle`. It is not a widget: the shrimp overlay (epic #101)
always ranks above the widget UI and is drawn by the OS alone.

| `state`     | Shows                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------- |
| `idle`      | no overlay                                                                               |
| `listening` | the shrimp waits for the user's next sentence (after a reply that awaits; voice later)   |
| `thinking`  | the sentence is with the brain: the dots                                                 |
| `reply`     | `text`: the shrimp's answer. `awaits: true`: it waits for the user's next sentence       |
| `approval`  | `text`: the shrimp's question before it acts; `no` / `yes` the labels; `approval` its id |
| `error`     | `text`: a short bubble (no brain set up, the brain is resting, the turn failed)          |

`text` is at most 140 characters. The overlay closes when the hub sends `idle` (a reply that
ends, after a moment; one that awaits becomes `listening` after its message's time, then `idle`
after 30 s without an answer; an error, after 5 s). The device keeps only short timers of its
own (#118): it closes a listening overlay it opened after 8 s without speech (and says
`dismiss`) and an error bubble after 5 s (and says nothing), and it pages a long text. The
device answers with events: `listen-start` (the overlay opened listening: the double press;
the hub shows `listening`), `listen-end` (the middle button sent what was said: `text` is the
typed stand-in for speech; after audio the hub transcribes it; with neither nothing was said and
the hub closes the overlay; voice, #119, adds the audio's format to `listen-start`, see
[Voice](#voice)), `say` (a sentence; the simulator's text field), `talk` with `yes` / `no` (naming the `approval` it showed, so a late
press can't answer a newer question; the hub refuses a `yes` without it) or `dismiss` (closes the
overlay and cancels the turn). A sentence while one is being answered is ignored by the hub (one
exchange at a time). The hub takes `say` and `talk` only from devices on its own machine unless
it runs with `--remote-talk` (a device on the LAN listener or behind a reverse proxy gets an
`error`, and for anything but a `dismiss` a `talk` error bubble of its own so its overlay does
not hang; docs/agents/hub.md, "Who may talk").

**Compatibility:** all of it is additive inside version 2. A device that does not know `talk`
ignores it: the Rust core (`crates/shrimp-core`, `protocol.rs`) parses an unknown `t` as
`HubMessage::Unknown`, which the firmware drops (and a frame it cannot parse at all is only
logged), so firmware released before #108 keeps working against a hub that sends it.

## Voice

Voice (epic #102): the person double-presses, speaks, presses again; the hub turns what the device
streamed into a sentence for the talk flow. The device cannot hold an utterance (10 s of 16 kHz
audio is 320 KB), so it streams while the person speaks; the hub keeps it in memory and never
writes it anywhere.

```
device                                          hub
 │ ── event listen-start {format, rate} ───────▶ │  the overlay listens; speech to text warms
 │ ── binary: 0x01 · seq 0 · 20 ms of audio ───▶ │  into the intake, in order
 │ ── binary: 0x01 · seq 1 · … ────────────────▶ │
 │ ◀────────────────────────── stop {reason} ─── │  (only when it must: cap, refused, …)
 │ ── event listen-end ────────────────────────▶ │  the audio becomes text (talk: thinking)
 │ ◀────────────────────── talk {thinking, …} ── │  then the sentence goes to the brain
```

**Control is JSON** (`event`):

- `listen-start` `{format?, rate?}`: the overlay opened, listening (the double press). With
  `format` (`pcm16` or `ima-adpcm`) audio chunks follow; `rate` is `16000`, the only rate so far
  (the default). Without a `format` the device has no microphone and the person types (the
  overlay's stand-in, #118): the hub shows `listening` and warms nothing. A new `listen-start`
  throws away what an open one held.
- `listen-end`: the person pressed send. With `text` (the typed stand-in) that text is the
  sentence. After audio the hub turns the audio since `listen-start` into text: the voice
  detector first (silence and noise give no sentence: the overlay closes quietly), then the
  recognizer; the text goes to the talk flow as a sentence like a typed one.
- `stop` `{reason}` (hub → device): stop capturing. `cap`: 30 s reached, the press still sends
  them. `refused` (this link may not talk) and `unavailable` (voice is not set up): the overlay
  shows its calm error bubble. `busy`: the shrimp is on the last sentence; the talk state says
  what to show.
- `talk` `dismiss` throws the audio away (also a transcription still under way).

**Audio is binary.** A WebSocket text frame is always JSON; a binary frame is always this:

| Offset | Bytes | Content                                                                                                        |
| ------ | ----- | -------------------------------------------------------------------------------------------------------------- |
| 0      | 1     | the frame kind: `0x01` = an audio chunk (every other value is reserved)                                        |
| 1      | 4     | the sequence number, unsigned **little-endian**: 0 for the first chunk after `listen-start`, then +1 per chunk |
| 5      | n     | the audio, in the `listen-start`'s `format`                                                                    |

- `pcm16`: signed 16-bit little-endian samples, mono, 16 kHz (`n` even). 20 ms is 640 bytes.
- `ima-adpcm`: one self-contained IMA ADPCM block: a 4-byte header with the encoder's state
  _before_ the block's first sample (the predictor, signed 16-bit little-endian; the step index
  0–88, one byte; one byte 0), then the samples as 4-bit codes, two to a byte, the earlier sample
  in the **low** nibble: `2 × (n − 4)` samples. The standard IMA step and index tables
  (`src/audio.ts`). The encoder keeps one state for the whole utterance and writes it into every
  block, so a lost block costs only its own samples. 20 ms (320 samples) is 164 bytes.
- A frame is at most 4096 bytes in all (the hub drops bigger ones); 20 ms per chunk is the
  default, 40 ms halves the packet rate. The board measured raw PCM and ADPCM at the same CPU
  cost (spike #88); ADPCM saves 4× on the link and lost a little on quiet German speech, so raw
  PCM is the safer choice on a LAN.

Test vectors (`src/audio.test.ts` checks them): the chunk `seq 0x01020304`, audio `aa bb cc dd`
is `01 04 03 02 01 aa bb cc dd`. The samples `0, 100, 50, −50` from the state `{0, 0}` encode to
the block `00 00 00 00 70 f7` (codes 0, 7, 7, 15) and decode to `0, 11, 41, −22`.

**What the hub does with it:** per device connection, chunks between `listen-start` and
`listen-end` are put back in order (a few may come early and wait; a missing one is counted and
skipped, never fatal; a repeat is dropped), the first 100 ms are dropped (the codec clicks when
the capture starts), at most 30 s are kept (past that: `stop` `cap`, and `listen-end` still sends
the 30 s), and an utterance with no `listen-end` within 60 s is thrown away. A chunk with no
utterance open is dropped.

**`stop`** (hub → device) `{reason}`: stop capturing and streaming. `cap` the 30 s are full;
`refused` this device may not send audio (below); `unavailable` voice is not set up on the hub,
or failed; `busy` the shrimp is still on the last sentence or waits for an answer to a question.
What the person sees comes with the `talk` state.

**Who may send audio:** devices on the hub's machine (the loopback listener), the same rule as for
talking. A device on the LAN listener or behind a reverse proxy only when the hub runs with
`--remote-talk`: audio is worse than screen content to leak, and the LAN link is not encrypted
until the pairing epic (#103). Otherwise its `listen-start` gets `stop` `refused` and an `error`,
and its audio is dropped.

**Compatibility:** additive inside version 2. A device that never sends `listen-start` with a
`format` never gets `stop` and never sends a binary frame (released firmware and the simulator).
A hub from before voice answers `listen-start` with an `error` (`invalid`: an event it does not
know), so a device that gets one does not stream.

## Sign-in

Every device has its own Ed25519 key pair; the public key is its identity, and the hub keeps the
public keys of paired devices ([ADR 0009](../../docs/adr/0009-device-identity-and-pairing.md)).
Every connection proves the key:

```
hub                                         device
 │ ── challenge {v, hubId, nonce} ──────────▶ │  as soon as the link is open
 │ ◀────────── hello {…, key, sig} ───────── │  sig = Ed25519(seed, payload)
 │ ── welcome, define…, scene ──────────────▶ │  signed in
 │ ── error {sign-in | not-paired, fatal} ──▶ │  or refused, then closed
```

One message from the hub before `hello`, and none after it: the sign-in costs half a round trip,
`hello` stays the device's first message, and nothing depends on the transport (a GATT link
sends the challenge as its first notification).

**Encodings.** Every binary field is unpadded base64url (RFC 4648 §5: `A-Z a-z 0-9 - _`, no `=`),
canonical (the hub refuses stray bits in the last character). A `hello` whose `key` or `sig` is
not exactly this (padding, `+` or `/`, another length, stray bits) is not a valid `hello`: as the
first message, `error` `hello-first` (fatal), at once.

| Field              | Where       | Bytes | Characters |
| ------------------ | ----------- | ----- | ---------- |
| `hubId`            | `challenge` | 16    | 22         |
| `nonce`            | `challenge` | 32    | 43         |
| `key` (public key) | `hello`     | 32    | 43         |
| `sig`              | `hello`     | 64    | 86         |

**The signed payload** is 110 bytes, every field fixed-length, in this order:

| Offset | Bytes | Content                                                                 |
| ------ | ----- | ----------------------------------------------------------------------- |
| 0      | 25    | ASCII `openshrimp/device-sign-in` (the domain separator)                |
| 25     | 1     | `0x00`                                                                  |
| 26     | 4     | the protocol version the device speaks (`hello.v`), unsigned big-endian |
| 30     | 16    | the hub id, decoded from `challenge.hubId`                              |
| 46     | 32    | the nonce, decoded from `challenge.nonce`                               |
| 78     | 32    | the device's own public key (the bytes it sends as `hello.key`)         |

`sig` is a plain Ed25519 signature (RFC 8032 "Ed25519": not prehashed, no context string) of
these 110 bytes, with the device's 32-byte seed; `ed25519-dalek`'s `SigningKey::sign` gives
exactly this. What each part stops:

- **The nonce** is 32 random bytes, fresh for every connection and good for that connection
  only: a recorded `hello` is worth nothing on the next connection (replay).
- **The hub id** (16 random bytes the hub creates once, in its config dir) names the hub the
  signature is for: it is good at that hub only. A device should remember the hub ids it is
  paired with (pairing by hand: the first hub that lets it in) and refuse to sign for any other,
  so a hub it happens to connect to can't make it sign in somewhere else. It does not stop
  someone relaying a whole connection to the right hub: that takes the encrypted link that
  authenticates the hub (step 2, below).
- **The version** ties the signature to the message format it was made for.
- **The public key** inside the payload binds the signature to the identity the device claims.
- **The domain separator** keeps a signature made here from meaning anything in any other
  protocol that the same key might ever sign in (and the other way round).

**The hub's checks,** in order, on a `hello`:

1. `v` is the hub's version, else `error` `version` (fatal).
2. `key` and `sig` both or neither, else `sign-in`. With both: the signature must verify over
   the payload built from this connection's challenge, else `sign-in` ("bad signature"). A key
   that is a small-order point (such as all zeros) never verifies, because anyone can make
   signatures for it, and `device add` refuses it; a key from a random seed never is one. Only
   then: the key must be paired, else `not-paired`, whose message is `not paired: key <fingerprint>`
   and nothing else. A device shows "not paired" and its fingerprint (later: the pairing QR).
   Since only the holder of the private key gets past the signature, the two answers tell an
   attacker nothing.
3. Without `key` and `sig` (an unsigned device): let in on the hub's loopback listener (the
   design lab's simulator, until it pairs too); refused with `sign-in` on its LAN listener.
4. Then `profile` and `catalog`, as before.

A failed sign-in is answered after a short delay (one second) and the connection is closed: one
attempt per connection. A later `hello` on the same connection may not change the key. When a
device is unpaired while connected, the hub sends `not-paired` and closes the link.

**Fingerprint** (for people, never for the check): SHA-256 of the 32 raw public-key bytes, the
first 6 bytes in lower-case hex, in three groups of four joined by `-`: `21fe-31df-a154`.

**Test vector.** The seed is RFC 8032's test 1 key, so its public key can be checked against the
RFC; hub id and nonce are counting bytes (nothing here is real). `src/protocol.test.ts` checks it.

```
seed       9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60
public key d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a
  hello.key        11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo
v          2
hub id     a0a1a2a3a4a5a6a7a8a9aaabacadaeaf
  challenge.hubId  oKGio6SlpqeoqaqrrK2urw
nonce      000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f
  challenge.nonce  AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8
payload    6f70656e736872696d702f6465766963652d7369676e2d696e00   "openshrimp/device-sign-in" 00
           00000002                                               v
           a0a1a2a3a4a5a6a7a8a9aaabacadaeaf                       hub id
           000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f   nonce
           d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a   key
signature  086be9a3cd5db12e24098d9ee3605eb96ec51753d791e67472c7bb08236f5e7e
           8f28780fbd9e073d583a9015b921d8af5422601b28863a4e29b83a5ecd6d4a0d
  hello.sig        CGvpo81dsS4kCY2e42BeuW7FF1PXkeZ0cse7CCNvXn6PKHgPvZ4HPVg6kBW5IdivVCJgGyiGOk4puDpezW1KDQ
fingerprint 21fe-31df-a154
```

**Not yet:** the link is not encrypted, so on the LAN anyone on the path can read the traffic,
and a sign-in does not authenticate the hub to the device. Encryption (TLS pinned at pairing, or
Noise) comes with the pairing flow (ADR 0009, step 2), as a version bump.

## The scene

`Scene` (also exported from `@openshrimp/os`, which makes them) lists the panes in stack order,
each with widget id, size class (`full` … `strip`), exact length in design units and surface; one
may be `open` (accordion); an optional `peek` rises over a focused pane; `overflow` counts
widgets with no room; in focus with two or more widgets, `dots` (`{at, statuses}`) says what the
one pane hides: the widgets left and right page through, by status, and which one is in view
(the position dots, #81; [ADR 0003](../../docs/adr/0003-device-protocol-and-controller.md),
amendment 2). A device that does not know `dots` ignores it. It lives here so the wire format stays Apache-2.0 while the policy is FSL.

## Files other languages read

[`generated/`](generated/): `device-message.schema.json` and `hub-message.schema.json`, JSON
Schemas of both directions, generated from the Zod schemas by `bun run generate` (a test fails
when they are stale).

## TypeScript API

`DeviceMessage`, `HubMessage` and each message's Zod schema; `parseDeviceMessage`,
`parseHubMessage`, `encode`; `PROTOCOL_VERSION`; `Scene` and its parts; `jsonSchemas`. The
sign-in (`src/sign-in.ts`, no crypto library): `signInPayload`, `toBase64url`/`fromBase64url`,
`formatFingerprint` (of a SHA-256 digest) and the byte lengths. The hub's verifier and a reference
signing client are in `packages/hub` (`device-auth.ts`, `test-kit.ts`).
