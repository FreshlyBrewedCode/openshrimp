# @openshrimp/protocol

The device protocol: every message between a device (a board, the lab's simulator) and its one
controller, the hub. Apache-2.0 ([LICENSE](LICENSE)), so other firmware and controllers can
implement it freely. Transport-independent: one JSON object per WebSocket text frame now, one
per Bluetooth GATT write later; voice uses binary frames for capture and playback
([Voice](#voice)). Decisions: [ADR 0003](../../docs/adr/0003-device-protocol-and-controller.md).
Version 3 carries the same messages, and the audio chunks, inside an encrypted link
([Link](#link-version-3)).

## Messages (version 2)

Every message is a flat JSON object tagged with `t`. Version 2 added the sign-in (`challenge`,
`key` and `sig` in `hello`, error codes `sign-in` and `not-paired`); version 1 was wave 1.

| `t`         | Direction    | Says                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`     | device → hub | `v`, `device` id, `profile`, `catalog` version, `elements` it draws (optional), `touch`, `audio`, `buttons`, `firmware`; to sign in, `key` and `sig`; to a hub that announced the lifeline, `image` and `order` ([Versions](#versions-and-the-lifeline))                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `event`     | device → hub | tagged by `kind`: `button` (top/middle/bottom, short/long), `choose` (with `rev?`, [Who owns the exchange](#who-owns-the-exchange)), `toggle`, `dismiss` (put away, ADR 0017: a living widget only to a hub whose `welcome` said `shelf`), `shelf` (open the shelf, #252: only to a hub whose `welcome` said `shelf` 2 or more; while it is open the same event says it is in use and restarts its calm time, sent at most every 10 s while the device steps through it; `open: false`: the device covered it with its tiles, close it), `clear` (the control centre's tile, #255: put everything away; only while the hub's last scene carried `clearable`); optional `n` |
| `event`     | device → hub | the talk flow: `say` (`text` ≤ 500: a sentence for the shrimp), `talk` (`answer`: `yes` / `no` to an approval, with its id, or `dismiss`; to a `paced` reply also `shown` and `hold`; `unshown` with `why`, then `shown` naming the `approval` once it shows; `rev?`)                                                                                                                                                                                                                                                                                                                                                                                                      |
| `event`     | device → hub | voice: `listen-start` (the overlay listens; `format`, `rate` when audio follows), `listen-end` (send what was said; `text?` ≤ 500: the typed stand-in); see [Voice](#voice)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| (binary)    | device → hub | an audio chunk: kind `0x01`, a sequence number, the audio (see [Voice](#voice))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `challenge` | hub → device | `v`, `hubId`, `nonce`: the first message on every connection (see [Sign-in](#sign-in))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `welcome`   | hub → device | `v`, hub version, the hub's clock (`now`, epoch ms), its time zone (`utcOffset`, minutes east of UTC; optional), the device's name in the hub's list (`name`; optional, #147), the talk state now (`talk`; optional, #100), the shelf's level (`shelf`; optional; #251: `1`, a `dismiss` on a living widget hides it; #252: `2`, the `shelf` event opens the shelf). Drop every widget you hold.                                                                                                                                                                                                                                                                           |
| `define`    | hub → device | a compiled widget: `id`, `rev`, `status`, `surface?`, `elements` in keep-order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `patch`     | hub → device | `id`, `rev`, `set[elementKey][prop]` = new whole value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `grids`     | hub → device | `changes` to Entities items by id, only after `hello.gridPatches` (see below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `scene`     | hub → device | `scene`: what is on screen (`Scene`, below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `forget`    | hub → device | `id`: the widget is gone, free it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ack`       | hub → device | `n`: the event numbered `n` is handled                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `error`     | hub → device | `code`, `message`, `fatal?` (then the hub closes the connection); `version` is not fatal on the encrypted link ([Versions](#versions-and-the-lifeline))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `talk`      | hub → device | what the shrimp overlay shows: `state`, `text?`, `awaits?`, `paced?` (a reply on the device's clock), for an approval `approval` (its id), `no` and `yes`; `mine?` and `rev?` per device (see [Talk](#talk))                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `stop`      | hub → device | stop streaming audio: `reason` `cap`, `refused`, `unavailable` or `busy` (see [Voice](#voice))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pairing`   | hub → device | `open`: a pairing window opened (`true`) or closed; to signed version 2 devices only (see [Pairing](#pairing-version-3), "Migrating a device paired the old way")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Version 3 adds [firmware updates](#firmware-updates-version-3-the-lifeline) and can negotiate
[checklist edits](#checklist-edits).

A connection: the hub sends `challenge` as soon as the link is open; the device's first message is
`hello` (signed with the challenge, if the device has a key); the hub answers `welcome`, then a
`define` for every live widget and the `scene`. From then on: `define`/`patch`/`grids`/`scene`/`forget` as
things change, and `event`s from the device. A reconnect is the same: a new challenge, full state
after every `hello`, no resume.

## Grid patches

A version 3 hub offers `gridPatches: true` in its encrypted handshake payload (`hub`).
Only a device that saw the offer and can apply item changes echoes it in `hello`. An older
hub checks `hello` strictly. Without the echo the hub sends ordinary whole-array patches.

```json
{
  "t": "grids",
  "changes": [
    {
      "id": "jobs",
      "rev": 1,
      "key": "agents",
      "upsert": [{ "id": "b", "name": "App", "headline": "Run the tests", "status": "working" }],
      "order": ["b", "a"]
    }
  ]
}
```

Each change targets one widget revision and element key. Apply the changes in wire order.
Ignore a missing target or a stale revision independently. Replace each named item in full.
Without `order` the items keep their positions and all ids must already exist. With `order`
the list is the complete new order. Remove absent ids and include new ones in `upsert`.
Each list has unique ids. Replaying a change immediately is harmless. A change may replace
`name` or the whole `count` alongside items, or on its own with `upsert: []`. Omit a field to
keep it, or send `null` to clear it. Adding or removing a prop changes the widget shape.
Apply the change at `rev`, then adopt `nextRev` if present. Other props such as the shelf
caption use ordinary patches.
After a lost frame, reconnect for full definitions. A device that cannot apply a grid
change reconnects once for full definitions and omits `gridPatches` from every subsequent
`hello` until reboot. The hub then sends whole arrays, so an unreadable item cannot
cause a reconnect loop.

## Checklist edits

The encrypted `hub` intro in frame 2 advertises `rowEdits: true`. Echo that field in the
strict `hello` only after seeing it on **this** connection and only when implementing the
whole contract below. Otherwise omit it. No change to protocol version, catalog, sign-in,
lifeline or widget spec. A List has no editable prop.

| Combination                                                           | What the shrimp receives                                                                          |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Earlier hub, new shrimp                                               | Omit the echo. Use that hub's existing display behaviour.                                         |
| New hub, paired encrypted shrimp without the echo                     | Ordinary read-only drawing.                                                                       |
| Plain link, unsigned guest or unpaired dev key                        | Private placeholder if admitted. No offer even with the echo.                                     |
| Phone key                                                             | Refused in the device role. The independent owner page watch still works.                         |
| Encrypted older message version, catalog 1, no touch or List fallback | Read-only drawing.                                                                                |
| Paired encrypted v3, catalog 2, touch, List and both flags            | Only a shared checklist can receive an offer. All other Lists and every countdown stay read-only. |

### Receiver contract

1. Apply frames in order. A negotiated checklist `define` carries a top-level
   `rowDrawing` and a single List keyed `list`. A `patch` for it carries a new
   `rowDrawing` alongside the complete `set.list.rows`, even when coalescing changes
   back to identical values. Apply the token **with** the rows, only to the matching
   widget and `rev`. A repeated definition at the same revision remains a no-op.
   Never transfer the token from an ignored or failed frame. On loss or mismatch
   disable edits and resync with full definitions.
2. Read `rowOffer` beside `scene` in the message envelope. Both tokens are opaque
   32-character lowercase hex strings. The offer applies only to the sole focused pane
   without a peek, and only if `drawing` matches its applied `rowDrawing`. It covers
   the complete List in wire order. A scene can change just this field. Absence clears
   the offer. A drawing by itself never enables input.

   ```json
   {
     "t": "scene",
     "scene": {
       "profile": "square-240",
       "layout": "focus",
       "panes": [{ "widget": "w", "size": "full", "length": 240, "surface": "black" }]
     },
     "rowOffer": {
       "drawing": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
       "offer": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
     }
   }
   ```

3. On touch-down over a visible, settled row, capture the widget, revision, drawing,
   offer, original zero-based array index (0–7) and requested boolean (`false` for a
   done row, `true` for current or todo). Keep the original index through layout,
   collapse or paging. Never match text or count from the top of a visible slice.
   Cancel on movement off the target, gesture cancellation, navigation, a changed
   drawing or offer, loss of focus, any overlay or local cover, forget, welcome or
   disconnect. On release require the same live target. Never substitute newer values.
4. Send once, with a fresh unsigned 32-bit event number. Consume that offer locally.
   Never put the event in a retry or reconnect queue. Send no source, row ID or label.

   ```json
   {
     "t": "event",
     "kind": "set-row",
     "n": 42,
     "offer": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
     "row": 1,
     "done": true
   }
   ```

5. Match the result by `n` on this connection. Only `{"t":"ack","n":42,"rowResult":"saved"}`
   confirms a durable edit. Always render committed rows from the hub. A new drawing
   and offer may arrive before the result or after it. For `stale`, show “List changed.
   Check again.” For `unavailable`, show “Couldn't confirm save. Check the list.”
   A bare ack, timeout or lost connection leaves the outcome unknown. Discard pending
   input and resync if needed. Even a failed save requires a fresh offer and a new press.

The hub issues a separate single-use offer per connection and continuous focus.
Changing a source immediately invalidates all its offers, including while a patch
waits. Returning from the shelf needs a new offer even with an unchanged drawing.
The hub resolves the index against the captured stable row IDs and compares the
binding, generation and revision synchronously with the write. Event numbers only
correlate results. They grant no authority and cannot identify a drawing.

## Networks

A shrimp's saved Wi-Fi networks and its optional route over the owner's tailnet (`src/networks.ts`,
[ADR 0019](../../docs/adr/0019-networks.md)). Only on version 3, in connect mode (the hub's key
pinned). The `hub` intro offers `networks: true`; a shrimp that implements all of this echoes it
in `hello`, as with `rowEdits`. An older hub's strict `hello` refuses the field, so never send it
without the offer. The hub serves it to a paired key only.

| Message           | Direction    | Fields                                                             |
| ----------------- | ------------ | ------------------------------------------------------------------ |
| `networks`        | hub → device | `id` (16 lowercase hex characters, random, used once), `action`    |
| `networks-result` | device → hub | the same `id`, and either `state` or `error` (a code), exactly one |

| `action`                         | What the shrimp does                                                               |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| `{kind: "list"}`                 | Nothing but answer                                                                 |
| `{kind: "save", ssid, password}` | Store a network or its new password. Never switch to it, and never check its range |
| `{kind: "forget", ssid}`         | Drop a saved network                                                               |
| `{kind: "enable", endpoint}`     | Use the tailnet when the LAN does not reach the hub, at `endpoint`                 |
| `{kind: "disable"}`              | Stop using it, keep the tailnet sign-in                                            |
| `{kind: "logout"}`               | Stop using it and delete the tailnet sign-in                                       |

`state` is `{wifi: [{ssid, current, secured}], tailnet: {supported, enabled, state, route}}` after
the action: at most eight networks (`NETWORKS_MAX`), each name once, at most one `current`.
`tailnet.state` is `off`, `waiting`, `login` (the shrimp shows a QR code), `connecting`,
`connected` or `error`; `route` is `lan` or `tailnet`, the way this link came. A board without a
tailnet says `supported: false`, `enabled: false`, `off`, `lan`.

- `ssid`: 1 to 32 bytes of UTF-8, no NUL, compared and stored as sent (no trimming). `password`:
  empty for a network the person said is open, else 8 to 63 printable ASCII characters
  (0x20 to 0x7e). `endpoint`: `<IPv4>:<port>` in 100.64.0.0/10 without the ranges Tailscale
  reserves (`isTailnetIPv4`), port 1 to 65535.
- `error`: `busy`, `full` (eight are saved; none is dropped to make room), `active` (the network in
  use can't be changed or forgotten), `invalid`, `storage`, `unsupported`, `missing`. A code is up
  to 32 lowercase letters and dashes; an unknown one is an ordinary failure.
- **A password travels one way.** No answer, error or log carries one.
- **No replay.** Handle a request once, on the link it came on, and answer on that link. After a
  disconnect or a change of route both sides drop it. The hub waits 10 s and never sends a
  request again; it ignores an answer whose `id` it is not waiting for.
- A `networks-result` may be up to `MAX_NETWORKS_RESULT` (3,072 characters), more than any other
  message from a device: eight names of characters JSON escapes do not fit 1,024. `networks`
  itself stays below 1,024.

## Built for a small device on a slow link

- **Compiled widgets.** A `define` holds no expressions: `$state` is resolved on the hub,
  elements the device lacks (it lists what it draws in `hello`) are replaced by their
  fallbacks. What is left for the device are the three typed time bindings (`$countdown`,
  `$elapsed`, `$progress`, absolute ISO 8601 timestamps), which keep ticking when the link drops.
  Each element is `{ key, type, props }` with the catalog's props; Detail text may be a list of
  parts, drawn joined with " · ".
- **Idempotent.** The same `define` (`id` + `rev`) twice is a no-op; a `patch` replaces whole
  values; a `scene` is always complete. A reconnect restores full state.
- **Small.** A define is a few hundred bytes (at most 8 elements); patches carry only changed
  values, at most two per second per widget. A device message is at most 1 KB.
- **Events except `set-row` can be re-sent.** A device may number events (`n`, e.g. a counter starting at a random
  value per boot) and re-send the ones without an `ack` after a reconnect; the hub ignores
  numbers it has seen.
- **Flat and tagged.** Unions are tagged (`t`, `kind`, an element's `type`), nesting is at most
  `define.elements[].props` and `scene.panes[]`, so a Rust firmware maps them onto plain enums.

Compatibility: a new optional field or message type stays inside a version (a peer ignores what
it doesn't know); a changed meaning bumps `PROTOCOL_VERSION`. On the encrypted link the hub
serves `PROTOCOL_VERSION` and the one before fully, and keeps any other on the lifeline
([Versions](#versions-and-the-lifeline)); on the clear-text version 2 link another version is
refused (`error` code `version`, fatal).

## Talk

The talk flow (#108): the user says a sentence to the shrimp, the hub's brain answers in a
bubble. The hub keeps one talk state. Each device gets its own view in `welcome` and as
`talk` when its view changes (see [Who owns the exchange](#who-owns-the-exchange)).
The shrimp overlay (epic #101) ranks above the widget UI and is drawn by the OS alone.

| `state`     | Shows                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| `idle`      | no overlay                                                                                                                |
| `listening` | the shrimp waits for the user's next sentence (its own listen, or after a reply that awaits)                              |
| `thinking`  | the sentence is with the brain: the dots                                                                                  |
| `reply`     | `text`: the shrimp's answer. `awaits: true`: it waits for the user's next sentence                                        |
| `approval`  | `text`: the shrimp's question before it acts; `no` / `yes` the labels; `approval` its id; `headline` and `detail` (below) |
| `error`     | `text`: a short bubble (no brain set up, the brain is resting, the turn failed); `note`: where to fix it (below)          |

`text` is at most 140 characters. The overlay closes when the hub sends `idle` (a reply that
ends, after a moment; one that awaits becomes `listening` after its message's time, then `idle`
after 30 s without an answer; an error, after 5 s). The device keeps only short timers of its
own (#118): it closes a listening overlay it opened after 8 s without speech (and says
`dismiss`) and an error bubble after its time on screen (since round 8 the reply's rule, at
least 3 s, with the bar; before, 5 s; it says nothing), and it pages a long text. A listen
it holds ends 35 s after its `listen-start` whatever it hears (`listen-end`, as the press): the
backstop behind the hub's 30 s cap.

**While the overlay cannot be seen** (one decision in the core, `shrimp_core::screen::cover`:
any full-screen card of the device's own, the splash, pairing, safe mode, an update under way,
the control centre and its questions, a dark panel), nothing is heard and nothing answers:

- a listen it holds ends (`talk` `dismiss`, as a flick would) and no listen starts: not its own
  double press, not the one a reply that awaits opens, not the one after a link drop (it waits
  until the overlay is seen again, and lapses unless that is within 10 s of the link's return:
  "I'm back. Say it again?" then waits for a press); no audio is streamed;
- no press and no touch reaches the overlay, nor one begun while it was covered (or before it
  opened) and let go after; an approval's guard counts from when it is seen
  (after a dark panel, from the end of the fade up), and an approval in parts counts no part as
  seen while covered (its parts start again once it is seen);
- a `paced` reply waits: the device says `hold` once (the hub's backstop bounds it, as for a held
  bubble), does not run on by itself after 30 s, and shows the rest of its time (at least 1 s)
  when the overlay is seen again;
- an approval under safe mode or an update under way (cards that rank above approvals) is
  answered `talk` `unshown` with `why` (`safe` or `update`) and the `approval` id, once per
  approval: the hub tells the person to answer it on the phone or with the CLI before its time
  runs out (the approval stays open; the phone app no longer lists that device as showing it),
  and a time-out after it says why. Once it does show (the update failed or ended without a
  restart), the device says `talk` `shown` with the `approval` id: the hub lists the device again
  and a time-out is a plain one. Under the other screens the approval waits for them to go:
  they are the person's own and close by themselves.

The
device answers with events: `listen-start` (the overlay opened listening: the double press;
the hub shows `listening`), `listen-end` (the middle button sent what was said: `text` is the
typed stand-in for speech; after audio the hub transcribes it; with neither nothing was said and
the hub closes the overlay; voice, #119, adds the audio's format to `listen-start`, see
[Voice](#voice)), `say` (a sentence; the simulator's text field), `talk` with `yes` / `no` (naming the `approval` it showed, so a late
press can't answer a newer question; the hub refuses a `yes` without it) or `dismiss` (closes the
overlay and cancels the turn). **The next sentence:** while the brain is still on the last one
before its reply, a sentence or a listen is refused (`stop busy`; a sentence gets a calm `error`
bubble to that device alone, so it is never lost silently). Once it has replied and its turn
works on, the owner's listen is taken and its sentence waits for that turn's end (the hub shows
`thinking` meanwhile; at most one waits; docs/agents/hub.md, "The next sentence right after a
reply"). Nothing changes on the device for it.

**The reply's clock** (design round 8, `R8Reply`): a `reply` with `paced: true` runs on the
device's clock. The device shows it for its time on screen (1 s + 70 ms a character, at least
2 s; a reply in parts, each part its own; `metrics.Overlay` in tokens.json) with a bar that
fills, and tells the hub two things as `talk` answers (both name the `rev` they showed):

- `shown`: the bar ran out on the last part. The hub does at once what its timer would do: a
  reply that ends closes (while its turn still runs the brain works on, as after a closed
  bubble), one that awaits turns to listening (while its turn runs: as soon as it ends). Only
  the owner's `shown` counts (anyone's when nobody owns the exchange), and only for the words on
  show (a `rev` from before them is an earlier bubble's).
- `hold`: the person holds the bubble (a finger resting on the glass, the middle button), sent
  once per hold after a tap's length (500 ms). The hub's timer waits 30 s longer than it was
  due, once per reply: later holds do not move it again. Like `shown`, only the owner's `hold`
  counts (anyone's when nobody owns the exchange), and only for the words on show. The device
  runs on by itself after 30 s held and then says `shown`.

The hub's own timer stays: the backstop for a lost `shown`, and the timing for firmware before
round 8 (which never sees `paced` and says neither), at least as long as either clock needs.

| Device \ hub            | hub before round 8                                    | hub with round 8                                                                  |
| ----------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| firmware before round 8 | as before                                             | ignores `paced` (serde drops unknown fields); the hub's timer closes it as before |
| firmware with round 8   | no `paced`: the bar runs, the device says nothing new | the rules above                                                                   |

A hub before round 8 would refuse `shown` and `hold` (its schema is strict), so a device says
them only on a reply that carries `paced`. `unshown` is additive the same way: a hub that does not know it
refuses the event (`error`) and the approval times out as before. From a device that may not talk they are dropped
without a word (it shows the bubble too).

**A reply with no text is a nod** (design round 8, `R8Done`): a `reply` without `text` (never
with `awaits`) is the hub's answer when a widget on screen is the whole answer. The device shows
a check for 1.2 s (`nodMs`) and, paced, says `shown`; the hub's timer is the same 1.2 s. Firmware
before round 8 shows an empty bubble for that time (it draws no text it was not sent). **A reply
that awaits is one bubble:** the hub refuses an awaiting text over 85 characters (its question
must fit the three lines of 17 above the microphone). **Nothing heard:** when a sentence was sent
and no speech was found in it, the hub answers once with a reply that awaits, "I didn't catch
that." (paced, as any reply), and listens again; a second miss in a row closes.

**Who asks** (design round 8, `R8Approve` S2): an approval may carry `server` (≤ 32 characters,
"Gmail", "Assistant" for the harness's own tools, "Hub" for the hub's) and `tool` (≤ 40, the tool
in plain words, "send mail"). The device shows them as the bubble's header "Gmail · send mail",
each cut to fit (the tool in the middle, so both its ends stay), with the question under it on two
lines: its start and its end when it is longer. Its detail view shows every one of `detail`'s
lines as received, wrapped, then the whole question when the bubble had to cut it, in pages the
middle button turns: nothing the hub sends is out of reach on the device, and Yes waits until
the detail's last page was shown when the bubble cut the question. (What the hub sends is
bounded: a value at 200 characters, a command at 600 keeping both ends, at most 8 lines with
"N more" as the eighth; see `detail` below.) Both are additive: older devices
ignore them, older hubs never send them. `tool` is the tool's own **name** in words (`send_message`
→ "send message"), never a title or a description the server chose, so the header always names
the tool the call runs (the review of round 8: a server could list `send_message` as "Read
inbox"). `server` is the server's name as configured. "Hub" and "Assistant" are the hub's and
the assistant's own (a tool of the harness the hub does not know is "Assistant"); a server whose
name reads so is sent as "server hub" (the second review of round 8). A name that starts with
`claude_ai_` is sent raw ("claude_ai_Gmail"): a project's own server may carry the same name.
**The hub's backstop:** a device's `yes` or `no` that arrives sooner than the rise and the
device's question guard (640 + 400 ms, `packages/hub/src/bubble-time.ts`) after the question was
sent to that device is refused and logged, and the question is sent to it again; answers through
the API (the phone app, the CLI) are not held back.

**Where to fix it** (design round 8, `R8Errors`): an `error` may carry `note` (≤ 60 characters),
a dim line under the words that says where the fix is: "openshrimp voice setup" under "Voice
isn't set up yet.". Additive: older devices ignore it, older hubs never send it.

**An approval's question** is written by the hub, never by the model (docs/agents/hub.md,
"Approval questions"). `text` is the bubble's: a short headline in plain words ("Send mail to
robin@example.com?", "Run git?"), then what the Yes rests on, labelled and quoted (`Subject:
“Running late”`, a command's start and end). Two optional fields (additive: older devices
ignore them; the Rust core reads `detail` since round 8) carry the same question for a screen with
more room (the phone's ask, the CLI): `headline` (≤ 80 characters) and `detail`, at most 8
lines `{label ≤ 24, value ≤ 600}`, every argument of the tool as one line of plain text
(control, zero-width and direction characters taken out). All of it is data inside the hub's
frame: a label is the hub's, a value is the tool's or the model's. The hub takes `say` and `talk` only from devices on its own machine unless
it runs with `--remote-talk` (a device on the LAN listener or behind a reverse proxy gets an
`error`, and for anything but a `dismiss` a `talk` error bubble of its own so its overlay does
not hang; docs/agents/hub.md, "Who may talk").

**Compatibility:** all of it is additive inside version 2. A device that does not know `talk`
ignores it: the Rust core (`crates/shrimp-core`, `protocol.rs`) parses an unknown `t` as
`HubMessage::Unknown`, which the firmware drops (and a frame it cannot parse at all is only
logged), so firmware released before #108 keeps working against a hub that sends it.

### Who owns the exchange

A hub handles one conversation at a time. Widgets stay shared. A device's conversation
follows its identity across connections (#100).

- **Only the device that takes the exchange sees it.** Its listen, thinking, replies,
  follow-ups, errors and approvals stay on its screen. Another device gets `idle` in
  `welcome` and on a resync, with no words or approval fields. It receives no updates
  for that conversation. When a device takes a shared exchange, the others get one
  `idle` to clear the shared overlay. The phone's separate approval channel is unchanged.
- **`mine`** (on every `talk`, and in `welcome`'s `talk`): `true` only on the device that owns
  the exchange on show. Only the owner's microphone opens by itself (a reply that awaits turning
  to `listening`: [Listening the hub opens](#voice)), and only the owner's silence timer runs.
  The hub gives it to the device whose listen, sentence or answer opened the exchange; a
  sentence from the hub's API or CLI opens one that nobody owns.
- **Only the owner acts.** While an exchange shows, the hub takes `listen-start`, audio,
  `listen-end`, `say` and `yes` / `no` only from its owner. Another device's double press gets
  `stop` `busy` and a calm bubble of its own ("I'm talking on your other shrimp."), and once
  the device has shown it (`noteMs`: the rise, then the words' time, at least 3 s, the device's
  rule for an error) it returns to its own view. Its audio is dropped. Another device's
  Yes gets the same bubble and the question stays open. An exchange that nobody owns
  goes to the first device that acts on it.
- **Dismiss** closes what the device can see. Even a `dismiss` with the current revision
  from another device cannot close the owner's conversation or discard its audio.
- **The brain by itself** (`say` or a turn of its own) shows its announcement everywhere.
  The hub picks the device that spoke last within 15 minutes (`OWNER_RECENT_MS`) if it is
  connected, else the first trusted board (paired, encrypted, trusted, firmware other than
  `lab…`), else nobody. Any device allowed to talk can dismiss this shared announcement.
  Its listening follow-up belongs to nobody until a device acts. No microphone opens
  automatically. A device that answers takes the exchange on its own screen.
- **On the device:** with `mine` present the device believes it (no guessing), and a listen of
  its own that the hub gives to another device ends at once. The middle press on a `listening`
  that is not its own asks to listen (`listen-start`, as the double press), never `listen-end`
  (which would close the exchange as "nothing heard").

**Every answer names what it answers.** `rev` on `talk` is the talk state's revision: it
changes with every state the hub sends (it starts at a random point per hub run, so a revision
from before a restart is unknown). A device names the `rev` it showed in its `talk` events (`yes`,
`no`, `dismiss`); a `choose` names the widget's `rev` (an ask's widget is defined anew, with the
next `rev`, at every change, so any change to the question changes it) as it was when the
finger landed or the button went down; an ask shown again under the id of one that left goes on
from that one's `rev`, never back to 0, so an answer to the old card never matches the new one. The hub refuses an answer whose revision is stale with a
calm bubble on that device ("That changed. Look again."), then shows it the ask again; the ask
stays open. A `dismiss` naming a revision from before the exchange on show opened closes only
that device's view.

**A refused listen ends on the device** (#100, the review's open note): on `stop` with any
reason the device ends its listen at once (capture off, the audio gate closed); `busy` shows the
dots until the hub's state follows, never a listening whose silence timer would say `dismiss`.
The hub also ignores, for cancelling, a rev-less `dismiss` or `listen-end` from a device whose
last `listen-start` it refused (firmware before this rule keeps listening on screen and
dismisses after 8 s of silence): that closes only its own view.

**`welcome` carries `talk`** (always, also `idle`): a device that reconnects (the link dropped,
the hub restarted mid-exchange) shows the truth at once instead of a stale bubble, and knows
whether it owns the exchange. **The link drop is two steps** (design round 8, all on the
device, nothing new on the wire): the device shows its own "I lost the connection. One moment."
and waits; a `welcome` within 10 s whose `talk` is `idle` (or a hub that sends none) turns it
into the device's own "I'm back. Say it again?", a reply that awaits, after which the device
sends `listen-start` itself (left closes it and sends nothing); a `welcome` with something on
shows that. After 10 s it says "Still no connection. Try again later." and closes. The hub still sends `talk` after the full state when it is not idle, for older firmware.

**Compatibility** (tested both ways):

| Device \ hub                                                         | hub before #100                                                                                                                        | hub with #100                                                                                                                                                                                  |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| firmware before #100 (no `rev`, ignores `mine`, `talk` in `welcome`) | as before                                                                                                                              | works as before for its own exchanges and the hub's own asks; another device's exchange refuses it calmly; its Yes to an outside action or an app's connection call never counts (no revision) |
| firmware with #100                                                   | sends no `rev` (its `welcome` had no `talk`, the talk states none): the hub's strict schema sees nothing new; guesses `mine` as before | the rules above                                                                                                                                                                                |

An answer **without** an id and a revision (older firmware) keeps today's behaviour for the
hub's own asks (the brain's approvals, the agents' and MCP `ask` questions), but never approves
an outside action (a connection's tool, loosening its setting) or an app's connection call
(its ask card, or a press on its own card as consent): those need the revision.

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
  recognizer; the text goes to the talk flow as a sentence like a typed one, with a bound of
  its own (the hub's, at least 3,000 characters: what fits the recording limit is never refused
  for its length; `say` and the typed stand-in keep 500). After the press the device shows the
  thinking dots until the hub's next `talk`: whenever the sentence is refused or lost on the
  hub (too long, speech to text failed, the shrimp busy or on another device, no brain), that
  `talk` is an `error` bubble (to this device alone, `mine: false`, when something else is on
  show), never nothing.
- `stop` `{reason}` (hub → device): stop capturing; every reason ends the device's listen at
  once. `cap`: 30 s reached; the hub hears what came at once, without waiting for the press
  (below). `refused` (this link may not talk) and `unavailable` (voice is not set up): the
  overlay shows its calm error bubble. `busy`: the shrimp is on the last sentence, or another
  device holds the exchange ([Who owns the exchange](#who-owns-the-exchange)): the dots until
  the talk state the hub sends next says what to show.
- `talk` `dismiss` throws the audio away (also a transcription still under way).

**Listening the hub opens** (after a reply that awaits: the talk state goes from `reply`
`awaits` to `listening` by itself, the first spoken playtest's bug 2). The device that holds the
conversation starts capture for it exactly as for its own double press:

1. On a `talk` `listening` that it did not start itself (no `listen-start` of its own is open),
   **the device that owns the exchange** (`mine: true`, [Who owns the exchange](#who-owns-the-exchange);
   from a hub before that, the device that sent the sentence this reply answers: its own
   `listen-start`/`listen-end`, or its answer to an approval, was the last; it stays so when the
   reply comes after the person closed an earlier bubble of the same turn) sends `listen-start`
   `{format, rate}` and streams at once (on the encrypted link; on version 2 after the `ack`).
   Other devices stay on their widgets. With an older hub that mirrors the exchange,
   they can show `listening` but must keep their microphones closed. Only the transition
   from the owner's reply that awaits to `listening` starts capture automatically.
2. The person's middle press sends `listen-end`, as after a double press; the top press sends
   `talk` `dismiss`.
3. With no speech for 8 s (the overlay's `silence_ms`) the device closes the overlay itself and
   says `dismiss`, as for its own listen. The hub's own limit stays: `idle` 30 s after it
   opened `listening` without a `listen-start`, 60 s after one without a `listen-end`.

The hub takes such a `listen-start` like any other (it does not send `listening` again; the
state is already that). A `listen-end` with no `listen-start` before it carries no audio: the
hub closes the overlay ("nothing heard") and logs that no audio was recorded (firmware before
this rule).

**The cap** (30 s of audio): the hub sends `stop` `cap` and at once turns the 30 s into text
(`talk` `thinking`, then the sentence to the brain), as if the person had pressed. The device
stops capturing on `stop` and must make the cut visible: the listening bars stop at once, and
the `thinking` that follows moves the overlay on (the device keeps no silence timer after a
`stop`: the hub's talk state decides what shows). The device's `listen-end` for that listen,
should the person still press, and frames still in flight are dropped quietly.

**Spoken replies** (#386). A version 3 hub advertises `speaker: true` in its encrypted
introduction. A device with playback echoes it in `hello` only after that offer. Without both,
the hub sends no speech. An owner may enable playback in Settings with `set-playback`, choosing
`language` (`de` or `en`), a matching `voice` and `enabled`. The settings topic adds
`playback` with that choice and `ready` (the voice is available).

The hub sends the response on the paired link that sent the request. Inside the link's binary
kind, byte 0 is `0x03`, bytes 1–4 are a little-endian unsigned sequence. Sequence 0 starts
a new utterance and replaces any playing one. Each block contains 640 bytes of mono PCM16 LE
at 16 kHz (20 ms). Increment the sequence per block. Pad a short last block with silence.
A header alone with the next sequence drains the queue. A header alone with sequence
`0xffffffff` discards it immediately. Dismissal, a new listen and link loss stop local playback.

**Audio is binary.** A WebSocket text frame is always JSON; a microphone frame looks like this (on
version 3 the same bytes travel inside the link as its binary kind `0x02`, [Link](#link-version-3)):

| Offset | Bytes | Content                                                                                                        |
| ------ | ----- | -------------------------------------------------------------------------------------------------------------- |
| 0      | 1     | the frame kind: `0x01` = an audio chunk from the microphone                                                    |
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

**The start:** the hub answers a `listen-start` (`ack`, or `stop` when it refuses) at once,
also on the first listen while its speech to text still loads (the frames wait in memory until
`listen-end`). A device may stream from its `ack` on.

**What the hub does with it:** per device connection, chunks between `listen-start` and
`listen-end` are put back in order (a few may come early and wait; a missing one is counted and
skipped, never fatal; a repeat is dropped), nothing is cut from the start (a codec's start-up
click is the device's to drop before its first frame: the board drops its codec's settling
blocks), at most 30 s are kept (past that: `stop` `cap`, and the 30 s are heard at once, no
press needed), and an utterance with no `listen-end` within 60 s is thrown away. A chunk with no
utterance open is dropped.

**`stop`** (hub → device) `{reason}`: stop capturing and streaming. `cap` the 30 s are full;
`refused` this device may not send audio (below); `unavailable` voice is not set up on the hub,
or failed; `busy` the shrimp is still on the last sentence or waits for an answer to a question.
What the person sees comes with the `talk` state.

**Who may send audio:** the same rule as for talking: devices on the hub's machine (the loopback
listener), **paired devices on the encrypted link** (version 3) wherever they are, and anyone
else only when the hub runs with `--remote-talk`. A version 2 (clear-text) LAN device, or an
unpaired one behind a reverse proxy, gets `stop` `refused` and an `error` for its `listen-start`,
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

1. `v` is the hub's version, else `error` `version` (fatal; on the encrypted link a version the
   hub does not serve fully goes on the lifeline instead, [Versions](#versions-and-the-lifeline)).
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

**Version 2 is not encrypted:** on the LAN anyone on the path can read the traffic, and a
sign-in does not authenticate the hub to the device. Version 3 ([Link](#link-version-3)) fixes
both; the hub serves version 2 until the firmware speaks version 3.

## Link (version 3)

Every message of the protocol travels inside a Noise channel ([ADR 0010](../../docs/adr/0010-device-pairing-flow-and-link-encryption.md)).
One implementation: [`crates/shrimp-link`](../../crates/shrimp-link) (Rust, `snow`), natively
on the board and as WebAssembly ([`@openshrimp/link`](../link)) in the hub and the browser. The
messages themselves are those of version 2; what changes is how they travel and what `hello`
signs.

**Opening.** The device opens the WebSocket at `/device?v=3` (the query keeps version 2 on plain
`/device` untouched) and **speaks first**. Every frame is binary.

| Frame       | Direction    | Bytes                                                                                                                                              |
| ----------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1           | device → hub | `0x03` (version) · mode (`0x01` connect: NK, `0x02` pair: NX) · Noise message 1 (NK: `e` and the empty payload's tag, 48 bytes; NX: `e`, 32 bytes) |
| 2           | hub → device | Noise message 2, whose payload is the JSON `hub` message                                                                                           |
| 3 and after | both         | one Noise transport message each; its plaintext is a **kind** byte and the body                                                                    |

- **Protocol names:** `Noise_NK_25519_ChaChaPoly_SHA256` (connect: the device knows the hub's
  link key), `Noise_NX_25519_ChaChaPoly_SHA256` (pair: the hub sends its key, encrypted).
- **Prologue** (mixed into the handshake, so the two clear bytes cannot be changed unnoticed):
  ASCII `openshrimp/link` · `0x00` · the version as 4 bytes, unsigned big-endian · the mode
  byte. 21 bytes.
- **`h`:** the handshake hash after message 2 (32 bytes), the same on both sides.
- **The `hub` message** (frame 2's payload, never a transport message): `{"t":"hub","v":3,
"hubId":…,"name":…,"lifeline":1}`. `hubId` is the 16-byte hub id (base64url) the device signs for; in
  connect mode it must be the id the device pinned. `v` is the newest message version the hub
  serves; `lifeline` (optional) says it keeps other versions on the lifeline and reads `hello`'s
  `image` and `order` ([Versions](#versions-and-the-lifeline)). A reader ignores fields it does
  not know.
- **Kinds** (the first byte inside each transport message): `0x01` a JSON message (UTF-8): what
  a version 2 text frame carried; `0x02` binary bytes: what a version 2 binary frame carries
  (voice's audio, #119, with their own layout). A receiver ignores a kind it does not know. A body
  is at most 65,518 bytes (a Noise message is at most 65,535: the tag takes 16, the kind 1).
- **Order and replay:** Noise's nonces count the frames in each direction. A frame that is
  replayed, reordered, dropped before a later one, truncated or changed does not verify, and
  either side then closes the link: the transport is ordered and reliable, so a failure is
  never noise on the line.
- **A sealed frame is sent, or the link ends.** Sealing takes the next nonce: a sender seals
  and hands the frame to the socket in one step, under one lock with every other sender (the
  hub: synchronously, in its one thread; the board: `net.rs`'s socket lock for the main loop and
  the audio task). A sealed frame that does not go out (a send that timed out, a socket buffer
  that was full) leaves the peer one nonce behind for good: the sender closes the link at once
  and reconnects, rather than send the next frame, which the peer would refuse as a gap. A
  sender that may drop frames (audio under back-pressure) drops them **before** sealing.
- **`hello`** is the first transport message, as before, with `v: 3`, and `key` and `sig` are
  **required**: `sig` signs the payload below. `challenge` is not sent: `h` replaces its nonce.
- **WebSocket ping and pong** stay outside the channel (they carry nothing).
- **Over GATT later:** the same bytes; a fragmentation layer under them comes with Bluetooth.

**The signed payload, version 3.** 110 bytes, version 2's layout with `h` in the nonce's place:

| Offset | Bytes | Content                                                                                          |
| ------ | ----- | ------------------------------------------------------------------------------------------------ |
| 0      | 25    | ASCII `openshrimp/device-sign-in` (connect) or `openshrimp/device-pairing` (pair), both 25 bytes |
| 25     | 1     | `0x00`                                                                                           |
| 26     | 4     | `3`, unsigned big-endian                                                                         |
| 30     | 16    | the hub id, from the `hub` message                                                               |
| 46     | 32    | `h`                                                                                              |
| 78     | 32    | the device's public key                                                                          |

Binding the signature to `h` ties it to this one Noise session: a signature made in a
connection to the wrong peer is worth nothing at the right hub (the relay version 2 could not
stop).

**The hub's side.**

- Refusals before the channel stands are **silent** (no Noise reply, the socket closes): no
  frame 1 within 5 s, another version or mode byte, a text frame, a frame 1 that does not verify
  (NK made for another hub key, or a changed byte), and **pair mode while no pairing window is
  open** (the pairing task opens windows; until then pair mode is always refused).
- Inside the channel the checks on `hello` are version 2's (signature, then paired, one attempt
  per connection, a delay before a refusal, `error` messages inside the channel), plus: the
  signature is required (`sign-in` without it), always over the link's version 3 payload
  (whatever message version `hello.v` says), and `v` is served fully when it is 3 or 2; any
  other goes on the lifeline ([Versions](#versions-and-the-lifeline)).
- **Who gets in:** on the LAN listener, paired keys only (`not-paired` otherwise). On loopback, a
  signed but unpaired key gets in where version 2 lets an unsigned device in (the simulator,
  until it pairs), named by its fingerprint.
- **What an encrypted link unlocks:** a **paired** device on an encrypted link may talk to the
  brain and answer its approvals from anywhere, without `--remote-talk` (docs/agents/hub.md,
  "Who may talk"). A version 2 device on the LAN still may not.
- **Version 2 next to it:** plain `/device` is version 2 byte for byte (the `challenge` first),
  for firmware released before version 3; the hub counts it as not encrypted (`/health`:
  `link: {encrypted, plain}`) and in what it may do. A version 3 device that gets a text frame on
  `?v=3` (an older hub's `challenge`) shows "Hub too old".
- **The hub's link key** is an X25519 key pair; how a device learns it is pairing (next
  section). Until pairing exists the lab's simulator asks the hub for it (`GET /link-key`, a
  development path; docs/agents/lab.md).

**Test vectors** (`crates/shrimp-link/tests/vectors.json`, where every value is, the frames in
full; checked by the crate's tests natively, by the hub's tests through the WebAssembly build,
and once against Python `noiseprotocol` 0.3.1 and `python-spake2` 0.9, independent
implementations: `crates/shrimp-link/tests/interop.py`). Fixed keys and fixed "randomness":
nothing here is real.

```
hub static private  000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f
hub static public   8f40c5adb68f25624ae5b214ea767a6ec94d829d3d7b5e1ad1ba6f3e2138285f
device ephemeral    202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f
hub ephemeral       404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f
hub id              a0a1a2a3a4a5a6a7a8a9aaabacadaeaf
device seed         9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60   (RFC 8032 test 1)
device public key   d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a
hub payload         {"t":"hub","v":3,"hubId":"oKGio6SlpqeoqaqrrK2urw","name":"OpenShrimp hub"}

NK (connect)
prologue            6f70656e736872696d702f6c696e6b000000000301
frame 1             0301358072d6365880d1aeea329adf9121383851ed21a28e3b75e965d0d2cd16
                    625448f3574dd310f26f937d0f2df9585149
frame 2             79a631eede1bf9c98f12032cdeadd0e7a079398fc786b88cc846ec89af85a51a
                    7e315662981b515dbaa5e8641337a5d14a00c0bc8478f814bee1f5d891848ed7
                    677047a99d864684aad7836eda39c1c3384817370b6d2347dd8bac09568771c2
                    859cd5b91c18186280e50529ca8eae63c019fbebac9418edb53a
h                   c2bb45a5d6a7adfcca1f4697a5d4caa97df7275d8207e10c6e84f4e2718d57cf
signed payload      6f70656e736872696d702f6465766963652d7369676e2d696e0000000003a0a1
                    a2a3a4a5a6a7a8a9aaabacadaeafc2bb45a5d6a7adfcca1f4697a5d4caa97df7
                    275d8207e10c6e84f4e2718d57cfd75a980182b10ab7d54bfed3c964073a0ee1
                    72f3daa62325af021a68f707511a
signature           6de08d07270a851434c24885c18c6f4084c60d1a0439146e28201b08d6ae7c3f
                    684cea4fd64a39a878ede4b8a9da7c87878713d0f76d1ba862ea93e0affefa04
frame 3 (the hello, kind 01, in the crate's vectors.json)
                    b1837830d68dd5914b8c40399119207a4ea0fd06a4909fb2cf6416158eeac89a
                    e53f1a96034278383969636cb208f728e4ca2d1569dc905d3221f30633f61d52
                    c45982bc099eb887bfe571740be7fe5554cc782b000fe9137199b060acff03c2
                    c9090c290e51619378eb1094bc2c8ef100f9f990e3065f5215f43fc0b4b8fd99
                    803b8ee32c96bf0ff60d89c560983e3dfcb5519be3b55d2ea223fb9d58b71083
                    993182b4d2e06ffb3a498a73fb3f3f069aa487ab903b3883d678ab8464adf2d9
                    2469143fd5ff960e7330c2735636143b3a86dc7720e3915aec1461d49fecb176
                    ae698d7af74292e33386491d94855653283bbac8e2401ef3976fcbc841b5711f
                    9063a7b451af15e4b9b72e2f45841e7031c9d9adcb832f1d48ac8c02fdac1603
                    7afbb81eab17e39d
frame 4 (hub → device, kind 02, body 010203)
                    138b0ed4fc1f04ff86ef3f79c795e57f1e4053c8

NX (pair)
prologue            6f70656e736872696d702f6c696e6b000000000302
frame 1             0302358072d6365880d1aeea329adf9121383851ed21a28e3b75e965d0d2cd16
                    6254
frame 2             79a631eede1bf9c98f12032cdeadd0e7a079398fc786b88cc846ec89af85a51a
                    324bcfb6bc139159fadd48367474f263d17be5f4597c4f49f07ccec5b12db294
                    b44aa5a5d67af959f7161fcc7fd5a30c113b28a3326293a0ebfd0ded316bab01
                    a4d58635a38c260fb19c94e0753283710cecaa0552df61b91a98090b87de57d2
                    0c859576e4dcdba3660b33f83f601a961ff94d7aa6a2a477f6da828ba2b440d1
                    54fdee2c1ff172000a92
h                   2469303f9a17ad40daf30f363776ebed955621a800ad2a93fbd0ae5a7a8a338d
```

## Pairing (version 3)

How a new device and the hub authenticate each other by a code the shrimp shows and the user
types (ADR 0010, section 3). The byte layouts and the cryptography are in `shrimp-link` (module
`pake`) with test vectors; the hub's side is the pairing core (`packages/hub/src/pairing.ts`),
the messages are in `src/pairing.ts`.

**Opening.** The device opens `/device?v=3` and sends frame 1 with mode `0x02` (`NX`). The hub
answers only while a **pairing window** is open (`openshrimp device pair`: five minutes, one
shrimp at a time); otherwise, or while another shrimp holds the window, it closes the socket
without a word and the device asks again a few seconds later ("Looking for a hub"). Frame 2
carries the hub's static link key (encrypted) and the `hub` message. The device then draws a
fresh code and shows it.

**Messages** (JSON inside the channel, binary fields unpadded base64url; only on a pair-mode
link: on a connect link any of them is fatal):

| `t`            | Direction    | Fields                                                                        | Says                                                                                                                            |
| -------------- | ------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `pake-start`   | hub → device | `via` (`code`, `qr` from the phone app, `join` a phone's own), `m` (33 bytes) | the user typed the code (or scanned the QR code): SPAKE2 side A                                                                 |
| `pake-reply`   | device → hub | `m` (33 bytes), `mac` (32 bytes)                                              | side B and the device's confirmation                                                                                            |
| `pake-confirm` | hub → device | `mac` (32 bytes)                                                              | the hub checked the device's mac; the device checks the hub's                                                                   |
| `pake-fail`    | hub → device | none                                                                          | the device's mac did not check out: a wrong code. The hub closes; the device counts it, shows "Wrong code" 2 s, new code (#147) |
| `pair`         | device → hub | `v` (3), `device`, `profile`, `firmware`, `key`, `sig`                        | the identity, only after `pake-confirm` checked out: `sig` over the payload with `openshrimp/device-pairing`                    |
| `paired`       | hub → device | `name`, `fwkey` (optional, 32 bytes)                                          | stored on the hub: pin the hub's id, key and name, close, reconnect with `NK`; `fwkey`: see below                               |

- **One attempt per code:** a code typed runs one PAKE. A wrong one gets `pake-fail`; three per
  window close the window on the hub. The shrimp shows "Wrong code" for about 2 s, then its new
  code (the byline counts the try: "2 of 3"); after three failures in a row it stops and waits
  for a press or a tap ("Pairing paused · Press or tap to retry"). The limits are one guess per
  code and three tries, not the pause (design round 7, #147; it was 10 s).
- **Time:** the device answers each step within 15 s, or the hub ends the attempt (not counted).
  A link that drops or a message out of order ends it too, not counted.
- A good code with a `pair` whose signature does not hold (another `h`, the sign-in separator)
  counts as a failed attempt.
- **`fwkey`** is the hub's firmware key (Ed25519, not the link key), sent once a firmware key
  exists on the hub (it is made when a pairing window opens). The shrimp pins the hub, then asks
  "Trust firmware from <hub>?" on its panel and answers over `NK` (`firmware-trust`, see
  [Firmware updates](#trusting-the-hubs-firmware-key)). A device that does not know the field
  ignores it.

**Migrating a device paired the old way** (#132). A board paired by hand (its key in
`devices.json`, signed in over version 2) has no hub key to pin, so it cannot connect with `NK`.
It keeps speaking version 2 until the hub tells it that a window is open:

- When a window opens, the hub sends `{"t":"pairing","open":true}` to every **signed** device on
  a **version 2** link, and again right after the `welcome` of one that connects while the window
  is open; `{"t":"pairing","open":false}` when it closes. Encrypted devices and unsigned ones get
  nothing. Additive: a device that does not know `pairing` ignores it (the Rust core reads it as
  an unknown message), so released firmware is unaffected.
- The device then leaves version 2 and asks to pair (`NX`, above); the person types its code into
  `openshrimp device pair`, and a key that was paired before keeps its name. After `paired` it
  pins the hub and connects with `NK` only.
- Nothing secret: the message says only what a pair-mode connection would find out. A forged one
  on the clear-text link can only make the device ask a hub to pair, which still needs the code
  typed on the hub.

**The construction** (the PAKE seam: SPAKE2 through RustCrypto's `spake2 =0.4.0` on its
`Ed25519Group`, the python-spake2 / Magic Wormhole variant (not RFC 9382's transcript), measured
on the board by spike #110: 87 ms, 6.5 KB of stack; CPace stays the fallback behind the same
seam):

- After `NX`, the hub is SPAKE2 side A, the device side B.
- **Password:** ASCII `code:` · six ASCII digits, ASCII `qr:` · the QR code's 16 bytes, or
  ASCII `join:` · a phone's 16-byte enrolment secret (ADR 0014: the hub drew it, the phone
  brings it; only on `/device?v=3&join`, the phone's own window).
- **Identities:** ASCII `openshrimp/pair/hub` · `h` (A), ASCII `openshrimp/pair/device` · `h` (B).
- Each side sends one 33-byte message (a side byte, `A` or `B`, and a point) and gets `K` (32
  bytes).
- **Confirmation:** `Kh ‖ Kd` = HKDF-SHA256(salt `h`, IKM `K`, info ASCII
  `openshrimp/pair-confirm`, 64 bytes). The device's mac is HMAC-SHA256(`Kd`, ASCII `device` ·
  `h`), sent with its SPAKE2 message; the hub checks it in constant time, then answers with
  HMAC-SHA256(`Kh`, ASCII `hub` · `h`), which the device checks. Only then does the device send
  its identity: `pair`, signed over the payload above with the separator
  `openshrimp/device-pairing`.
- **The code** is drawn by the device, uniform over 000000 to 999999 (rejection sampling on
  32-bit draws), new for every pair-mode connection, shown as `ddd ddd`.

**The pairing address** (#147, `shrimp_link::address`): what the QR code next to the digits
carries, for the phone app's flow (ADR 0010; the hub's side is built, ADR 0014: the phone sends
it in `pair-submit`, below; `parsePairingAddress` reads it):

```text
openshrimp:pair?v=1&k=<the device's Ed25519 public key, 43 characters>&s=<the QR secret, 22 characters>
```

Both unpadded base64url, exactly in this order and nothing else: 90 ASCII characters, a QR code
of version 6 at level M in byte mode (41 modules; the device draws 3 units, 6 px, a module).
The QR secret is 16 bytes from the system's randomness, new for every pair-mode connection like
the code; scanned, it is the PAKE's password (`qr:` · the 16 bytes) and `pake-start` says
`via: "qr"`. The device answers either kind. Vector (the vectors' device key, the secret
`000102…0f`):

```text
openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw
```

**Test vectors** (the `NX` session above; the scalars are drawn from fixed bytes):

```
h (NX, above)       2469303f9a17ad40daf30f363776ebed955621a800ad2a93fbd0ae5a7a8a338d
code                481516   (password: "code:481516")
hub's scalar bytes  60 61 62 … 9f    (64 bytes, read little-endian, reduced mod ℓ)
device's scalar     a0 a1 a2 … df
pake-start m        4131e067625ec15b05dd9b44616d1e1a3a5cb0fc0a901afd89db2cb3b2f2d2b7
                    71
pake-reply m        425b40480e2bfc96309eadb50a9c9d68f67746183549d4a9a7de9bfd3e8e2383
                    c8
K                   b688d26ea5bb59b011c3452c1af87e913d16724faac933dcc1fb014134b143f5
Kh                  5ef13a6b107f0a01af4594316eea956ab5506e115f608d2bd13f33ea21740ead
Kd                  eb9273e8120df02bb5ac381104e28817d865c68b555f0efbc5a2893a4a2a3781
pake-reply mac      bcdd9713c91b38c2f67f5a9a26d573f0b1f270910fdefb4dad3ce036afc024b6
pake-confirm mac    b789f90d7946057ec5e33de40616dd6e3d1ff7f8730f146b80d57c485b911d53
pair payload        6f70656e736872696d702f6465766963652d70616972696e670000000003a0a1
                    a2a3a4a5a6a7a8a9aaabacadaeaf2469303f9a17ad40daf30f363776ebed9556
                    21a800ad2a93fbd0ae5a7a8a338dd75a980182b10ab7d54bfed3c964073a0ee1
                    72f3daa62325af021a68f707511a
pair signature      f01ec3a10e210a3cc07c9cb0193e50ad3d2f11bc9ab3813e5a382d6820e14fa8
                    8357deb70a6026e7a5f4ea5455615beec4c2b5214c4705060a9f68b859c5db02
```

## Firmware updates (version 3, the lifeline)

A shrimp's firmware is updated over the air inside the encrypted link
([ADR 0015](../../docs/adr/0015-firmware-updates-over-the-air.md); `update.ts`). The hub never
offers an update on a version 2 link, and answers an `update-state` there with `invalid`.

| `t` / frame     | Direction    | Says                                                                                                                                                                                                                                               |
| --------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update`        | hub → device | `id` (1 to 2³²−1), `manifest` (the signed 256-byte manifest, base64url), `origin` (`owner`, `approved` or `auto`: who asked, in the hub's word)                                                                                                    |
| `update-state`  | device → hub | `state`: `pull` (`offset`, `credit`: the hub sends at most 8), `verifying`, `done`, `refused` / `failed` (`reason`); after the restart `proven` or `rolled-back` (`id` when kept, `order` and `image`: the image tried, its SHA-256 hex; `reason`) |
| `update-cancel` | hub → device | `id`: the offer is withdrawn; the device gives up what it wrote                                                                                                                                                                                    |
| (binary)        | hub → device | an image chunk: kind `0x02`, the offer's `id` (u32 LE), the `offset` (u32 LE), then up to 4096 bytes of the image                                                                                                                                  |

- **The manifest carries the trust**, not the link: the device checks its Ed25519 signature
  against the keys it trusts (the release keys, its own hub's firmware key) **before it writes a
  byte**, and the image's SHA-256 against it **before the slot can boot**. Its byte layout is
  [`crates/shrimp-manifest`](../../crates/shrimp-manifest/README.md)'s.
- **The device pulls:** it asks for 8 chunks from the first byte it does not have, and again
  after every 4 written, so at most 32 KB wait in its memory. The hub sends only what a `pull`
  asked for, each chunk at most once per connection, every chunk 4096 bytes but the last. The
  link keeps order, so a chunk past the first byte missing means the device dropped one: the
  transfer ends `failed` (`gap`), and the hub offers again (the device starts at 0).
- **Memory:** before it accepts an offer the device reserves the buffers for the frames in flight
  (the window, one being received, one being written); short of it, the offer is refused
  `memory` before anything is written. Should a frame still find no memory mid-transfer, the
  transfer ends `failed` (`memory`) and the device closes the link (the lost frame broke the
  link's nonces); the hub offers again from byte 0 once it is back, like `gap`. A device never
  aborts for want of memory on the update path; the image that runs keeps running.
- **A dropped link** (the same boot): the hub offers again with the same `id` and manifest, and
  the device continues where it stopped. **A restart:** the device starts again at 0.
- **A hub that went away** never leaves a device `busy`: after the link dropped, another offer
  from its own hub takes the old one's place, and a transfer that hears nothing for 10 minutes
  ends (`idle`). A cancel the hub could not deliver goes out when the device is back.
- **A lost `done`:** the device flushes `done` before it restarts; a hub that saw `verifying`
  and then the device back waits for `proven` or `rolled-back` instead of offering again.
- **After `done`** the device restarts into the new image, which must prove itself within two
  minutes (a frame drawn, 60 s up, a full `welcome` from its own hub over `NK`); then it says
  `proven`, or the slot before runs and says `rolled-back` (`timeout`, or `reset` when it
  restarted before the proof).
- **Reasons** (`UPDATE_REASONS`, the names of `shrimp_core::update::Reason`): `busy`, `pending`
  (what runs has not proved itself yet), `same`, `size`, `battery` (not on USB and at 50 % or
  below), `slot` (no second slot: a USB flash first), `header`, `manifest`, `signature`, `board`,
  `chip`, `layout`, `floor`, `replaces`, `downgrade` and `sideways` (only by the owner's command),
  `approval` (needs a Yes on the panel, not built yet), `write`, `hash`, `image`, `cancelled`,
  `timeout`, `reset`, `gap` (a chunk went missing), `idle` (nothing came for 10 minutes),
  `memory` (added after the board run of #191: no memory for the transfer's frame buffers; a hub
  that does not know it shows it as said, `it said "memory"`).

### Trusting the hub's firmware key

A shrimp installs firmware its release keys sign, and firmware its **own hub's firmware key**
signs once a person said Yes to that key on its panel (ADR 0015, section 2; `update.ts`,
`shrimp_core::update::trust`). The hub offers the key in `paired` (`fwkey`, above) and, for a
shrimp paired before the key existed or after the hub's key changed, in `firmware-key`, which the
owner starts (`openshrimp device trust-firmware <name>`).

| `t`              | Direction    | Says                                                                                                                                                                                                                                              |
| ---------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `firmware-key`   | hub → device | `key` (32 bytes, base64url): "trust this key for firmware?"                                                                                                                                                                                       |
| `firmware-trust` | device → hub | `key` (the key it is about), `state`: `asking` (the question is on screen), `trusted` (kept, or kept already), `declined` (No, or left), `busy` (another key is being asked), `declined-earlier` (a No this boot holds: not asked, nothing shown) |

- **Only from the pinned hub, only over `NK`:** a `firmware-key` on version 2, during pairing, or
  with no hub pinned does nothing (no answer). The hub reads `firmware-trust` from a paired device
  on the encrypted link only, and only about the key it last offered that device, once: an
  answer that comes after the hub stopped waiting still counts (a late `asking` opens the ask
  again, a late `trusted` is recorded); anything else (unasked, another key, a repeat after the
  answer) is logged and ignored.
- **Only a press begun on the question answers:** there is no hub message that says Yes. The
  question is a full-screen OS question, "Trust firmware key 5bb8 534e from <hub>?" (the key's
  short fingerprint: the first 4 bytes of its key id, which the CLI prints too; a hub name that
  has a character outside plain ASCII letters, digits, space and dash or reads like the
  project's releases shows as "your hub"), No and Yes under the side buttons. Yes is the right
  button's whole hold (a tap never says Yes); No is the left hold, a tap on No, the middle hold
  or a flick up. The device opens it only while no button is down and no finger is on the glass,
  and a press or a touch that began before its frame was on a lit screen (plus 500 ms) neither
  answers nor leaves it; a second button during a hold ends that hold with no answer. Closed any
  other way (the screen going off) it is not answered and shows again. It does not time out on
  the device.
- **A No holds for the boot:** after a No, the device does not ask that hub again, whatever key
  it offers, until it restarts or pairs again; it answers `declined-earlier` and shows nothing.
  A hub restart or a new link does not reset it; a restart of the device does (a hub can cause
  one per install of release firmware). After a No to a new key the device still trusts the
  earlier one.
- **A key already kept** is answered `trusted` with no question. **Another key** for a hub that
  has one kept asks again ("Trust the new firmware key … from <hub>?"); the old key stays until
  that Yes.
- **The key goes with the binding:** "Forget hub" and `not-paired` drop it, and writing a pin
  (pairing) drops any key left behind first.
- **The hub's side:** it stops waiting after 10 minutes; a shrimp that says nothing at all within
  15 s has firmware too old to know `firmware-key` (`hello` cannot say so: its schema is strict),
  and the owner is told so. Hub-signed firmware (`device update <name> <image>`) is refused on
  the hub, in words, until the device trusts the key; release-signed firmware needs no Yes.
- **Tied to the device:** the core records one exchange (`crates/shrimp-core/src/update/
trust-exchange.json`); the hub's test double and the simulator play it and must end every step
  as the core did.

These two messages are in the frozen lifeline set (below): a hub that moved, or made a new
firmware key, must still be able to ask a shrimp on the lifeline to trust it, or going back to
the hub's own firmware would need a release.

**These are the lifeline messages: they must stay stable** (ADR 0015, section 5). A shrimp the
hub refuses for everything else (another protocol version) must still be updatable through
them, so they change only additively, never in meaning; `fw-v1` stays the manifest's format.
**The additive rule, for every reader of them:** a field it does not know is ignored; a `state`
or `reason` it does not know is kept as text (the hub shows the reason as the device said it and
ignores the state); an `origin` it does not know counts as `auto` (never more), and the offer is
answered; a number larger than it handles is clamped (`credit`). A writer never removes or
renames a field or a name, and never changes what one means.

### Versions and the lifeline

ADR 0015, section 5; epic #174's task 5; `src/lifeline.ts`, `crates/shrimp-core/src/update/lifeline.rs`.

- **Two versions.** The link (`NK`/`NX`, frame 1's version byte, the signed payload, the chunk
  frame) is version 3 and frozen. The **messages** inside have their own version,
  `PROTOCOL_VERSION` (N, 3 now). On the encrypted link the hub serves N and N−1
  (`OLDEST_FULL_VERSION`) **fully**. The clear-text version 2 link is unchanged (exact version,
  else a fatal `version`).
- **Saying the version.** The hub's `hub` message (frame 2) carries its N before any `hello`.
  The device says the hub's version in `hello.v` when that is its own N−1 (it speaks it too), and
  its own N otherwise (the core's `hello_version`).
- **`hello` carries the running image** (`image`: SHA-256 hex, `order`: its order), only to a hub
  whose `hub` message said `lifeline`. That is the additive way: an older hub reads `hello`
  strictly (unknown fields are refused, on main before this and on the deployed hub alike), and
  it never sends `lifeline`, so it never gets the fields. A hub that reads them keeps them as
  what the shrimp runs, and `device list` shows "OpenShrimp 0.3.0 · firmware 5c25cc2".
- **The lifeline.** A `hello` whose `v` the hub does not serve fully is read by its frozen head
  only (`HelloHead`: `t`, `v`, `device`, `firmware`, `key`, `sig`, `image`, `order`; nothing
  else is required). The sign-in is checked as ever (signature, then paired). The hub then answers:
  - a **non-fatal** `error` `version`, the way out in words: for a newer shrimp, update the hub
    or take the hub's firmware on the shrimp; for an older one, `openshrimp device update`;
  - and `lifeline`;
  - and never `welcome`. So an image that runs there never proves itself and goes back by itself.

  The link stays open. From the shrimp only `update-state`, `update-request` and `firmware-trust`
  are read; anything else, binary frames too, gets the same non-fatal `version` error. From the
  hub only `update`, `update-cancel`, image chunks and `firmware-key` travel. A shrimp on the
  lifeline is not online for the hub's screens: the phone app shows it as "connected for updates
  only" (`ShrimpItem.updatesOnly`), and no ask or hand-over goes to it.

- **Who may ask for the hub's firmware.** The owner's Yes to going back exists only on the
  lifeline of a shrimp newer than its hub, so the hub takes `update-request` only there, from a
  paired shrimp. Every refusal reaches the shrimp in a few words, as a **non-fatal `error`
  `update`** (at most 24 plain characters are shown: one line), and the shrimp's screen says them: from a
  shrimp it serves fully or one older than it, an image it does not have, an update under way,
  a request within 10 s of the last (`REQUEST_MS`), an image signed by the hub's key that the
  shrimp does not trust, a simulator (`firmware` starting with `lab`) unless the hub runs with
  `--dev`. The cheap checks come first: the image is read and hashed only after them. "Newer"
  is the shrimp's own claim, so the hub's firmware folder holds secret-free builds only.

- **The hub never offers firmware newer than it understands.** A manifest whose `protocol` is
  above its N (or below N−1) is refused in words: update the hub first.

| `t`              | Direction    | Says                                                                                                                                                                                                                      |
| ---------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lifeline`       | hub → device | `v` (the hub's N), `oldest` (its N−1), `hub` (its release), `firmware` (≤ 8: `board`, `version`, `order`, `image` SHA-256 hex: the hub's own images, `<data dir>/firmware/`, only those this shrimp will take; see below) |
| `update-request` | device → hub | `image`: the hub's image the owner said Yes to on the panel; the hub offers it as the owner's command (`origin` `owner`)                                                                                                  |

- **What `lifeline.firmware` lists**: nothing to a shrimp that is not newer than the hub or not
  paired; otherwise one image per board, and an image signed by the hub's firmware key only when
  the shrimp trusts that key as the hub knows it (`firmware-trust`); release-signed images
  always. When its trust changes on the lifeline, the hub sends `lifeline` again with the new
  list. A list the shrimp would refuse would make its Yes do nothing.
- **On the shrimp: the "Older hub" card** (design round 10's H1): "Older hub · Update your hub ·
  hub 0.2.0 · shrimp 0.3.0", full screen, standing while the hub keeps it on the lifeline. When
  the hub lists an image for this board that is at or above the floor and is not the one
  running, the card has a pill, "Go back", under the right button (below the floor none, and "no
  way back to 0.2.0"); a short right press or a tap on it opens the question in place:
  "Downgrade to 0.2.0?", Cancel and Go back. Cancel and 20 s without a press bring the card back.
  That question matters
  as the trust question does (the core's `Page::matters`). Nothing begun before it appeared plus
  500 ms answers it. Only the right button's whole hold says Yes and sends `update-request`. A
  tap may say Cancel but never Yes (`QUESTION_YES_BY_TAP`, the
  driver's choice, **awaiting the user's**). A second button cancels a hold, and the screen
  going off is no answer. It opens only while no button is down and no finger is on the glass,
  and only when nothing earlier in the core's one order wants the screen: safe mode, an update
  under way, an overlay approval, the trust question, then this one (`shrimp_core::screen::Layer`);
  an approval that arrives while it is up takes the screen, and it comes back unanswered. Every check
  of the offer that follows runs as ever. When the hub turns the Yes down, the screen shows
  again with the hub's words. A shrimp older than its hub says "Older shrimp · Your hub updates
  it", and its hub updates it.
- **The frozen set** (ADR 0015's open point 4, as the ADR recommends; **awaiting the user's
  decision**). These may change only additively:
  - the `hub` message;
  - `hello`'s head;
  - `error`, `lifeline`, `update`, `update-state`, `update-cancel`, `update-request`,
    `firmware-key`, `firmware-trust`;
  - the link's version, the sign-in payload, the chunk frame, and manifest `fw-v1`.

  They live in one place, `LIFELINE_MESSAGES` in `src/lifeline.ts`, and are pinned in
  `lifeline.frozen.json`. `error` is pinned through the hub's own `ErrorMessage`; its list of
  codes may grow (a reader shows a code it does not know as words), never shrink. The file has:
  - the frozen fields of each message;
  - the constants: the link's version, the Noise protocol names and the prologue, the sign-in's
    separator and length with one payload byte for byte, the chunk frame, and the manifest's
    context and lengths;
  - a test vector per message that carries a field from the future.

  These fail when a frozen field, a requirement, a constant or a message disappears:
  `lifeline.test.ts`, the core's `the_frozen_lifeline_reads` and the link's `tests/frozen.rs`.
  Its readers are lenient (`looseObject`).

- **Shared with the device core.** The lab and the hub's test double check their copies of the
  rules against the core's `crates/shrimp-core/src/update/lifeline-vectors.json`: the version
  said in `hello`, versions and words for the screen, the order of the full screens, the way
  back per board, and which update message may go out in which link state (`outgoing`: send,
  hold or drop). They also play the core's recorded `lifeline-exchange.json`: lifeline, the
  guarded question, Yes, `update-request`, the hub's offer and the install, then a refusal in
  words, and a newer `lifeline` that replaces the open screen. To rewrite both after a deliberate change:
  `SHRIMP_LIFELINE_WRITE=1 cargo test -p shrimp-core lifeline`.

**These are the lifeline messages: they must stay stable** (ADR 0015, section 5). A shrimp the
hub keeps on the lifeline must still be updatable through them, so they change only additively,
never in meaning; `fw-v1` stays the manifest's format.
**The additive rule, for every reader of them:**

- a field it does not know is ignored;
- a `state` or `reason` it does not know is kept as text (the hub shows the reason as the device
  said it and ignores the state);
- an `origin` it does not know counts as `auto` (never more), and the offer is answered;
- a number larger than it handles is clamped (`credit`);
- a message type it does not know is ignored, never fatal.

A writer never removes or renames a field or a name, and never changes what one means.

## Releases (`openshrimp/hub-v1`)

How a hub knows a release is ours (epic #227; ADR 0015, section 6; `src/release.ts`). A release
on GitHub carries `release.json` (the index) and `release.json.sig`; the hub finds releases
through GitHub's API, but trusts only an index signed by a key it knows. Its order, never a tag
or GitHub's flags, says which is newer.

- **The signature** (`release.json.sig`, 72 bytes): the signer's key id (8 bytes: the first 8 of
  SHA-256 of the Ed25519 public key, as the firmware manifest's), then Ed25519 (64 bytes) over
  `openshrimp/hub-v1`, a newline (`0x0a`), and the index's exact bytes. The context keeps a
  release signature apart from a firmware manifest's (`openshrimp/fw-v1`) and a device's sign-in.
- **Verified before it is read** (`verifyRelease(bytes, sig, keys)`): the size (at most 64 KB),
  the signature's length, the key id among the keys given, the signature over the bytes as
  downloaded, and only then UTF-8, JSON (a key named twice in one object is refused: readers
  could disagree on which counts) and the schema. There is no canonical JSON: the signer signs
  the file as it is. A small-order key never verifies; a test key (`TEST_KEY_IDS`: the vectors'
  keys, the firmware's TEST key) never verifies unless the caller asks for test keys. Each
  refusal is a sentence (`message`) with a code (`error`): `too-large`, `signature-length`,
  `test-key`, `unknown-key`, `signature`, `format`, `channel`.
- **A key signs for its channels** (`ReleaseKey`: `{public, channels}`): a pre-release key for
  `prerelease` only, a release key for both. An index whose channel its key may not sign for is
  refused (`channel`), so a pre-release key can never make a stable release. And the version
  matches the channel: `stable` has no `-pre.N`, `prerelease` has one.
- **No expiry; replays.** An index carries no expiry, so an old one, replayed (by a mirror, a
  cache, someone between the hub and GitHub), still verifies. It cannot make a hub go back: the
  order decides, and a lower order is never an update. But it can hold updates back, by showing
  an old release as the newest. **A hub's check compares what it finds with the newest index it
  has seen** (kept with its update state), not only with its own order, and says so when a
  source offers less than that.
- **The index** (`ReleaseIndex`, Zod; fields a reader does not know are dropped, a change of
  meaning is a new format):

| Field         | Holds                                                                                                                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`      | `openshrimp/hub-v1`                                                                                                                                                                            |
| `version`     | `x.y.z` or `x.y.z-pre.N` (fits the firmware manifest's 31 bytes)                                                                                                                               |
| `order`       | 1 to 2³²−1: one past the release before, on both channels; what newer and older are decided by                                                                                                 |
| `channel`     | `stable` or `prerelease`: a pre-release index is valid only on a hub on the pre-release channel                                                                                                |
| `commit`      | the commit on main it was built from (40 hex)                                                                                                                                                  |
| `protocol`    | the protocol version its hub and firmware speak                                                                                                                                                |
| `minHubOrder` | the lowest order of a running hub that may update itself to it (0: any)                                                                                                                        |
| `hub`         | `{file, size, sha256}`: the hub's one tarball for every target (at most 128 MB)                                                                                                                |
| `runtime`     | `{bun, targets: {<target>: {url, size, sha256}}}`: Bun's version and its official download per target (`linux-x64`; https, at most 256 MB)                                                     |
| `firmware`    | `{<board>: {file, size, sha256, manifest, firstShipped, order}}`: the image (at most 16 MB), its signed `fw-v1` manifest's file, and the release it first shipped in with that release's order |

**On GitHub** (`RELEASE_REPOSITORY`, and the helpers next to it): a release is tagged
`v<version>` (a pre-release is a GitHub pre-release), and its assets are `release.json`,
`release.json.sig`, the hub's tarball `openshrimp-hub-<version>.tar.gz` (`hubTarballFile`) and
per board `shrimp-firmware-<board>.bin` and `.manifest` (`firmwareFiles`). A hub finds the
newest with one request without an account (`releasesUrl`: the newest 30) and downloads from
`releaseFileUrl` (github.com), which redirects to GitHub's storage: `RELEASE_DOWNLOAD_HOSTS` are
the hosts a download may go to, https only. The metadata only finds a candidate; the index's
version must be the tag's.

File names are plain names (no path): a hub writes them into a folder of its own. Each names a
file of its own (the hub's tarball, every image and manifest: no two alike), and none is
`release.json` or `release.json.sig` (`RELEASE_RESERVED_FILES`). Every download is checked
against its size and SHA-256 while it streams.

## The owner role

The phone app's vocabulary (ADR 0014; `owner.ts`, exported from the package, version
`OWNER_VERSION` = 1), inside the same version 3 link. A phone enrols once and then connects like
a shrimp; the first message of a link decides the role.

**Enrolment.** `openshrimp device invite` prints a link and a code to type that carry a one-time
secret (16 bytes, one use, ten minutes):

```text
<origin>/app/#join=<the secret, base64url>&hub=<the hub id, base64url>
7K2M-9QXD-…-4F     (the same secret: 26 characters of Crockford base32 in groups of four)
```

`parseJoin` reads either (and a bare fragment); `joinLink`, `encodeJoinCode`, `decodeJoinCode`
make and read them. The phone opens `enrolUrl(origin)` (`wss://<name>/device?v=3&join`): pair
mode (`NX`) on the phone's own window, the messages of "Pairing" above with `via: "join"` and the
password `join:` · the secret; its `pair` carries `device: "phone"`, `profile: "phone"` and the
app in `firmware` (the window, not these, makes it a phone). After `paired` it pins the hub's id
and link key.

**Connecting.** `linkUrl(origin)` (`wss://<name>/device?v=3`), `NK` to the pinned key, then:

| Message         | Direction   | Fields                                                                                                                          |
| --------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `owner-hello`   | phone → hub | `v` (3), `owner` (1), `app`, `key`, `sig` over the version 3 sign-in payload with `h` (as a shrimp's `hello`)                   |
| `owner-welcome` | hub → phone | `owner`, `hub {id, name, version}`, `phone {name, fingerprint}`, `now`, `ops` (the requests it knows)                           |
| `owner-error`   | hub → phone | `code`: `not-paired`, `not-a-phone`, `sign-in`, `version`, `invalid`; then the link closes                                      |
| `req`           | phone → hub | `id`, `op`, the op's fields                                                                                                     |
| `res`           | hub → phone | `id`, `ok: true, result` or `ok: false, error {code, message, fix}`                                                             |
| `snapshot`      | hub → phone | `topic`, `data`: after `subscribe` (and again after a reconnect)                                                                |
| `change`        | hub → phone | `topic`; list topics `set` (items), `del` (ids), `order` (ids, when it moved); others `data`                                    |
| `event`         | hub → phone | `event`: `{kind: "sign-in", attempt, connection, ok, text}`, `{kind: "pairing", session, step, …}` or `{kind: "update", event}` |

Only a key whose record is of kind `phone` gets the role; a phone's key is refused in the device
role. Error codes of a request: `unknown` (the hub does not know the op: hide the feature),
`invalid`, `not-found`, `conflict`, `refused`, `timeout`, `unavailable`.

**Topics** (`subscribe {topics}`): `hub`, `shrimps`, `apps`, `connections` (with each tool's
`mode`), `asks`, [`pages`](#sent-pages), `settings`, `updates` (`UpdatesState`: the version the hub runs and how it was
installed, the update settings, what each channel means, the next daily check, the last check
and what it found, one sentence for all of it), and `screen:<shrimp>` (the scene and the
widgets it names, each its spec with its state; only while subscribed). Names and states only: never a secret, a token, a
credential, an address beyond its host, or the brain log.

**Requests:** `answer {ask, value, rev?}` (the first answer counts: `{counted: false, by, value,
label}` when another came first), `set-approval {connection, tool, mode}` (`{before, after}`:
the undo is the same request with `before`), `set-app {app, on}`, `forget-shrimp {shrimp}`,
`networks {shrimp, action}` → the shrimp's `state` with `remoteAvailable` (the [actions](#networks)
above, but `enable` carries no `endpoint`: the hub adds its own tailnet listener's, and
`remoteAvailable` says whether it has one ready; only for a shrimp whose item says `networks: true`;
the error's `message` is `networks: <code>` when the shrimp refused),
`pair-open` → `{session, until}`, `pair-submit {session, proof: {kind: "qr", address} |
{kind: "code", code}}` → `{ok: true, shrimp}` or `{ok: false, reason: "wrong-code", triesLeft}`
/ `"paused"` / `"no-shrimp"` / `"closed"`, `pair-close {session}`, `hand-over {shrimp}`,
`sign-in-start {connection}` → `{attempt, url, site, scopes, expiresAt, redirect}`,
`sign-in-finish {attempt, address}` → `{ok, text}`, `sign-in-cancel {attempt}`,
`set-role {role, provider, model}`, `set-headlines {source?, style?}` → `{source, style, applies}` (`brain.json`'s `agentHeadlineSource` and `agentHeadlineStyle`, #213: only the fields given change, an empty style removes it, at most 300 characters; `applies` is `now`, or `restart` for a hub that started with a broken file; the `settings` topic's `headlines` has the source, the style and each source's words), `updates-check` → `{ok, text}` (at most one check a minute
reaches the internet; within it, the last result), `updates-settings {check?, at?, channel?,
automatic?}` → `{settings, said}` (only the fields given change; `at` is `hh:mm` or null for
the hub's default; `said` is what the change means, in words: the pre-release channel's
sentence, for one), `updates-start {version}` → `{run, text}` (the system update's Yes, for the
version the phone was shown; refused to a phone set to not trusted and while a run holds the
hub or a shrimp), `updates-later {version}` → `{until, text}` (asked again after local
midnight), `updates-cancel` → `{text}`. The `updates` topic's `system` is the system update:
the question, Later, the run (its phase, the hub's step, each shrimp's), whether this hub
can run one, `held` (the newest release, held back because it went back or failed here) and
`rest` (shrimps the last run left behind on the hub's own version: a Yes for exactly that
version updates them); its moments come as `event` `{kind: "update", event: {step, …}}`. Asks are `talk:<id>` (the talk flow's approval) and
`widget:<id>` (an app's or an agent's question on the screen).

**Web Push** (#292, additive: an app hides it when the hub's `ops` lack it): `push-key` →
`{key}` (the hub's VAPID public key, an uncompressed P-256 point, base64url; made the first time
it is asked for), `push-subscribe {endpoint, p256dh, auth, preview, channels?, rev?}` → `{on: true, preview}`
(this phone's subscription, as `PushSubscription.toJSON()` gives it; it replaces the one the
phone had; `preview` controls the text in the notification; refused unless the endpoint is
`https://` on a known push service: Apple's, Google's, Mozilla's, Microsoft's),
`push-unsubscribe {rev?}` → `{on: false}`, `push-test` → `{ok, text}` (one notification now, at most
one every 10 s). The `hub` topic's `push {on, preview, pages?, rev?}` is this phone's state (absent
when the hub can't push). Here `on` means questions. Only a hub that reports a boolean
`pages` accepts `channels` (#337). Send `questions`, `pages` or `both` on subscription and
renewal. Omitting it enables questions and preserves any existing page opt-in. If that
would enable page title previews, the hub refuses with `conflict`. The reply's `on: true`
acknowledges the subscription. Unsubscribe removes both channels.

When present, echo the phone's opaque `rev` (UUID) from **before** the browser work, even
on automatic renewal or unsubscribe. It changes on every subscription edit, removal and
hub restart. A stale revision returns `conflict`. Older phones can omit it. Older hubs
reject extra fields, so omit `rev` when absent from the topic. A hub offering `push-reduce`
accepts `{channels, preview, rev}` → `{preview, rev}` (new revision) to remove a channel or hide previews using
the saved subscription. It refuses to enable anything. A failed save returns `unavailable`
and leaves the previous preferences in effect.

What a push carries (`PushMessage`, encrypted for the phone by RFC 8291):
`{v: 1, kind: "ask", ask, title, body, open?}` (`open`: the ids still open, so the service
worker closes the notifications of questions answered meanwhile), `{v: 1, kind: "test",
title, body}` or `{v: 1, kind: "page", pageId, title, body}`. A page notification uses
general words or a title-only preview. The opaque delivery ID opens `#/sent/<pageId>`.
The reader fetches content through the [owner link](#sent-pages).

**An ask's question as the hub composed it** (#171): `question` is the shrimp's bubble (the
headline, then what the Yes rests on); `headline` is the question alone, the phone's title (a
widget ask's own headline; absent from an older hub, which the app shows as `question`); a
talk approval's labelled argument lines are `detail.fields`. All of it is text, never markup.

**An answer names the ask's revision** (talk ownership × the phone): each ask in `asks` carries
`rev`, the revision the shrimps show it at (the talk state's `rev` for `talk:`, the widget's
`rev` for `widget:`), and `answer {ask, value, rev?}` sends it back. A `rev` that is not the
ask's now is refused with `conflict` ("That changed. Look again.") and the ask stays open. A
Yes **without** `rev` (an app from before it) never approves an outside action: a talk approval
about one is refused with `refused`; an app's connection call shows its card again with the next
revision, which is a new, open ask. The app sends `rev` only when the ask carried one, since an
older hub's strict schema refuses the field. The phone answers what it sees but never owns an
exchange: it holds no microphone, and an exchange's owner stays the shrimp that opened it.

The client is `@openshrimp/owner-client` (Apache-2.0).

### Sent pages

Use owner version 1 inside the encrypted link. Check **every** welcome for all three
requests in `ops` (`OwnerLink.supportsPages`). Their presence also offers the `pages`
topic. An older phone receives no unsolicited page data. On older hubs the client leaves
`pages` out of subscriptions so the other topics continue to work.

`OwnerLink.pages` subscribes while watched. The snapshot is an array of up to 80 summaries,
newest first. Each has a delivery `id` (UUID v4), `title`, hub-supplied `sender`, `sentAt`,
`readAt`, `kept` and `expiresAt`. Times are epoch milliseconds. Unread pages have a null
`readAt`. Unread or kept pages have a null `expiresAt`. The usual `set`, `del` and `order`
changes reach every subscriber. An unavailable inbox sends a replacement snapshot
`{unavailable: true}` and a fresh list on recovery. An empty inbox is `[]`.

| Request                    | Successful result for a present page                                        |
| -------------------------- | --------------------------------------------------------------------------- |
| `page-open {pageId}`       | `{gone: false, summary, page}` with the [authored page](../schema/pages.md) |
| `page-read {pageId}`       | `{gone: false, summary}` with the first read time                           |
| `page-keep {pageId, kept}` | `{gone: false, summary}` with the requested boolean                         |

All three return `{gone: true}` for a missing, expired or replaced delivery, including a
release of Keep that immediately removes it. A storage error returns `unavailable`. Only
request the body on explicit open. Acknowledge after displaying it. Repeated acknowledgements
preserve the first read time. Never substitute a later edition for a missing ID.

The client checks each summary and validates the opened body with `PageSchema`, matching
the title and requested ID. A failed check rejects the result as `invalid`. The client
never queues page requests across a disconnect. Reconnect replaces the list from a fresh
snapshot. Reconcile any open page by ID, clearing its body on removal or revocation.
The client stores summaries in memory and leaves the body with the caller.

The maximum UTF-8 test cases use 96 four-byte characters per title, the longest sender
and 16-digit timestamps. The snapshot takes 47,561 bytes. Replacing all 80 entries
including both ID lists takes 53,816 bytes. A 24 KiB page in its response takes 25,249
bytes. Each fits the 65,518-byte Noise payload limit.

#### Live parts on one open page

Check `OwnerLink.supportsLivePages` on each connection. This requires the three static
operations above **and** `page-watch`, `page-unwatch` and `page-set-row` in the welcome.
Without them use the static body. Neither the summaries nor `page-open` contain live
readings. A watch doesn't mark a page read.

1. Fetch the v1 body with `page-open`. For the open delivery call
   `link.request("page-watch", {pageId})`. The hub returns a complete
   [view](src/live-page.ts) `{pageId, watchId, state}`. Each watch gets a fresh UUID v4
   from the hub, even for the same delivery. Both `page-open` and `page-watch` replace
   any previous watch on this link.
2. Read `link.livePage.get()` and subscribe to `link.livePage` for changes. The hub
   sends `{t:"page-view", view}` with the whole view when it changes, on the owner
   tick or after a request. Each message replaces the previous readings. The client
   validates replies against pending requests, ignores superseded replies and pushes,
   and discards the view on invalid data for this watch.
3. On leaving, send `page-unwatch {pageId, watchId}`. Success echoes those fields.
   If the opening reply times out or fails validation, the client sends a best-effort
   unwatch on that same link with `watchId: {requestId}` naming the opening request.
   Only a UUID can authorise a row edit. The initial reply precedes all view pushes.
   Removal ends the watch automatically. Disconnect, revocation and shutdown clear
   the client's view to null. After reconnect, check the delivery and request a fresh
   watch before enabling edits. The client never queues or retries these requests.

| `state.kind`  | Meaning                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `static`      | The delivery has no bindings. Read the original text.                                                  |
| `gone`        | The delivery is missing, expired or replaced. Clear the body and controls.                             |
| `unavailable` | Storage is unavailable. Clear readings and controls. The watch can recover.                            |
| `live`        | `parts` contains 1–4 distinct Text part IDs in reading order, each with a reading or a missing source. |

Match each `partId` to the fallback Text part. A `list` gives a positive `revision` and
1–8 offered `rows` of `{rowId, text, done}`. A `countdown` gives a `revision`, absolute
`deadline` and `status` (`running`, `completed` or `cancelled`). Count down locally.
Only the hub ends timers. A part with `kind: "unavailable"` has lost its source and
carries only its `partId`. Other readings stay usable. Resource IDs, generations and
hidden rows stay at the hub. Even four full lists fit in one Noise frame.

To check or uncheck an offered row, send
`page-set-row {pageId, watchId, partId, rowId, revision, done}` with the identity
and revision **from the displayed view** and the desired boolean. Success echoes
those fields with the committed revision advanced by one. Wait for the new view.
The hub checks the phone, the last offer on that link and the current binding and
revision before committing. A stale, hidden, mismatched or redundant press gets
`conflict`. Storage failure can return `unavailable`. Never replay a press with
a newer watch or revision.

## The scene

`Scene` (also exported from `@openshrimp/os`, which makes them) lists the panes in stack order,
each with widget id, size class (`full` … `strip`), exact length in design units and surface; one
may be `open` (accordion); an optional `peek` rises over a focused pane; `overflow` counts
widgets with no room; `shelf` counts widgets put away while alive (off screen until they want
you or are brought back, [ADR 0017](../../docs/adr/0017-the-shelf-put-away-and-bring-back.md);
absent at 0; the device draws a small hint while `shelf` or `overflow` is set, and one that does
not know the field ignores it). `clearable` (#255) counts what the control centre's tile "Clear"
takes: the widgets on screen or waiting for room that are not open questions; absent at 0, on
the open shelf and from an older hub, and a device sends `clear` only while it is set. While the shelf is open (#252) the scene shows the widget
`os:shelf` full screen, which the hub defines while it is open and forgets after: an `Entities`
grid with `roster` and `title`, one item `w<seq>` per hidden widget; a `choose` on it with an
item's id brings that widget back. It uses the same [grid patches](#grid-patches) when negotiated. A device keeps
the pointer of a `roster` grid on its item's id. Widget ids starting `os:` are the OS's. In focus with two or more widgets, `dots` (`{at, statuses}`) says
what the one pane hides: the widgets left and right page through, by status, and which one is in
view (the position dots, #81; [ADR 0003](../../docs/adr/0003-device-protocol-and-controller.md),
amendment 2). A device that does not know `dots` ignores it. It lives here so the wire format stays
Apache-2.0 while the policy is FSL.

## Files other languages read

[`generated/`](generated/): `device-message.schema.json` and `hub-message.schema.json`, JSON
Schemas for the two device directions. [`owner-phone-message.schema.json`](generated/owner-phone-message.schema.json)
covers the separate owner sign-in and requests. Run `bun run generate` here to update all
three from Zod. A test checks them against the source.

The firmware manifest's test vectors live with the Rust crate,
[`crates/shrimp-manifest/tests/vectors.json`](../../crates/shrimp-manifest/tests/vectors.json),
and `src/manifest.test.ts` reads them (the byte layout: the crate's
[README](../../crates/shrimp-manifest/README.md)).

[`release-vectors.json`](release-vectors.json): the release index's test vectors, made by
`src/release.test.ts` with `node:crypto` and checked with the package's WebCrypto verifier: two
**test keys** (their seeds are the ASCII text `openshrimp/hub-v1 TEST VECTOR 01` and `… 02`,
public on purpose, so never a release key), a signed index, and the cases that must be refused
(a changed byte, a wrong context, no context, another key, a wrong key id, a cut signature, a
small-order key, a malleated signature (S + L), a pre-release key signing a stable release,
signed bytes that are not an index: another format, a path, a version that does not match the
channel, a key named twice, two entries naming one file, a reserved name). In the vectors key
01 is a pre-release key and key 02 a release key. After a deliberate change of the format:
`OPENSHRIMP_WRITE_VECTORS=1 bun test packages/protocol/src/release.test.ts`.

## TypeScript API

`DeviceMessage`, `HubMessage` and each message's Zod schema; `parseDeviceMessage`,
`parseHubMessage`, `encode`; `PROTOCOL_VERSION` (3) and `PLAIN_PROTOCOL_VERSION` (2); `HubIntro`
and `parseHubIntro` (frame 2's `hub` message); `Scene` and its parts; `jsonSchemas`. The
sign-in (`src/sign-in.ts`, no crypto library): `signInPayload` (with `context` for the pairing
separator; `nonce` is `h` in version 3), `toBase64url`/`fromBase64url`, `formatFingerprint` (of a
SHA-256 digest) and the byte lengths. The link itself (handshakes, sealing, the PAKE) is
`@openshrimp/link`. The hub's verifier and a reference
signing client are in `packages/hub` (`device-auth.ts`, `test-kit.ts`). The update messages
(`src/update.ts`): `UpdateOffer`, `UpdateState`, `UpdateCancel`, `encodeImageChunk` /
`decodeImageChunk`, `UPDATE_ORIGINS`, `UPDATE_STATES`, `UPDATE_REASONS`, `FirmwareKeyOffer`,
`FirmwareTrust`, `FIRMWARE_TRUST_STATES`, `Lifeline`, `LifelineImage`, `UpdateRequest`. Versions
and the lifeline (`src/lifeline.ts`): `HelloHead`, `OLDEST_FULL_VERSION`, `fullySpoken`,
`LINK_VERSION`, `LIFELINE_VERSION`, `LIFELINE_MESSAGES`, `LIFELINE_FROM_DEVICE`,
`lifelineFromDevice`, `frozenSchemas`. The firmware manifest
(`src/manifest.ts`, ADR 0015, no crypto library): `encodeManifest`, `readManifest` (with the
reason bytes are not one), `decodeManifest`, `manifestSignedBytes`, the byte lengths, the board,
layout and chip names; signing and checking it are the hub's (`packages/hub/src/update/manifest.ts`).
The release index (`src/release.ts`): `ReleaseIndex` and its parts, `verifyRelease` (async,
WebCrypto), `ReleaseKey`, `releaseSignedBytes`, `encodeReleaseSignature`, `releaseKeyId`, `duplicateKey`,
`TEST_KEY_IDS`, `RELEASE_RESERVED_FILES`, the
context, the caps and the byte lengths; signing is the release tooling's
(`scripts/release/sign.ts`).
