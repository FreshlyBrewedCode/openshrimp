# 0010: Device pairing flow and link encryption

- Status: **accepted (2026-12-09)**: the user's decisions below (epic
  [#103](https://github.com/FreshlyBrewedCode/openshrimp/issues/103)). The PAKE (SPAKE2 inside the
  Noise channel, section 3) is **measured on the board** (spike
  [#110](https://github.com/FreshlyBrewedCode/openshrimp/issues/110), 2026-12-10) and kept; the
  attempt limits were accepted by the driver. **Amended 2026-12-10** where the build (#121, #125)
  deviated: see [Amendments](#amendments-2026-12-10); setup over USB as built is amendment 34, several
  saved Wi-Fi networks amendment 35 (2026-12-24).
  Builds on [ADR 0009](0009-device-identity-and-pairing.md) (step 1 is built). The link numbers are
  measured on the board in spike [#83](https://github.com/FreshlyBrewedCode/openshrimp/issues/83)
  (2026-12-08), not estimated.

## Decided (the user, 2026-12-09)

1. **Noise, not TLS.** `snow`, `NX` to pair and `NK` to connect, 25519 + ChaChaPoly + SHA-256. One
   Rust implementation for the board and, as WebAssembly, for the hub and the browser.
2. **The vision is pairing through the PWA by scanning a QR code the shrimp shows.** The fallback
   is a **six-digit code the shrimp shows and the user types** into the PWA or the CLI (passkey
   entry). Nobody compares and confirms a code on two screens. Until the PWA exists: the CLI with
   the typed code.
3. **The pairing window.** A shrimp may ask to pair only while a window is open: five minutes,
   opened on the hub, one shrimp at a time. Otherwise unknown devices are refused silently.
4. **The simulator pairs like a board.** An unsigned simulator gets in only with a development
   flag.
5. **Wi-Fi setup over USB now, Bluetooth later, no access point.**
6. **One pairing core with pluggable flows and transports:** the CLI typed code and the PWA QR
   now; Web Serial setup, Web Bluetooth and a native app are ideas, not decided.
7. **Several shrimps on one hub is a must** (a board plus the simulator). Moving a shrimp to
   another hub is: disconnect, then pair again.
8. **The pairing moment belongs to the splash screen** and gets its own design round later.

## Proposed (needs the spike or the user's confirmation)

Each with the recommendation.

1. **How the typed code authenticates the handshake: SPAKE2 inside the Noise `NX` channel,**
   _(measured: spike #110 confirmed it on the C6; numbers in the amendments below)_
   bound to the handshake hash, with key confirmation (section 3). Through RustCrypto's `spake2`
   crate, pinned `=0.4.0`. It is a standard construction (a balanced PAKE, the way Magic Wormhole
   uses short codes), it gives an active attacker exactly one guess per attempt, and a passive
   one nothing. The spike "SPAKE2 on the C6" (section 3) measures it on the board before the
   pairing tasks start.
2. **Attempt limits** _(accepted by the driver, built in #125)_: a fresh code for every attempt, one attempt per code, at most three failed
   attempts per window on the hub and three per button press on the shrimp. That is at most
   3 × 10⁻⁶ for an attacker per window you open.
3. **The PWA flows wait for a confidential PWA ↔ hub link.** A code or QR secret typed or scanned
   on a phone travels to the hub. On plain HTTP over the LAN a passive listener would read it and
   win the attempt. The CLI is not affected: it talks to the hub over loopback.

## Amendments (2026-12-10)

What the build ([#121](https://github.com/FreshlyBrewedCode/openshrimp/issues/121), PR #124;
[#125](https://github.com/FreshlyBrewedCode/openshrimp/issues/125);
[#132](https://github.com/FreshlyBrewedCode/openshrimp/issues/132);
[#147](https://github.com/FreshlyBrewedCode/openshrimp/issues/147), the pairing moment of
design round 7) and spike #110 changed. The
sections below keep the original text; where they disagree, this list wins.

**From spike #110 (SPAKE2 on the C6).**

- **Measured, and kept:** the shrimp's side of one exchange takes 87 ms (89 ms over the LAN inside
  `NX`); with `NX` (69 ms) and the signature over `h` (26 ms) a pairing costs the device about
  185 ms of CPU (197 ms wall). 6.5 KB of stack for the PAKE, 8.8 KB for the whole session (it fits
  the 12 KB link thread with 3.5 KB to spare, so no new task); under 0.4 KB of heap; +40.6 KB of
  flash, session code included. The hub's side takes 1.1 ms in WebAssembly under Bun.
- **The exact construction** is the python-spake2 / Magic Wormhole variant that `spake2 =0.4.0`
  ports, not RFC 9382: its own M and N, the password scalar from HKDF-SHA256 (info `SPAKE2 pw`,
  48 bytes mod ℓ), the key `SHA-256(SHA-256(pw) ‖ SHA-256(idA) ‖ SHA-256(idB) ‖ X ‖ Y ‖ K)`, and
  33-byte messages (a side byte `A`/`B` and a point). python-spake2 0.9 reproduces it byte for byte
  (2 of 2 pairings against the board). Our HKDF + HMAC confirmation takes the place of RFC 9382's
  KcA/KcB; RFC 9382 stays the background reference.
- **Wire sizes:** `pake-start` 33 bytes, `pake-reply` 33 bytes and a 32-byte mac, `pake-confirm` a
  32-byte mac (base64url in the JSON messages).
- **`pake-fail`** (hub → device, new): sent before the hub closes when the device's mac did not
  check out, so a device tells "wrong code" (show "Pairing failed", count the attempt, pause 10 s)
  from a dropped link.
- **CPace** stays the documented fallback: 55 ms, 5.8 KB of stack, but +53.7 KB of flash, and
  `pake-cpace` 0.1.7 follows an old draft with no second implementation; a fallback should use an
  implementation of the current CFRG draft.
- `spake2` shares `curve25519-dalek` 4 and `sha2` 0.10 with `ed25519-dalek` (no third copy); the
  WebAssembly side needs `getrandom` 0.2 with `js` through `rand_core` 0.6, next to 0.4's `wasm_js`.

**From the link crate (#121, PR #124).**

1. The device asks for version 3 in the URL (`/device?v=3`); plain `/device` stays version 2 byte
   for byte, and an older hub's text `challenge` reads as "Hub too old".
2. Version 2 stays served on both listeners (counted "not encrypted") until the firmware task, so
   the desk board's released firmware keeps working; refusing it later is a small change.
3. Every transport message starts with a kind byte (`0x01` JSON, `0x02` binary, others ignored),
   so voice's audio frames (#119) travel inside the channel as version 2's binary frames do.
4. `hub.json` gets no `linkKey` and no `name`: the public key is derived from `hub-link.key`, and
   the `hub` message's name is `"OpenShrimp hub"` (a `serve` option) until `hub name` exists.
5. On loopback a signed but unpaired version 3 key got in, as the unsigned simulator did; since
   #125 only under `serve --dev`.
6. `GET /link-key` (a development path) gave the simulator the hub's key before pairing existed;
   since #125 it carries the key only under `--dev` (otherwise `{v: 3, dev: false}`).
7. A text frame on `?v=3` is closed silently instead of answered with a clear-text `error`.
8. The PAKE's vectors come from the crate, checked against python-spake2 (now also by #110).
9. No `snow` resolver over dalek 4: the firmware carries two copies of `curve25519-dalek` and
   `sha2` until that alignment is done.
10. `PROTOCOL_VERSION` is 3 and `PLAIN_PROTOCOL_VERSION` 2; the `hub` message is `HubIntro`, frame
    2's payload, outside the `HubMessage` union.

**From the pairing core and the CLI flow (#125).**

11. The pairing messages (`pake-*`, `pair`, `paired`) are their own unions (`PairHubMessage`,
    `PairDeviceMessage`), read only by the pairing session; on a connect link any of them is
    fatal (`error invalid`). `pair-failed` is not an error code: `pake-fail` says it.
12. The CLI reaches the hub with the hub's **local key** (`<data dir>/brain/say.key`, the one
    `openshrimp say` uses) on a loopback name, not a new owner credential in the config dir: one
    local credential, already 0600 and rewritten at every start.
13. **The seams, settled:** a flow is `secret(pending, signal)`, `name(device, signal)` and
    `report(event)`; `name` resolves once the flow has stored the device (the CLI writes
    `devices.json`, its single writer) and the core checks the store before it sends `paired`. A
    transport runs `NX` through `shrimp-link` itself and hands the core an encrypted channel (send a
    JSON message, close, `h`), not raw frames.
14. **Stored devices:** `devices.json` keeps `version: 1` and its records; a device paired by a
    flow gets optional fields an earlier hub skips (`via`, `pairedAt`, `device`, `profile`,
    `firmware`); a device paired by hand keeps exactly its old record (no `via: "hand"`). A
    rollback reads the file (tested with the earlier schema).
15. **Limits as built:** a window of 5 min, one session, three wrong codes close it; a session's
    device has 15 s to answer each step; a link that drops (or answers out of order) ends the
    attempt without counting it; a good code with a bad `pair` signature counts as a failure.
    The window also closes when the CLI has not polled for 30 s (it died) and on Ctrl-C.
16. **mDNS is not built.** Bun has none, a JavaScript responder would bind UDP 5353 next to Avahi,
    and this task opens no ports; the hub stays at the configured address (what the desk board
    uses), and advertising moves to the firmware task with the browse.
17. Not built yet: `device pair`'s question "Let shrimps on your network reach this hub?" (`--lan`
    stays the way), `device setup`, `hub` / `hub name`, `unpair` from the device. The name
    proposed is `shrimp` for a board and `simulator` for the lab's, then `-2`, `-3`.
18. **`serve --dev`** admits an unsigned version 2 device and an unpaired version 3 key on
    loopback and serves `/link-key`; `bun run demo` passes it. Without it the simulator pairs. A
    tool on the hub's machine that shows the local key (`openshrimp voice say`) connects unsigned
    without `--dev`.
19. **Watching needs pairing too:** an unpaired page sees only the pairing screen, on loopback and
    behind `--allow-host` alike (the scene can hold private content). Under `--dev` it watches.
20. **The simulator** keeps its pins per hub URL in `localStorage` (seed and pins: one pairing
    per browser profile; cleared storage pairs again and `device list` marks the stale
    simulator), closes its link on `pagehide`, asks every 2 s while no window is open (every 6 s
    after a minute), and draws its pairing screens itself (the board's come with the firmware
    task and the splash-screen round). Pair-mode refusals outside a window get their own log
    throttle: one line, then a summary a minute.

**From the firmware (#132).**

21. **The desk board migrates by a notice, not by probing.** A board with no pinned hub keeps
    version 2. The hub tells signed version 2 devices that a window opened
    (`{"t":"pairing","open":true}`, also after a `welcome` while it is open; additive), and only
    then does the board ask to pair (`NX`, five asks 2 s apart; none answered: back to version 2,
    notices ignored for 20 s). Probing pair mode next to a live version 2 link would cost a
    second socket and a key pair every few seconds on the daily device. A forged notice on the
    clear-text link can only make the board ask a hub to pair, which still needs the code typed
    there.
22. **No pin, version 2 refused:** the board looks for a window (every 2 s, 6 s after a minute)
    and tries version 2 again every tenth ask, so a key added by hand still gets in.
23. **Pinned: `NK` only, never clear text.** The hub closing before frame 2, a frame 2 that does
    not verify or names another hub id: "Can't verify" (the hub's name above it), every 2 s. Clear
    text on `?v=3`: "Hub too old", every 5 s. **The way back is forgetting the hub**: the serial
    `forget-hub` or KEY held 3 s at boot (both back to version 2). "Forget hub" in the control
    centre waits for design round 7. `not-paired` over a verified `NK` link unpins and looks.
24. **Three wrong codes in a row:** a board that has version 2 goes back to it (notices ignored
    for a minute); one that was looking stops until a press.
25. **NVS:** `h0_id`, `h0_key`, `h0_name` only (no `h0_addr`, `h0_fixed` while mDNS is not
    built); `h0_id` is written last and removed first. `seed`, `hub_id`, `settings` are never
    rewritten, so firmware from before #132 still boots and connects the old way.
26. **Screens** (plain until design round 7): the code as a Value widget (`481 516`, the hub's
    name in the byline, "type it on your hub"); "Not paired · on the hub: device pair" for
    looking (the fingerprint in the byline); "Can't verify" and "Hub too old" short enough to keep
    the line that says what to do. The serial `pair-code` prints the code only while it is on
    screen (for setup at the cable).
27. **The audio settle** drops 8 blocks after a fresh start (160 ms), not 15.

**From the splash and the pairing moment (#147, design round 7).**

28. **A wrong code shows for about 2 s, not 10** (the user: "Why do we wait 10s in between, it
    seems quite long."): "Wrong code" with the cross badge and "A new code follows" ("That was
    the third"), then the new code at once, its byline counting the try ("2 of 3"). The board's
    plan (`FAILURE_PAUSE_MS`, `shrimp_core::splash::WRONG_MS`) and the simulator's client
    (`failurePauseMs`) wait 2 s; the hub never enforced a pause. **The security is unchanged:**
    it rests on one guess per code (a fresh code per pair-mode connection, one PAKE per typed
    code) and the stop after three (the hub closes the window, the shrimp waits for a press or
    a tap: "Pairing paused · Press or tap to retry"), not on the time between guesses. A wrong
    code still costs the person a new pairing connection, which the hub limits to one session
    per window.
29. **The pairing address is fixed** (section 4's proposal, now built: `shrimp_link::address`,
    a test vector in the crate, the WebAssembly build and the protocol README):
    `openshrimp:pair?v=1&k=<device key>&s=<QR secret>`, the Ed25519 public key (32 bytes) and a
    16-byte secret, both unpadded base64url, in exactly this order: 90 characters, a QR code of
    version 6 at level M (41 modules) in byte mode. The device draws the secret per pair-mode
    connection, like the code, and answers `pake-start` with `via: "qr"` with it as the
    password (`qr:` · 16 bytes); the hub's side of the scan comes with the phone app (ADR 0014),
    so today the typed six digits are the way, and the screen says so by showing them. Encoded
    on the device by Nayuki's QR Code generator (`qrcodegen-no-heap =1.8.1`, MIT, no heap) and in
    the simulator by `uqr` (the same generator in TypeScript): the same modules, tested.
30. **The screens** are design round 7's (`R7Build`), replacing amendment 26's plain ones: the
    title card on orange ("Ready to pair", `openshrimp device pair`) while it waits for a window;
    P2, the QR code in a white pane of 148 over the six digits at 40 in a black one, the hub's
    name in the byline (a tap or the middle button shows the code alone, 164 units); "Checking
    the code"; the celebration (confetti, a check, "Paired · with <hub>", 3 s, **no shrimp**),
    then the overlay's shrimp rises over it, dimmed, and says "Here I am." (4 s), sinks, and the
    hub's first pane grows over it. "Can't verify the hub" keeps no button that pairs again: the
    way out is "This shrimp" (the middle button or a tap), **Forget**, and the OS's own question
    "Forget <hub>?".
31. **"Forget" in the control centre** (amendment 23's "waits for design round 7"): behind the
    hub tile, on "This shrimp" (Back and Forget, answered like an ask: a tap, or a hold of left or
    right), then the confirm. It does what the serial `forget-hub` does (the pinned hub's
    `h0_*` keys and the version 2 binding go, the device key stays) and never touches the hub's
    side (`device remove` there). On a shrimp that is not paired the second button is **Pair**:
    it looks for a window, as the press after three wrong codes does.
32. **`welcome` names the device** (`name`, optional, additive): the name in the hub's device
    list, for the control centre's corner and "This shrimp". An older hub sends none, an older
    device ignores it.

**After the review of #146 and #148 (the hub's side of Forget).**

33. **A key paired by code has no clear-text way in.** Amendment 23 keeps a pinned board off
    version 2, but the hub still let the same key sign in over version 2, so a board after
    Forget (or anything holding its key) got an unencrypted session: a downgrade path. Now a
    record **paired by a flow** (it has `via`; `device list` says "paired by code … encrypted
    link only") is refused on version 2, on loopback and the LAN listener, with exactly the
    `not-paired` an unknown key gets, and one log line per connection
    (`desk: paired for the encrypted link; the old link is refused`). A record added by hand
    (`device add`, no `via`: "old link allowed") keeps version 2 as before. Nothing new is
    stored: the rule reads `via`, so `devices.json` is unchanged and an earlier hub (which
    still lets the key in over version 2) reads it. **What the person sees:** after Forget the
    board shows "Ready to pair" (amendment 22: version 2 refused, it looks) and pairs again by
    code (`device pair`); the hub knows the key and keeps its name ("paired again").
    **No escape hatch:** a board rolled back to firmware without the encrypted link
    (`0.1.0+2b708e1` and older speak only version 2) gets in again after `device remove <name>`
    and `device add <name> <key>` on the hub, which makes it a hand-added record; no flag needed.

**From the phone's side of the PWA flows (#156, ADR 0014).**

- **The hub's side of the QR path and of the code typed on the phone is built:** the phone (the
  owner role, ADR 0014) opens the shrimps' window (`pair-open`) and relays the scanned pairing
  address or the typed six digits (`pair-submit`); a flow of its own (`OwnerPairFlow`) hands
  them to the core, and **the hub writes `devices.json` for this flow** (under the file's lock,
  which the CLI takes too), naming the shrimp `shrimp`, `shrimp-2`, … (a key paired before keeps
  its name). The QR path checks that the key in `pair` is the one the QR code named.
- **A third password in the PAKE seam:** `join:` · 16 bytes, a phone's enrolment secret drawn by
  the hub (`openshrimp device invite`). It runs only on the phone's own window (a second core, reached by
  `/device?v=3&join`), so a shrimp asking to pair never meets it, and the reverse.

**Setup over USB, as built (section 4; part of #103).**

34. **What was built.** The Wi-Fi network, its password and the hub's URL are one NVS record
    (namespace `shrimp`, key `setup`: a version byte and three length-prefixed values, written
    whole, so a power cut leaves the old record or the new one), not the keys `wifi_ssid` and
    `wifi_pass` section 5 proposed. Setup never writes or removes another key (`seed`, `hub_id`,
    `settings`, `h0_*`). The rules are host-tested in `shrimp_core::setup`; the firmware carries
    them out (`setup.rs`, `net.rs`, `console.rs`); the CLI is `openshrimp device setup`
    (`device-setup.ts`, `serial.ts`). The firmware builds with no secrets by default; CI's dummy
    values are no longer needed.
    - **The migration, not a removal:** the build-time values stay supported. A firmware built
      with them writes them into the record on the first boot that finds none; from then on the
      record wins, so the desk board takes its values from one private build and every build
      after it can be secret-free. A record of another version is never overwritten by a build's
      values; a failed write uses them for that boot only.
    - **The serial lines** differ from section 4's sketch: one atomic `setup ssid=<hex>
pass=<hex> hub=<hex> crc=<crc32>` (not `wifi …` then `hub …`), so the network and the hub
      change together or not at all; `hub=` alone changes the address (the hub moved). The
      CRC-32 over the rest of the line refuses a line cut short or run together with a half-typed
      one (the CLI sends a newline before each command, which would otherwise run a stale half
      line). Also `setup-status` (what is set; `pass=set`, never the password), `wifi-scan` (the
      networks **the device** sees, so the hub's machine needs no Wi-Fi) and `setup-clear`.
      Replies are `SETUP|…` lines on stdout; the line itself is never logged or echoed.
    - **The old values are kept until the new ones have joined** (the user's question, decided
      here): new Wi-Fi is tried; it is saved only once the station has an address. Three
      disconnects that say the key exchange failed are "wrong password", three that say no
      network answered are "no network", nothing within 30 s is "timeout"; then the old values
      come back, or "Set me up over USB" on a new device. A wrong password therefore never
      strands a working shrimp, and a new one stays recoverable over the cable. Joining, not
      reaching the hub, is the test: a hub that is down at setup time must not undo good Wi-Fi.
      The hub's address alone is saved at once. The CLI then waits for `SETUP|hub|reached` (the
      next connection opened) and says so when the hub is not reachable from the shrimp's network.
    - **The CLI:** finds the port by Espressif's vendor id in sysfs (or `--serial`; several:
      asked), refuses a port another program holds (by name and pid), asks for the network from
      the device's scan, the password hidden (or `--wifi-password-file`), the hub's address (the
      running hub's `--lan`, from a new loopback endpoint `GET /api/pair/hub`, shown and
      editable), then runs `device pair` unless `--no-pair` or the shrimp is paired already.
      `--keep-wifi` changes the address alone; `--status` reads only.
    - **Serial from Bun** (section "not verified" above): no native module. `stty` puts the tty in
      raw mode without echo or hang-up on close, the fd is opened non-blocking and polled; an
      unprivileged user needs the `dialout` group on Linux; macOS uses `stty -f` and
      `/dev/cu.usbmodem*` (not tested). Tested end to end against a fake shrimp on a
      pseudo-terminal. **Not yet verified on the board** (the night run after the PR).
    - `flash.sh` no longer runs `device setup` (section 4's last line): the migration build does
      the desk board's part, and `flash.sh --send` refuses a `setup` line (it would put the
      password in the process list).
    - **Still open:** Bluetooth setup (later, as decided); the hub moving to another address is
      handled by hand (`device setup --keep-wifi --hub …`) until mDNS (amendment 16) finds it;
      Web Serial from the phone app; a network set up before it is in reach (the trial needs it
      in reach).

**Several saved Wi-Fi networks (2026-12-24, the user's request).**

35. **A shrimp keeps up to 8 networks** and moves to the next when the one it is on is gone or
    refuses the password, on the C6 and the S3 alike. Rules and tests: `shrimp_core::setup`.
    - **Two keys.** `setup` stays byte for byte what amendment 34 made it: the network joined last,
      and the hub. The new key `wifi` (a version byte, a count, then name and password of each)
      holds all saved networks. Not a second version of `setup`: older firmware would not read
      that, and an update that rolls back would leave the shrimp offline. As it is, older firmware
      finds the network that worked last. What it sets meanwhile joins the list when the newer
      firmware is back; if it cleared `setup`, the list goes too. (If it cleared and then set up
      again before the newer firmware ran, the old list is still there and counts again.)
    - **Writes that lose nothing.** Adding writes the list, then `setup`; forgetting writes `setup`,
      then the list. A power cut in between leaves every network, or the forgotten one to be
      forgotten again. "Forgot" is said only after both writes.
    - **The order.** At boot, and after a loss, the network joined last goes first, then the others
      in turn, round and round: on after two "no network answered", three "the key exchange
      failed", or 30 s without an address. A network that refuses its password stays saved (a
      router may refuse for other reasons). While joined, nothing looks for a better or an earlier
      network. With one network saved, nothing changes from amendment 34.
    - **One hub for all networks.** The network is chosen by joining alone: a hub that is down or
      out of reach never changes the network, and a change of network never changes the hub's
      address or the pairing. A shrimp in a network from which that address cannot be reached is
      on Wi-Fi without a hub. How a hub is reached from elsewhere is a separate question.
    - **A full list refuses** (`SETUP|error|full`) before it tries the new network. Nothing is
      dropped to make room: the shrimp cannot know which network its owner still needs.
    - **Adding is `device setup` again:** the trial and its rules stay; a network that joined is
      added, or gets its new password. **`openshrimp device wifi`** lists the saved networks over
      the cable (`wifi-list`: names, never passwords) and `device wifi forget [<name>]` forgets one
      (`wifi-forget`, with the CRC of the setup line). Forgetting the network in use moves on to
      the next; forgetting the last one also forgets the hub's address ("Set me up over USB"), the
      pairing stays.
    - **A list that does not read:** a damaged one is replaced by the next save. One of a later
      version, or one the memory did not give, is never written over: the shrimp keeps to the one
      network in `setup`, and only `setup-clear` removes the list.
    - **Known limits:** the passwords are readable by whoever holds the board, as before, now for
      several networks; a forgotten one is out of use at once, but its bytes stay in flash until
      NVS reuses the page. No hidden preference, no choosing by signal, no screen for it. **Not yet
      verified on a board:** the time a change takes, and both drivers' reason codes.

_For someone who has never heard of Noise or a PAKE._

**Setting up a new shrimp.** Plug it into your computer with the USB cable and run
`openshrimp device setup`. It asks for your Wi-Fi name and password and gives them to the
shrimp over the cable. Then it opens pairing on your hub for five minutes and waits. A few seconds
later the shrimp shows a QR code and six digits, `481 516`. The terminal asks "Type the six digits
your shrimp shows". You type them, give the shrimp a name, and it celebrates: it is paired. Unplug
it. It comes back by itself after every restart, every Wi-Fi drop, and after the hub moves to
another address. Run `openshrimp device setup` again in another place to save its Wi-Fi too: the
shrimp then uses whichever of its networks is there.

A shrimp that already knows your Wi-Fi (a second shrimp, or after you forgot the hub) needs only
`openshrimp device pair` and the six digits. Later the PWA on your phone scans the QR code
instead, and Wi-Fi setup moves to Bluetooth.

**Removing it:** `openshrimp device remove desk` on the computer, or "Forget hub" in the shrimp's
control centre. Either way the shrimp goes back to "Looking for a hub". **Moving it to another
hub** is the same: forget the old hub, then pair with the new one.

**What this protects you from:**

- **Someone else on your Wi-Fi** (a guest, a hacked smart plug) cannot read what your shrimp
  shows (session titles, the first lines of prompts, your answers). Everything between the
  shrimp and the hub is encrypted.
- **A fake hub** cannot take over your shrimp. After pairing the shrimp only talks to the hub it
  paired with, and checks on every connection that it really is that hub.
- **Someone in the middle** during pairing cannot learn the six digits by listening, and cannot
  work them out afterwards from what it recorded. If it pretends to be your hub or your shrimp,
  it gets one guess at the code: one chance in a million. Then the code is thrown away, and your
  shrimp shows a new one.
- **A neighbour's shrimp or hub** on the same network cannot pair with yours: pairing is open
  only while you run the command, for one shrimp, and only for the one whose code you type.
- **Not covered:** someone who holds your shrimp and a USB cable can read its key and your Wi-Fi
  password from its memory (remove the shrimp on the hub if you lose it). Someone with an account
  on the hub's computer can read everything. Someone on your network can see _that_ the shrimp
  talks to the hub, and roughly how much, but not what it says.

## Context

Step 1 of ADR 0009 is built. Each board has an Ed25519 key in NVS and signs a per-connection
challenge bound to the hub id. The hub keeps the public keys in `devices.json` and listens on the
LAN only with `--lan`. The board binds to the first hub that lets it in. Three limits remain, and
the user wants them gone ("Pairing is critical, don't skip it because it's easier; think through
the technical pairing flow"):

- **The LAN link is plain WebSocket.** Anyone on the network can read the screen content
  (session titles, the first lines of prompts, answers to asks). The device cannot verify the hub,
  so a fake hub could show anything and collect answers, or relay a whole connection.
- **Wi-Fi credentials and the hub's address are baked into the firmware** at build time
  (`.local/`).
- **Pairing means copying a key from a serial log** into `openshrimp device add`.

The first draft of this ADR (PR #80, 2026-12-08) paired by a code that both screens showed and
the user compared and confirmed on both sides. The user chose otherwise on 2026-12-09: the shrimp
shows a code (or a QR code) and the user **types** (or scans) it on the hub's side. That changes
the security argument (section 3), not the link.

Constraints this design is checked against:

- **Principle 5 (safe by default):** pairing and the LAN listener are explicit grants. Nothing is
  open by accident.
- **Principle 7 (any controller, one protocol):** the same scheme must run over WebSocket now and
  Bluetooth GATT later (ADR 0003: transport-independent). The controller may later be a phone.
- **Principle 8 (approachable):** one command and six digits, no MCP, no certificates, no IP
  addresses. Experts can still set things by hand.
- **The device holds no secrets beyond its own key** (ADR 0009). The Wi-Fi password is the one
  exception any Wi-Fi device has: it belongs to the network, not to the hub.
- **No cloud.** Nothing here contacts a server we run.
- **The board:** ESP32-C6, 160 MHz RISC-V, 512 KB SRAM with about 110 to 150 KB of free heap at
  run time (two 46 KB strip buffers), a 4.75 MB image in an 8 MB app partition, Rust std on
  ESP-IDF 5.5 through `esp-idf-svc` 0.54. An Ed25519 signature takes 28 ms. No flash encryption,
  and eFuses are never burnt.
- **The simulator in the browser** must pair and connect the same way (ADR 0009).
- **We do not maintain our own cryptography.** We may write framing and a state machine around
  maintained libraries, but no primitives and no new handshake or PAKE.

## Threat model

What is worth protecting: the **screen content** (what agents do, prompt lines, asks), the
**answers** (an answered ask can approve an agent's action), and **which device** answered.

| Attacker                                                                   | Can                                                       | Must not be able to                                                                       |
| -------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **A1 passive on the LAN** (a guest, a hacked IoT device, open Wi-Fi)       | read every packet                                         | read content or answers; learn or work out a pairing code                                 |
| **A2 active on the LAN** (ARP or mDNS spoofing, its own hub or device)     | answer mDNS, intercept and change traffic, run fake peers | pose as the hub to a paired device, pose as a paired device to the hub, sit in the middle |
| **A3 a neighbour's shrimp or hub** on a shared network (a flat, an office) | try to pair, advertise a hub                              | pair without the owner opening a window and typing that shrimp's code                     |
| **A4 a rogue device asking to pair** (spam, bait)                          | connect as often as it likes                              | be paired with more than one guess at a code per attempt; flood the CLI                   |
| **A5 physical access to the board**                                        | read NVS over USB (no flash encryption): seed, Wi-Fi      | more than ADR 0009 accepts: pose as that device until it is removed                       |
| **A6 a copy of the hub's config dir** (a backup, synced dotfiles)          | read the hub's link key                                   | (accepted, like any server key) pose as the hub to its devices until the key is rotated   |
| Out of scope                                                               | a compromised hub machine; malicious firmware; radio DoS  | the device link is not the defence there                                                  |

What follows from it: A1 needs encryption, and a pairing secret that never crosses the network
in a form that can be tested offline. A2 needs the device to authenticate the hub (a key learned
at pairing and pinned) and the pairing itself to resist a man in the middle. A3 and A4 need
pairing to be opened on purpose, on the hub side, and to be bound to a secret only the person in
front of the shrimp has.

## Decision

### 1. Link encryption and hub authentication: Noise

**The device link runs inside a Noise channel** ([the Noise Protocol Framework,
revision 34](https://noiseprotocol.org/noise.html)), carried in WebSocket binary frames now and
in GATT writes later. It uses two patterns:

- **`Noise_NK_25519_ChaChaPoly_SHA256` to connect.** The device knows the hub's static key from
  pairing (`K`) and has no static Noise key of its own (`N`). One round trip. Only the holder of
  the hub's private key can complete it, so the device authenticates the hub. Both sides'
  ephemeral keys give forward secrecy.
- **`Noise_NX_25519_ChaChaPoly_SHA256` to pair.** The device does not know the hub yet. The hub
  sends its static key, encrypted, in the second message (`X`). The channel is encrypted from
  then on, but neither side knows yet who is at the other end: the code (section 3) settles that,
  and the device pins the hub's key afterwards.

**The device authenticates with the key it already has.** Inside the channel, the device signs
the step 1 payload with its Ed25519 key. The handshake hash `h` (32 bytes, unique to this
connection and bound to both ephemeral keys and the hub's static key) takes the place of the
hub's nonce. So the `challenge` message goes away, `hello` keeps its `key` and `sig`, the 110-byte
payload keeps its layout, and step 1's identity, fingerprint and `devices.json` stay as they are.
Binding the signature to `h` also closes the relay that step 1 could not stop: a signature made
inside a connection to the wrong peer is worthless at the right hub.

**Cipher suite: ChaChaPoly and SHA-256.** ChaChaPoly in software encrypts a 4 KB scene in
1.62 ms on the C6 (about 2.5 MB/s with Poly1305), 3 % of the 55 ms frame budget, and 200 B in
0.11 ms (#83). SHA-256 is already in the image (fingerprints, Ed25519). The C6's hardware does not
change the choice:

- its **AES engine is slower** than ChaCha in software at our sizes: AES-256-GCM takes 1.89 ms
  for 4 KB (ChaChaPoly 1.62) and 0.162 ms for 200 B (0.111);
- its **SHA engine** hashes 4 KB in 0.137 ms against 1.92 ms in Rust, but a handshake hashes
  little, so it would save a few of 66 ms;
- its **ECC engine** does P-256 only, not X25519 (it is what keeps TLS at 274 ms).

BLAKE2s makes a handshake 2.7 ms faster (63.8 against 66.5 ms, NK), 4 %: not worth a second hash
in the image. ChaChaPoly + SHA-256 is the suite ESPHome's native API uses on ESP32s
([`Noise_NNpsk0_25519_ChaChaPoly_SHA256`](https://developers.esphome.io/architecture/api/protocol_details/)),
which shows the approach works on the same chips and that independent implementations of this
suite exist (Python, JavaScript, C++, Elixir).

**One implementation, three places.** A small Rust crate, `shrimp-link` (Apache-2.0 like the
protocol), wraps [`snow`](https://github.com/mcginty/snow) and the PAKE (section 3) with our
framing, the signed payload and the key confirmation, as state machines over bytes with no I/O.
It is built natively for the firmware and to WebAssembly for the hub (Bun) and the lab (browser).
The repo already builds `shrimp-core` for `wasm32-unknown-unknown` and has `wasm-bindgen` in the
dev shell. `snow`'s default resolver uses pure-Rust primitives (`curve25519-dalek`,
`chacha20poly1305`, `sha2`). On WebAssembly it needs `getrandom` 0.4 with its `wasm_js` feature
([`snow` README](https://raw.githubusercontent.com/mcginty/snow/main/README.md),
[`getrandom`](https://github.com/rust-random/getrandom)).

**Dependencies.** `snow` is pinned exactly (`=0.10.3`, the version the spike measured). It
brings `curve25519-dalek` 5.1 and `sha2` 0.11, while `shrimp-core`'s `ed25519-dalek` 2.2 uses
`curve25519-dalek` 4.1 and `sha2` 0.10: the image carries **two copies of each**, and they are part
of the measured +172 KB. The PAKE (`spake2` 0.4.0) sits on the same `curve25519-dalek` 4.1 and
`sha2` 0.10 as `ed25519-dalek`, so it adds no third copy, and it makes the cheaper alignment the
one towards dalek 4: a `snow` resolver over the crates the firmware already has. The shared-crate
task (#103, task 2) tries that; an `ed25519-dalek` on dalek 5 is the other way. Until then the
duplicates are accepted.

**What the spike measured** (#83; ESP32-C6 at 160 MHz, release build with fat LTO, the link up,
the screen off; medians, min to max in the issue):

| On the board                  | Noise (`snow`, NK / NX, 25519 + ChaChaPoly + SHA-256)                      | TLS (esp-tls, mbedTLS 3.6, ESP-IDF 5.5.2 defaults, pinned P-256 cert)   |
| ----------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Connect over the LAN          | NK **70.5 ms**, NX 71.0 ms (the device's own work 68 ms)                   | **274 ms** (TLS 1.2, ECDHE-ECDSA-AES256-GCM-SHA384)                     |
| Peak heap in the handshake    | **4.0 KB** system-wide (lwIP's socket buffers included; Rust's own 0.7 KB) | **35.9 KB**                                                             |
| Heap per session              | **64 B** of transport state (0.2 KB with buffers kept)                     | **26.3 KB** (16 KB in + 4 KB out record buffers, context, cert)         |
| Flash added (4.66 MB image)   | **+171,936 B** (NX + NK, SHA-256, the network code)                        | **+2,992 B** (`esp_websocket_client` links esp-tls and mbedTLS already) |
| A 4 KB scene, encrypt         | 1.62 ms                                                                    | 3.27 ms (write)                                                         |
| Echo over Wi-Fi, 200 B / 4 KB | 2.6 / 8.8 ms                                                               | 2.6 / 9.6 ms                                                            |
| Stack                         | 7.3 KB (10.5 KB with the benchmark)                                        | inside esp-tls, not measured                                            |

X25519 costs 20.5 ms for a key pair and 20.0 ms for a DH; the device does three per handshake,
about 60 of its 66 ms. The Ed25519 signature over `h` (28 ms, #34) comes on top, so **a reconnect
costs about 100 ms of device CPU**. The board had 97 to 137 KB of free heap during the runs.

**Flash is the one axis where TLS wins.** Noise adds about 172 KB, bringing the image to 4.83 MB,
57.6 % of the 8 MB app partition; TLS is nearly free because the WebSocket client already pulls
it in, even for `ws://`. With 3.5 MB left that is affordable, and it would shrink by the
duplicates above.

**WebAssembly and interop.** The same crate as WebAssembly is 185 KB with `wasm-opt -Oz` (73 KB
gzipped) and instantiates in 2.2 ms in Bun and 2.5 ms in Chromium. A handshake takes about 0.44
ms a side in Bun and 0.3 ms in Chromium. Board ↔ Bun over the LAN: 3 of 3 NX pairings, 20 of 20
NK connects. Board ↔ Python `noiseprotocol` 0.3.1 (an independent implementation) as the hub: an
NX pairing and an NK connect both worked. So firmware or hubs written elsewhere can speak this
(principle 7), and the test vectors have a second implementation to be checked against.

**What the spike did not cover: the code.** #83 derived a short code for both screens to
_compare_ (a hash of `h` and two nonces, with a commitment). That code, its `commit`/`code`
labels and its test vector (`662098`) are dropped with the comparison. A code the user _types_
needs a different construction (section 3), and its cost on the board is not measured yet.

#### Alternatives considered

**TLS (`wss://`) with the hub's certificate pinned at pairing.** It is the standard and well
audited (mbedTLS on the device, BoringSSL in Bun), and `esp-idf-svc`'s WebSocket client already
speaks it: `esp_websocket_client_config_t` takes `cert_pem` and has `skip_cert_common_name_check`
([ESP WebSocket Client](https://docs.espressif.com/projects/esp-protocols/esp_websocket_client/docs/latest/index.html)).
Pinning would mean passing the hub's self-signed certificate as `cert_pem` and skipping the name
check, since the device reaches the hub by an mDNS address. Bun serves TLS with `tls: {cert, key}`
([Bun TLS](https://bun.com/docs/runtime/http/tls)). It loses on five points:

- **The browser cannot speak it.** A page's `WebSocket` has no TLS options: it cannot pin a
  certificate, and a self-signed hub certificate means a certificate warning or a CA installed by
  hand. The simulator could not pair "the same way" (ADR 0009).
- **Bluetooth needs another scheme.** TLS wants a byte stream and has no natural mapping onto GATT
  writes; we would end up with two security schemes. Noise messages are self-contained and map
  onto one GATT write each (with fragmentation, as any 1 KB message needs).
- **Heap.** Measured with ESP-IDF's defaults (#83): **36 KB** at the handshake's peak and
  **26 KB** for as long as the session lives, 20 to 35 % of the free heap the board has while it
  draws. Noise: 4 KB at the peak and 64 B per session. ESP-IDF documents dynamic buffers and a
  smaller `SSL_IN_CONTENT_LEN` to cut TLS's heap (about 22 KB in its own table,
  [ESP-IDF mbedTLS, reducing heap usage, C6](https://docs.espressif.com/projects/esp-idf/en/v5.2/esp32c6/api-reference/protocols/mbedtls.html));
  that was not measured.
- **Pairing over TLS is awkward.** The device has to accept an unknown certificate once. ESP-TLS
  does that only with the build-wide `CONFIG_ESP_TLS_INSECURE` and
  `CONFIG_ESP_TLS_SKIP_SERVER_CERT_VERIFY`, documented as for testing only
  ([ESP-TLS](https://docs.espressif.com/projects/esp-idf/en/stable/api-reference/protocols/esp_tls.html)).
  Binding the code to the session would want a TLS exporter, which neither the ESP WebSocket
  client nor Bun's `ServerWebSocket` exposes (Bun documents `exportKeyingMaterial` only on
  `Bun.listen`/`Bun.connect` sockets, [Bun reference](https://bun.com/reference/bun/TLSSocket/exportKeyingMaterial)).
- **Two key types and certificates to manage.** mbedTLS 3.6 has no EdDSA in TLS
  ([roadmap](https://mbed-tls.readthedocs.io/en/latest/roadmap/)), so the hub would need an ECDSA
  P-256 certificate with expiry and renewal. A TLS 1.2 handshake with P-256 on the C6 takes
  **274 ms** even with mbedTLS's ECC and MPI accelerators on, against 70 ms for Noise NK (#83).

**Where TLS wins: flash.** It costs about 3 KB, since the WebSocket client links esp-tls and
mbedTLS already; Noise costs about 172 KB. TLS would win overall only if the device were the
only client, Bluetooth never came, and flash were short. The spike found none of the thresholds
that would bring it back (500 ms per handshake, 20 KB of heap).

**WebSocket with signed or encrypted application messages of our own.** This means designing a
key exchange, a key schedule, nonces, replay protection and ordering: a new channel protocol, which
is exactly what Noise specifies and what we must not write ourselves. Rejected.

**TLS with a PAKE (EC J-PAKE, which mbedTLS supports for Thread).** Not supported by Bun
(BoringSSL) or browsers. Rejected.

**A JavaScript Noise library on the hub and in the browser instead of WebAssembly.** The JS
ecosystem is thin: [`salty-crypto`](https://www.npmjs.com/package/salty-crypto) is small and its
only suite is BLAKE2s; [`noise-protocol`](https://www.npmjs.com/package/noise-protocol) is BLAKE2b
and beta; the libp2p ones are tied to libp2p. One Rust crate on all three sides also means one
implementation of our own framing to test. WebCrypto now has X25519 in all three engines
(Chrome 133, Firefox 130, Safari, [caniuse](https://caniuse.com/mdn-api_subtlecrypto_derivebits_x25519)),
so a WebCrypto-based implementation stays possible for others: the protocol does not depend on our
crate.

### 2. One pairing core, pluggable flows and transports

Pairing is one core with two seams. The core is the same for every way of pairing; a **flow** is
how the user proves they are in front of the shrimp, and a **transport** is how bytes reach it.

**The core owns** everything that decides whether a device is let in:

- the pairing window (section 3), its one session at a time, and the attempt limits;
- the Noise `NX` handshake, the PAKE and its key confirmation, and the device's signature over
  `h` (all in `shrimp-link`, the same code on the board, in the hub and in the browser);
- checking the device's key against the one a QR code names, when there is one;
- writing the device to `devices.json` (through the device store the CLI uses today) and telling
  the device it is paired.

**A flow supplies** three things and never sees a key or runs any cryptography:

- **the pairing secret** the user brought from the shrimp: a typed code (`via: "code"`, six
  digits) or a scanned QR code (`via: "qr"`, a 16-byte secret and the device's public key);
- **a name** for the new device, asked of the user;
- **a place to show progress** and the result ("type the code", "paired: desk", "that code did not
  match").

**A transport supplies** a message pipe to the shrimp (send a frame, receive frames, close) and,
where it has one, discovery. The core's frames are the same bytes on every transport.

A sketch of the hub's side, for task 3 to settle:

```ts
type PairingSecret =
  | { via: "code"; digits: string } // "481516"
  | { via: "qr"; secret: Uint8Array; deviceKey: Uint8Array }; // from the QR code

interface PairingFlow {
  secret(pending: PendingPairing): Promise<PairingSecret>;
  name(device: { fingerprint: string; profile: string }): Promise<string>;
  report(event: PairingEvent): void;
}

interface LinkTransport {
  send(frame: Uint8Array): void;
  frames(): AsyncIterable<Uint8Array>;
  close(): void;
}
```

| Kind      | Now                                                     | With the PWA (#105)                            | Ideas, not decided                                                                     |
| --------- | ------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| Flow      | **CLI, typed code** (`device pair`, `device setup`)     | **PWA, QR scan** (the vision); PWA, typed code | a native app (QR scan, Bluetooth setup)                                                |
| Transport | **WebSocket on the LAN** (board); loopback (simulator)  | the same                                       | **Web Bluetooth** (GATT, the phone talks to the shrimp); a native app's Bluetooth      |
| Setup     | **USB serial** from the CLI (`device setup`, section 4) | the same                                       | **Web Serial** (Wi-Fi setup from the browser over the cable); Bluetooth from the phone |

Wi-Fi setup is not part of the core: it gets an unpaired shrimp onto the network, over a channel
only someone holding it has (the cable now, Bluetooth later), and then pairing runs as usual.

### 3. The pairing flow on a LAN

The device already has Wi-Fi (setup is section 4).

#### Finding a hub: DNS-SD, or a configured address

- **The hub advertises `_openshrimp._tcp`** while its LAN listener runs. The instance name is the
  hub's name (`hub.json`, default "OpenShrimp hub"; `openshrimp hub name <name>` changes it). The
  port is the LAN listener's. TXT records:

  | Key    | Value                                                    |
  | ------ | -------------------------------------------------------- |
  | `v`    | protocol version (`3`)                                   |
  | `id`   | the hub id, base64url (22 characters)                    |
  | `fp`   | the fingerprint of the hub's link key (`a0b1-c2d3-e4f5`) |
  | `pair` | `1` while a pairing window is open, else `0`             |

  The hub re-announces when the window opens and closes.

- **A paired device** browses for `_openshrimp._tcp` and takes the entry whose `id` is its hub's,
  so a new DHCP address does not matter. Before the browse it tries the last address that
  worked (kept in NVS). With a **configured address** (`openshrimp device setup --hub host:port`,
  for networks that drop multicast, such as guest networks and some mesh routers) it uses that
  address and does not browse.
- **An unpaired device** shows "Looking for a hub" and browses for entries with `pair=1`. With one,
  it connects in pair mode. With several (two people pairing at the same moment), it tries them
  in turn: only the hub whose user types this shrimp's code can finish. With none it keeps
  looking, and the hint says what to run.
- **mDNS is not trusted.** Anyone can advertise anything. A spoofed entry can only waste a
  connection attempt (and one guess at the code, below): a paired device checks the hub's key in
  the handshake, and an unpaired one pairs only with a hub that knows its code.
- **The device:** Espressif's `mdns` component (`espressif/mdns`, a managed component next to
  the WebSocket client: `mdns_query_ptr` or `mdns_browse_new`,
  [docs](https://docs.espressif.com/projects/esp-protocols/mdns/docs/latest/en/index.html)).
  **The hub:** Bun has no mDNS. A JavaScript responder (such as `bonjour-service` or
  `multicast-dns`) or the system's Avahi. The task picks one after checking that it coexists with
  an Avahi that already holds port 5353. Not verified here.

#### The pairing window

Pairing is opened on purpose (principle 5): `openshrimp device pair` (later a button in the PWA)
opens a **window of 5 minutes** for **one** shrimp (`--keep-open` keeps it open for the next
one). If the LAN listener is off, the command asks "Let shrimps on your network reach this hub?
[Y/n]" and saves the answer in the hub's settings. That replaces `--lan <address>` for most
people: the hub listens on every interface on its LAN port, still for `/device` only. `--lan`
stays for experts who want to choose the address.

- **Outside a window, unknown devices are refused silently.** A pair-mode connection gets no
  Noise reply: the hub closes the socket, the CLI shows nothing, and the log counts it in the
  once-a-minute summary of refusals. The device cannot tell "no window" from "busy" and keeps
  looking.
- **One shrimp at a time.** The first pair-mode connection in a window holds it; any other is
  closed silently until that session ends. A rogue device that takes the slot can only block it
  (the user's shrimp then shows no code, and the CLI says what that means).
- **The window closes** after 5 minutes, after a pairing succeeds (unless `--keep-open`), after
  three failed attempts (below), or when the command ends.

The CLI talks to the running hub over its loopback HTTP API, with an owner credential the hub
creates at first start (a 0600 file in the config dir). The PWA will use the same API.
**`devices.json` keeps its single writer, the CLI,** for the CLI flow: the CLI writes the new
device once the core says the code matched, and the hub, which watches the file, sees it within a
second and finishes the pairing. The PWA flows will need the hub to write it; that is decided
with the PWA.

#### The handshake and the code (proposed: SPAKE2 inside `NX`)

```
device (unpaired, shows a QR code and "481 516")         hub (window open)
 │ ── 0x03 0x02 ‖ NX msg 1: e ────────────────────────────▶ │
 │ ◀──────────── NX msg 2: e, ee, s, es, payload hub{…} ── │  hub's static key, encrypted
 │      the device draws a fresh code and shows it          │  the CLI: "Type the six digits"
 │                                                          │  the user types 481516
 │ ◀────────────────────── pake-start {via, m: X} ──────── │  SPAKE2 side A, password from the code
 │ ── pake-reply {m: Y, mac: device's confirmation} ─────▶ │  the device is SPAKE2 side B
 │ ◀────────────────── pake-confirm {mac: hub's} ───────── │  the hub checked the device's mac
 │ ── pair {key, sig over h} ─────────────────────────────▶ │  the device checked the hub's mac
 │ ◀──────────────────────────────────── paired {name} ─── │  the CLI wrote devices.json
 │ ── closes; reconnects at once with NK ─────────────────▶ │  the device pinned the hub's key
```

1. **Noise `NX`** as in section 1. Both sides now have an encrypted channel and the same
   handshake hash `h`, but neither knows who is at the other end.
2. **The device draws a code** from the hardware RNG, uniform over 000000 to 999999 (rejection
   sampling), new for this connection, and shows it with the QR code (section 4 has the QR's
   content). It is never shown again after this connection ends.
3. **The user types the code** into the CLI. The core takes it for this one session.
4. **SPAKE2** ([RFC 9382](https://www.rfc-editor.org/rfc/rfc9382) describes the protocol) runs
   inside the channel, through RustCrypto's [`spake2`](https://crates.io/crates/spake2) crate on
   the Ed25519 group: the hub is side A, the device side B.
   - **Password:** ASCII `code:` followed by the six ASCII digits, or ASCII `qr:` followed by the
     QR code's 16-byte secret. The prefix keeps the two kinds apart.
   - **Identities:** ASCII `openshrimp/pair/hub` · `h` for A, ASCII `openshrimp/pair/device` · `h`
     for B. The crate hashes both into its transcript, so the key `K` it outputs belongs to this
     Noise session and no other.
   - Each side sends one 33-byte message and gets `K` (32 bytes).
5. **Key confirmation,** because SPAKE2 alone authenticates only implicitly (RFC 9382's section 4
   adds explicit confirmation for this). Both sides derive `Kh ‖ Kd` = HKDF-SHA256(salt `h`, input `K`,
   info ASCII `openshrimp/pair-confirm`, 64 bytes). The device sends HMAC-SHA256(`Kd`, ASCII
   `device` · `h`) with its SPAKE2 message; the hub checks it in constant time and answers with
   HMAC-SHA256(`Kh`, ASCII `hub` · `h`), which the device checks. A wrong mac on either side ends
   the attempt.
6. **Only then** the device sends its identity: the `pair` message, signed with its Ed25519 key
   over `h` (the step 1 payload with the separator `openshrimp/device-pairing`). For a QR pairing
   the core also checks that this key is the one the QR code named. The CLI asks for a name and
   writes `devices.json`; the hub sends `paired`; the device pins the hub's id and link key in
   NVS and reconnects with `NK`.

**Why this authenticates both sides.** A PAKE lets two parties that share a weak secret agree on a
strong key, such that an active attacker gets one online guess per run and a passive one nothing
to test offline. Here the two parties are the shrimp (which drew the code) and the hub (which got
it from the person reading it off the shrimp). A matching mac proves to each side that the peer
**at the other end of this Noise session** (`h` is in the identities and the macs) knew the code.
So the device learns that the static key it received in `NX` belongs to the hub where its code
was typed, and the hub learns that the session's device is the shrimp in front of the user; the
signature over `h` then names that device's key. A man in the middle runs two Noise sessions with
two different hashes, so it has to run two PAKEs, one with each side, without knowing the code.

**What an active attacker gets per attempt.** One guess at the code, and the knowledge of whether
it was right. On a wrong guess it learns nothing more about the code (that is SPAKE2's
guarantee), and the code is thrown away anyway. In detail:

- **Posing as a hub to a new shrimp** (it advertises `pair=1`): it completes `NX`, which tells it
  nothing secret, and runs SPAKE2 with a guessed password. It wins with probability 10⁻⁶. If it
  loses, the device sees a wrong mac, closes, and shows "Pairing failed". It never receives the
  device's identity, which is sent only after the hub's mac is checked.
- **Posing as a shrimp to the hub** during a window: it needs the user to type a code for its
  session. If it holds the window's slot, the user's real shrimp shows no code and the user has
  nothing to type. If it sits in the middle, so that the real shrimp shows a code, the code
  belongs to the attacker's session with the shrimp; its session with the hub runs SPAKE2 on that
  code, which the attacker does not know: one guess, 10⁻⁶.

**What limits the attempts** (proposed numbers):

| Limit                                | Where      | Effect                                                                                                                                              |
| ------------------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| A fresh code per attempt             | the shrimp | a code is drawn per pair-mode connection and dies with it; a guess that failed is worth nothing later                                               |
| One attempt per code                 | the hub    | a typed code is used for one SPAKE2 run; after a failure the CLI asks for the shrimp's next code                                                    |
| Three failed attempts                | the hub    | the window closes ("something else may be answering"); the user opens a new one                                                                     |
| Three failed attempts, then a press  | the shrimp | after a failure it shows "Wrong code" 2 s, then a new code (amendment 28; was 10 s); after three it stops: "Pairing paused · Press or tap to retry" |
| The window: 5 minutes, one at a time | the hub    | pairing exists only while the user asks for it, for one session at a time; other attempts get no reply                                              |

So an attacker's chance is at most **3 × 10⁻⁶ per window the user opens** against the hub, and at
most 3 × 10⁻⁶ per press of a button against a shrimp, and every guess costs it a code the user
typed or a code the shrimp drew. Six digits are 19.9 bits, the same order as Bluetooth's passkey
entry (20 bits).

**A passive observer cannot work the code out offline.** Two layers keep it out: the SPAKE2
messages travel inside the Noise channel, whose keys come from Diffie-Hellman values a listener
cannot compute; and a SPAKE2 transcript, even in clear, gives no way to test a password offline
(the property that defines a PAKE). In the CLI flow the code itself never crosses the network:
the user types it on the hub's machine, and the CLI hands it to the hub over loopback. In the PWA
flows it travels from the phone to the hub, so those flows need a confidential PWA ↔ hub link
first (proposed question 3).

**The QR path is stronger, and ends in the same keys.** The QR code carries what six digits
cannot: the device's full public key and a 16-byte (128-bit) one-time secret. Fed to the same
SPAKE2 as the password, the secret leaves an attacker a chance of 2⁻¹²⁸ per attempt instead of
10⁻⁶, so no attempt limit is needed to make it safe; and the hub knows in advance which device
key to expect, so a rogue device that took the window's slot is refused outright, whatever it
guesses. Either way the result is the same: the device's Ed25519 key in `devices.json` (with
`via: "code"` or `"qr"`), the hub's id and link key pinned on the device, and every later
connection `NK` plus the signature over `h`. How a shrimp paired makes no difference afterwards.
(A 128-bit secret would also be safe as a Noise pre-shared key, `NXpsk2`, which a six-digit code
is not; we run both through the one PAKE so there is one code path and one set of test vectors.)
While the shrimp shows both, a fake hub can still choose the code (`via: "code"`), so the shrimp's
side is protected at the code's level, 10⁻⁶ per attempt; a shrimp that shows only the QR code (a
setting with the PWA, decided with its design) is protected at the QR's.

**Why SPAKE2 through `spake2`, and what is not verified.**

- It is a standard balanced PAKE (Abdalla and Pointcheval; RFC 9382), the construction other
  products use for exactly this: Magic Wormhole pairs computers by a short typed code through
  SPAKE2 (the Python implementation this crate is compatible with); Matter commissions devices by
  a QR code or a typed setup code through SPAKE2+; Thread by EC J-PAKE.
- The crate is RustCrypto's (2.4 million downloads, used by the Rust Magic Wormhole), pure Rust,
  `#![no_std]` with `alloc`, on `curve25519-dalek` 4.1, `sha2` 0.10 and `hkdf` 0.12: the
  versions the firmware already links for `ed25519-dalek` (its `Cargo.lock` has
  `curve25519-dalek` 4.1.3 and `sha2` 0.10.9).
- **Verified here:** `spake2 =0.4.0` builds and agrees on a key between both sides on the host,
  and builds for `wasm32-unknown-unknown` (619 KB unoptimised in a test crate, 137 KB gzipped,
  not yet run through `wasm-opt`).
- **Not verified here:** the build for `riscv32imac-esp-espidf` (likely, since it is `no_std` on
  crates the firmware already builds, but not tried), its time, stack and flash on the C6, and
  its interop with python-spake2.
- **Its weaknesses:** it has **never had an independent audit** (its README says so, as does the
  RustCrypto PAKEs README, which also says no blinding or secret erasure is done; a timing
  side channel needs code on the board or the hub, which is out of scope). It implements SPAKE2
  as python-spake2 and Magic Wormhole do (the distinguished points of draft-ladd-spake2-01, a
  transcript of six hashed values), not RFC 9382's exact transcript, so RFC 9382's test vectors
  do not apply; our vectors come from the crate and python-spake2. The key confirmation (step 5)
  is ours, built from HKDF and HMAC the way RFC 9382 does it, and gets test vectors of its own.
  No audited balanced PAKE exists in Rust that we found; `opaque-ke` (which reports an audit, not
  checked here) is an augmented PAKE for passwords stored on a server, the wrong shape for a
  one-time code.

**Spike (proposed): SPAKE2 on the C6.** Small, on the harness of `spike/83-noise-on-c6`, before
the pairing tasks (#103, tasks 3 and 4):

- a serial command `pake-bench` running side B of `spake2 =0.4.0` (start and finish, as the
  device does) with the confirmation: time (median of 20), peak heap, stack high-water mark,
  and flash added with fat LTO;
- the same for `pake-cpace` 0.1.7, as the runner-up;
- one pairing board ↔ Bun (the WebAssembly build as side A) over the LAN, inside `NX`, and side A
  in python-spake2 (an independent implementation) against the board;
- test vectors with fixed scalars: `X`, `Y`, `K`, both macs.

The estimate to check: side B does one fixed-base and three variable-base scalar multiplications,
and #83 measured 20 ms per X25519 operation, so about 80 to 100 ms once per pairing.
**Thresholds:** under 300 ms of device time, inside the link thread's 12 KB stack, under 40 KB of
flash. If SPAKE2 misses them and CPace meets them, CPace takes its place in this design unchanged.
If both miss, the fallback is Bluetooth's passkey entry (below).

**Alternatives considered for the code:**

- **Compare and confirm on both sides** (the first draft): a short authentication string over
  `h` with a commitment, as in Bluetooth's numeric comparison. Sound, and measured in #83, but it
  relies on people comparing two screens before saying yes. The user chose a typed code, which
  makes looking at the shrimp unavoidable. Dropped.
- **A Noise pre-shared key from the code** (`NXpsk2`, `XXpsk3`, `NNpsk0`). Safe against a passive
  listener, who cannot compute `ee`. **Not safe against an active one:** posing as a device in
  `NXpsk2`, an attacker receives the hub's message 2, decrypts the hub's static key with keys from
  `ee`, computes `es` itself, and can then test all 10⁶ codes offline against the payload's AEAD
  tag (a key derivation and a short decryption each: about a second on a PC), then finish the
  handshake with the right code before the hub times out. Noise asks for a 32-byte uniformly
  random PSK for this reason. Fine for the QR's 128-bit secret, rejected for six digits.
- **A one-shot commitment over the code bound to `h`** (each side commits to the code with a
  nonce, then both reveal). It fails against a man in the middle: once the shrimp reveals its
  nonce to the attacker, the attacker can test all 10⁶ codes against the shrimp's commitment
  offline, and then complete its other session, with the hub, using the right code. This is why
  Bluetooth's passkey entry reveals the passkey one bit per round. Rejected.
- **Bluetooth LE Secure Connections passkey entry** (20 rounds of commit and reveal, one bit
  each, over the public keys). A standard construction with the same 2⁻²⁰ per attempt, but no
  library implements it outside a Bluetooth stack: we would implement it from the Core
  Specification, 20 round trips, with the checks its published attacks call for (a reflected
  public key, CVE-2020-26558). The fallback if no PAKE fits the board.
- **CPace** ([`pake-cpace`](https://crates.io/crates/pake-cpace) 0.1.7, Ristretto255 and SHA-512,
  `no_std`; CFRG's recommended balanced PAKE). Equally good on paper and one round trip. The
  crate implements an early draft (draft-haase-cpace-01), has one maintainer, was last released
  in 2023, and is not audited either. The runner-up, measured in the same spike.
- **SPAKE2+ or SRP-6a** (Matter, HomeKit, ESP-IDF's provisioning "security 2"): augmented PAKEs,
  for a device that keeps a long-lived passcode and a server that stores a verifier. Our code is
  one-time and both sides know it, so a balanced PAKE fits; no maintained Rust SPAKE2+ crate was
  found.
- **EC J-PAKE** (mbedTLS, already on the device): nothing to match it in Bun or the browser.
- **Pairing over the USB cable** (the CLI swaps both public keys over serial). The cable is a
  trusted channel, so it would be secure. But it works only when the board is plugged into the
  hub's machine, and it would be a second pairing path to secure and test. It stays as the expert
  hatch "by hand" (`device add` and `hub-key`), not the flow.

#### What each side shows

The pairing moment's design belongs to the splash screen and gets its own round later. The
screens below are the content, not the look; the boards of round 4 (`R4Handoff`, Pair 2: "Same
on your phone?", four digits, No / Yes) show the comparison that is dropped.

| Moment                       | Shrimp                                                     | CLI                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| No Wi-Fi set up              | "Not set up" · "connect USB"                               | (`device setup` finds the board on USB)                                                                                         |
| Unpaired, no window          | "Looking for a hub" · "run: openshrimp device pair"        |                                                                                                                                 |
| In a pairing session         | the QR code and the code, `481 516`; small: the hub's name | `A shrimp is asking to pair. Type the six digits it shows (Ctrl-C if it shows none):`                                           |
| Code typed, PAKE running     | "Checking…"                                                | `Checking…`                                                                                                                     |
| The code matched             | **Pair 3:** celebration, "Paired", the hub's name          | `Name it [shrimp]:` then `Paired: desk (21fe-31df-a154)`                                                                        |
| The code did not match       | "Wrong code" for 2 s, then the new code (amendment 28)     | `That code did not match. Type the new code your shrimp shows.` After three: `Pairing closed: something else may be answering.` |
| Three failures on the shrimp | "Pairing paused" · "Press or tap to retry"                 |                                                                                                                                 |
| Window closed meanwhile      | back to "Looking for a hub"                                | (the command has ended)                                                                                                         |

If the shrimp in front of the user shows no code while the CLI asks for one, another device holds
the window's slot (A4): the user presses Ctrl-C, and nothing was paired.

#### Failure cases

| Case                                                       | What happens                                                                                                                                                                                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A wrong mac on either side                                 | that side closes; the device shows "Pairing failed" and counts a failure; the hub counts one for the window and logs it                                                                                          |
| The link drops before `paired`                             | the device pins nothing and stays unpaired. If the CLI already wrote the key, the next pairing simply re-pairs the same key (no duplicate)                                                                       |
| `paired` arrives, the device loses power before NVS commit | the device is unpaired, the hub lists it; pairing again repairs it                                                                                                                                               |
| A pair-mode connection when no window is open              | no reply: the hub closes the socket; the device keeps looking                                                                                                                                                    |
| A second shrimp during a pairing                           | no reply, as above; it gets its turn when the window is free                                                                                                                                                     |
| Flood of pair attempts                                     | one session at a time; handshakes from one address rate-limited; refusals summarised in the log as today                                                                                                         |
| A QR pairing whose `pair` key differs from the QR's        | the core refuses it as a failed attempt                                                                                                                                                                          |
| A paired device's NK handshake fails                       | the hub's key changed (config lost) or someone is in the middle: the device cannot tell. It shows "Can't verify the hub" · "pair again: hold KEY" and keeps retrying with the backoff. It never unpins by itself |
| `not-paired` from the hub over a verified NK channel       | the hub removed this device: the device forgets the hub and goes back to "Looking for a hub"                                                                                                                     |

#### The hub's long-term key

- **A new X25519 key pair, the hub's link key,** created at the first start next to the hub id. The
  public key is in `hub.json` (`linkKey`). The private key is in `hub-link.key` (32 bytes,
  base64url, mode 0600, atomic write) in the config dir, never logged. When the secret store
  ([ADR 0013](0013-the-secret-store.md)) exists, it moves there.
- **Its relation to the hub id:** the hub id stays the hub's name (16 random bytes, in the signed
  payload and the mDNS record). The link key is its credential. A device pins both. Rotating the
  key keeps the id.
- **Backup:** the config dir (`hub.json`, `hub-link.key`, `devices.json`). A hub restored from it
  on another machine keeps all its shrimps. A hub without it is a new hub: every shrimp shows
  "Can't verify the hub" and has to be paired again.
- **Rotation, later and in-band:** `openshrimp hub rotate-key` makes a new key and keeps the old
  one for a while (30 days). The hub tries both on an NK message 1 (one extra X25519 for a stale
  device). Over a verified channel it sends `hub-key {key}`; the device keeps it as pending and
  switches once a connection with the new key succeeds. A suspected compromise is a rotation with
  the old key dropped at once: every shrimp pairs again. Not in the first build.
- `openshrimp hub` (or `hub key`) prints the hub's name, id and link-key fingerprint. The
  control centre's hub tile (#69) shows the same fingerprint, so the two can be compared.

#### Unpairing, pairing again, several shrimps, another hub

- **On the hub:** `openshrimp device remove <name>`. A connected device gets `not-paired` over its
  verified channel and forgets the hub (unlike step 1, where it kept the binding). An offline device
  gets it at its next connection.
- **On the device:** the control centre's hub tile, "Forget hub" (a hold to confirm), sends
  `unpair` to the hub, which marks the device removed through the same request path the CLI uses,
  and then forgets the hub. Offline it forgets the hub locally, and the hub keeps a stale entry
  that `device list` shows with its last-seen time. The boot-time KEY hold (3 s) stays as the
  escape hatch that works without a hub.
- **Pairing again** is the same flow. A key that is already in `devices.json` keeps its name and
  gets a new `pairedAt`.
- **Several shrimps on one hub** (a must): every device has its own key and its own entry, and
  the CLI proposes `shrimp-2`. They pair one at a time and stay connected together: each gets
  the full state when it connects, as today. The first test case is a board and the simulator
  paired to one hub.
- **Moving a shrimp to another hub** is "Forget hub" (or `device remove` on the old hub), then
  pairing with the new hub. There is no hand-over between hubs: a shrimp has one binding (the
  `h0_` slot below).

#### The simulator

The lab's simulator is a device like any other. It keeps an Ed25519 seed in the browser's
storage (per browser profile; the lab can show its fingerprint and draw a new one), runs
`shrimp-link` as WebAssembly, and pairs through the same `NX` flow: it shows the code on its
screen and the user types it into the CLI. On loopback the encryption adds nothing, but it costs
little and keeps one code path. **An unsigned simulator gets in only with the development flag**
`serve --dev`, which `bun run demo` and the lab's dev flow pass, and the start log says so. The
storage of a browser page is readable by any script on that origin, which is acceptable for a
development tool.

### 4. Getting Wi-Fi and the hub's address onto a new device

_Built as amendment 34 describes (one atomic `setup` line with a CRC, the trial, the migration
of build-time values); where this section differs, the amendment wins._

**Now: setup over USB serial.** `openshrimp device setup`:

1. finds the board on USB (Espressif's USB vendor id, or `--port`);
2. asks for the Wi-Fi name and password (or `--wifi-ssid` and `--wifi-password-file` for scripts;
   the password is read hidden, never stored on the hub, never logged);
3. sends `wifi <ssid hex> <password hex>` and optionally `hub <host:port>` over the existing
   serial console. The device stores them in NVS, joins, and answers with one status line
   (`joined`, `wrong password`, `network not found`);
4. continues straight into `device pair`: one command from a blank board to a paired shrimp.

The USB cable is a channel only someone holding the board has, so nothing extra protects these
commands. The firmware's build-time Wi-Fi and hub address go away. `flash.sh` runs `device setup`
with the values from `.local/` for development.

**Later: Bluetooth,** from the PWA (Web Bluetooth) or a native app: Wi-Fi setup without a
computer. Web Serial (the same serial commands from the PWA, over the cable) is an idea for the
PWA's setup without the CLI. **No access point:** the device never runs a temporary access point
with a captive page. It would be a second setup UI on the device (HTTP server, DNS capture, a
network list), a password sent over a network the phone has just joined, and Wi-Fi in AP and
station mode on the C6's heap. ESP-IDF's own provisioning component (BLE, with SRP6a in
"security 2") is worth a look for Bluetooth, but the setup should preferably speak our own
protocol over GATT. That is decided with Bluetooth.

**The QR code** (what the shrimp shows next to the code; scanned by the PWA once it exists):
`openshrimp:pair?v=1&k=<device public key, base64url>&s=<16-byte one-time secret, base64url>`.
The key lets the PWA and the hub pick the right shrimp and gives the hub a full-length check of
the device's identity. The secret is new for every pairing session, like the code, and is the
SPAKE2 password of the QR path. About 90 bytes: QR version 6 at level M (41 modules, 49 with the
quiet zone), about 4 units a module in 240 units. Its look is part of the splash-screen round.

### 5. What changes

#### Protocol, version 3 (draft, not in `packages/protocol/README.md` yet)

> **Draft.** This section becomes the protocol README's "Link" and "Pairing" sections with the
> shared-crate task. Until then the README describes version 2.

**Framing.** The device opens the WebSocket (`/device`) and speaks first. Every frame is binary.

| Frame       | Direction    | Bytes                                                                                                                                           |
| ----------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1           | device → hub | `0x03` (version) · mode (`0x01` connect: NK, `0x02` pair: NX) · Noise message 1 (NK: `e`, encrypted empty payload, 48 bytes; NX: `e`, 32 bytes) |
| 2           | hub → device | Noise message 2, whose payload is the JSON `hub` message                                                                                        |
| 3 and after | both         | one Noise transport message each, carrying one JSON message (UTF-8) of the existing protocol, at most 65,519 bytes                              |

- **Prologue** (mixed into the handshake, so the two clear bytes cannot be changed unnoticed):
  ASCII `openshrimp/link` · `0x00` · the version as 4 bytes, unsigned big-endian · the mode byte.
  21 bytes.
- **Protocol names:** `Noise_NK_25519_ChaChaPoly_SHA256`, `Noise_NX_25519_ChaChaPoly_SHA256`.
- **`h`:** the handshake hash after message 2 (32 bytes, SHA-256), the same on both sides.
- **Over GATT later:** the same bytes. A fragmentation layer under them is defined with
  Bluetooth.
- **WebSocket ping and pong** stay outside the channel (they carry nothing).
- **The "stuck first frame"** of ESP-IDF's WebSocket transport (firmware guide) came from the hub
  speaking first. With the device first it may go away. The board test checks it before the
  firmware's early ping is removed.

**Messages, new or changed** (JSON inside the channel, base64url binary fields as in version 2):

| `t`            | Direction    | Says                                                                                                                         |
| -------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `hub`          | hub → device | the payload of handshake message 2: `v`, `hubId`, `name`                                                                     |
| `hello`        | device → hub | as in version 2, with `key` and `sig` required; `sig` over the v3 payload (below)                                            |
| `pake-start`   | hub → device | pair mode: `via` (`code` or `qr`), `m`: the hub's SPAKE2 message (side A, 33 bytes)                                          |
| `pake-reply`   | device → hub | `m`: the device's SPAKE2 message (side B, 33 bytes), `mac`: the device's confirmation (32 bytes)                             |
| `pake-confirm` | hub → device | `mac`: the hub's confirmation (32 bytes)                                                                                     |
| `pair`         | device → hub | after `pake-confirm` checked out: `v`, `device`, `profile`, `firmware`, `key`, `sig` (separator `openshrimp/device-pairing`) |
| `paired`       | hub → device | `name`: the device is in `devices.json`; pin the hub and reconnect                                                           |
| `unpair`       | device → hub | the user forgot this hub on the device                                                                                       |
| `hub-key`      | hub → device | later: `key`, the hub's next link key (rotation)                                                                             |
| `challenge`    | removed      | `h` replaces its nonce                                                                                                       |
| `error`        | hub → device | new code `pair-failed` (a wrong mac); `not-paired` now makes the device forget the hub                                       |

**The signed payload, version 3.** 110 bytes as before. Only the meaning of offset 46 and the
version change:

| Offset | Bytes | Content                                                                                          |
| ------ | ----- | ------------------------------------------------------------------------------------------------ |
| 0      | 25    | ASCII `openshrimp/device-sign-in` (connect) or `openshrimp/device-pairing` (pair), both 25 bytes |
| 25     | 1     | `0x00`                                                                                           |
| 26     | 4     | `3`, unsigned big-endian                                                                         |
| 30     | 16    | the hub id, from `hub.hubId` (connect: must equal the id the device pinned)                      |
| 46     | 32    | `h`, the handshake hash                                                                          |
| 78     | 32    | the device's public key                                                                          |

**The PAKE and the confirmation, byte for byte** (section 3): SPAKE2 on `spake2`'s
`Ed25519Group`, side A the hub, side B the device; password ASCII `code:` · six ASCII digits, or
ASCII `qr:` · 16 bytes; identities ASCII `openshrimp/pair/hub` · `h` and
`openshrimp/pair/device` · `h`; `Kh ‖ Kd` = HKDF-SHA256(salt `h`, IKM `K`, info ASCII
`openshrimp/pair-confirm`, L = 64); the device's mac HMAC-SHA256(`Kd`, ASCII `device` · `h`), the
hub's HMAC-SHA256(`Kh`, ASCII `hub` · `h`). The code is shown `ddd ddd` with leading zeros.
**Test vectors** with fixed scalars (`X`, `Y`, `K`, both macs) come from the spike, checked against
python-spake2, and go into the README and the crate's tests.

**The hub's checks on `hello`** stay those of version 2 (signature, then paired, one attempt per
connection, a delay before a refusal). A `hello` that is not the first transport message, a
`pair` before `pake-confirm`, or any `pake-*` or `pair` in connect mode, is fatal.

**Test vectors:** fixed ephemeral and static keys for both patterns, with `h`, the frames, both
signatures and the PAKE values, in the README and in the crate's tests (Rust and, through the
WebAssembly build, TypeScript).

**Old peers.** Version 2 and 3 do not interoperate, and there is one board to reflash.

- A **version 3 hub** receiving a text frame (a version 2 `hello`), or nothing within 5 s,
  answers with a clear-text version 2 `error` `version` ("update the firmware") and closes. A
  version 2 board shows "refused: version".
- A **version 3 device** receiving a text frame (a version 2 hub's `challenge`) shows "Hub too
  old" · "update the hub".
- `PROTOCOL_VERSION` becomes 3. The hub's loopback listener keeps accepting the version 2
  simulator until the lab speaks version 3, then stops.

#### Hub

- `hub.json`: `name`, `linkKey` (public). `hub-link.key` (private, 0600). `devices.json`: `pairedAt`
  and `via` (`code`, `qr` or `hand`) per device.
- The LAN listener speaks version 3 through `shrimp-link` (WebAssembly). It can listen on all
  interfaces by a saved setting (the question in `device pair`). `--lan-allow-unsigned` goes away.
- mDNS advertisement while the LAN listener runs, `pair=1` during a window.
- The pairing core (section 2): the window, the session, the limits, the flow and transport
  interfaces. The loopback pairing API with the owner credential. CLI: `device pair`
  (`--keep-open`, `--name`), `device setup`, `hub` (name, id, fingerprint), `hub name`.
  `device add` stays for experts, together with `hub key` for the other half.
- `serve --dev` for the unsigned simulator on loopback.

#### Firmware

- `shrimp-link` and the `mdns` component. NVS (namespace `shrimp`): `seed` (as is), one hub binding
  as `h0_id`, `h0_key`, `h0_name`, `h0_addr` (last address that worked), `h0_fixed` (a configured
  address), and `wifi_ssid`, `wifi_pass`. The `h0_` slot leaves room for a list (the reef, pocket
  mode). A board with step 1's `hub_id` but no key counts as unpaired. **The desk device** keeps
  its settings through the migration: the new firmware keeps the NVS namespace and its keys,
  reads the Wi-Fi from NVS (written once by `device setup`), and is paired again (or by hand).
- Screens (widgets of `screens.rs`, short enough for 240 units): "Not set up", "Looking for a
  hub", the pairing screen (the QR code and the code, the hub's name small), "Checking…", Pair 3
  (celebration and the hub's name), "Pairing failed", "Can't verify the hub", "Hub too old".
  "Other hub" goes away (a pinned key replaces it). Their look waits for the splash-screen round.
- The code: drawn from the hardware RNG (`esp_fill_random`, with the radio on) by rejection
  sampling, per pair-mode connection, never stored.
- The control centre's hub tile (#69): "This shrimp" with the device key's fingerprint, plus the
  hub's name, its key's fingerprint, "encrypted", and "Forget hub".
- Serial commands `wifi`, `hub`, `hub-key` (by hand), `setup-status`. Build-time Wi-Fi and hub URL
  removed.
- **Heap, flash and time, measured (#83):** 4 KB of peak heap in a handshake, 64 B per session,
  messages encrypted in their existing buffers (+16 bytes each). Flash +172 KB for `snow` and its
  crates (with the duplicates above), 4.83 MB of the 8 MB partition. About 100 ms of CPU per
  reconnect (the handshake 66 ms, the signature 28 ms); a 4 KB scene costs 1.6 ms to decrypt.
  **Not measured:** the PAKE (the spike above, estimated 80 to 100 ms once per pairing), and the
  `mdns` component's heap and flash.
- **Which task runs the handshake:** not the main task, and not the WebSocket client's event
  task. The handshake and the signature over `h` need about **7 to 10 KB of stack** (7.3 KB
  measured on the network path, 10.5 KB with the benchmark). The main task has 16 KB and the
  drawing already uses part of it; the WebSocket client's event task has 4 KB by default. So a
  short-lived **link thread** with a 12 KB stack (taken from the heap only while a handshake
  lasts, as the spike ran it) does the handshake, and in pair mode the PAKE, and hands the
  transport state to the main loop over the existing event channel. Encrypting and decrypting
  then run on the main task at 1.6 ms per 4 KB, on small buffers. The main loop never stalls for
  a reconnect.
- **S3 amendment (#286).** The S3 reserves one 16 KiB internal stack for handshakes
  before Wi-Fi starts. Creating a task for each connection failed on a fragmented heap
  even with megabytes of PSRAM available. The C6 keeps its short-lived task. Each new
  socket still gets a fresh frame channel and handshake state. The main loop may queue
  one job while the last one ends. If the queue is full, it closes the socket and retries.

#### Lab

The simulator speaks version 3 through the WebAssembly build, keeps its key in browser storage,
shows the pairing screens (the `pairing` scenario follows the splash-screen round), and pairs
with the CLI by its code.

#### Docs

The protocol README (Link, Pairing, the vectors), `architecture.md` (device protocol, security
model), `agents/hub.md` (pairing, mDNS, the link key, backup), `agents/firmware.md` (setup,
screens, NVS, numbers), `agents/lab.md`, and the design README's pairing section with the
splash-screen round.

#### Order (epic #103)

0. **Spike: Noise on the C6:** done, [#83](https://github.com/FreshlyBrewedCode/openshrimp/issues/83).
   Verdict: Noise, with the numbers in section 1.
1. **This ADR,** reworked for the typed code (#109).
2. **Spike: SPAKE2 on the C6** (proposed above, to be filed): before tasks 4 and 5.
3. **The shared crate and link encryption:** `shrimp-link` (framing, NK/NX, payloads, the PAKE
   and its confirmation once the spike agrees), host tests, test vectors, the WebAssembly build,
   the protocol README's sections; version 3 on the hub's LAN listener and in the simulator.
4. **The pairing core and the CLI flow:** the window, the session and its limits, the flow and
   transport seams, `device pair`, mDNS advertisement, `serve --dev`, several devices. Tested end
   to end with the simulator.
5. **The firmware:** Noise on the link, mDNS browse, the pairing screen with the code, forgetting
   on `not-paired`, "Forget hub", setup over USB, and the desk device migrated without losing its
   settings.

Rotation (`hub-key`), the QR path (with the PWA) and Bluetooth are later tasks.

#### On the real board

- Handshake time and heap again with the real firmware (#83 measured them with the screen off):
  minimum free heap with the link up while moves run, no drop in frame rate, and the link
  thread's stack high-water mark with the PAKE.
- An hour's soak as in the firmware guide, with `wifi-drop` and a hub restart: reconnects with NK
  within the backoff, no leak.
- mDNS on the real network: discovery, a hub that changes address (DHCP), two hubs advertising, a
  network where multicast is dropped (the configured address).
- The whole flow on a board erased with `espflash erase-region`: `device setup`, then pairing,
  the code on the panel readable at arm's length, a wrong code typed (a new code, then three
  failures), pulling power at each step.
- A board and the simulator paired to one hub, both connected.
- Unpairing from both sides; the hub's config dir replaced (the board shows "Can't verify the
  hub" and pairs again).
- The "stuck first frame" with the device speaking first.

#### Known limits afterwards

- No flash encryption: the device seed and the Wi-Fi password can be read with the board and a
  USB cable (A5). A Secure Boot and flash encryption release remains a separate decision.
- The hub's link key is a 0600 file until the secret store (ADR 0013) holds it.
- Traffic analysis: sizes and timing show activity, not content.
- The typed code's strength is 10⁻⁶ per attempt, bounded by the attempt limits; the QR path's
  is 2⁻¹²⁸.
- Neither `snow` nor `spake2` has had a formal audit (their READMEs say so). The Noise patterns
  and SPAKE2 are standard. A change of library stays inside `shrimp-link`.
- mDNS can be spoofed (availability only). Networks that drop multicast need a configured address.
- The simulator's key lives in browser storage.
- Denial of service on the LAN (floods of handshakes, a device holding the window's slot) is
  rate-limited, not prevented.

### 6. The reef and pocket mode: what this must not prevent

- **A friend's shrimp on your controller.** Pairing does not depend on the LAN, only discovery
  does: the `NX` flow and the PAKE work over any byte pipe, including a relay that sees only
  ciphertext (Noise is end to end, where TLS behind a proxy would end at the proxy). The hub
  already knows each device by its key, so per-device views can follow. A shrimp can be bound to
  more than one controller later (the `h0_` slot becomes a list, one active).
- **The phone as controller over Bluetooth.** The same frames over GATT, the same handshake, the
  same sign-in, and the phone holds a controller key in the Keychain or Keystore (ADR 0013).
  `shrimp-link` needs a native build for an app (React Native's Hermes engine may not run
  WebAssembly; not verified), or a second implementation checked against the test vectors.
  BLE's own link-layer pairing is not relied on. Scanning the QR code is the phone's pairing path.
- **Nothing here assumes the controller is a Bun process,** only that it can keep a long-term
  X25519 key and run Noise and SPAKE2.

## Consequences

- Protocol version 3 replaces the clear-text link. Every peer (the board, the hub, the simulator)
  is updated in the same epic, and version 2 is refused with a message that says so.
- The project takes on `snow` (pinned `=0.10.3`) and, once the spike agrees, `spake2` (pinned
  `=0.4.0`) as security dependencies, and a WebAssembly build of a Rust crate in the hub (185 KB,
  2 ms to instantiate). The hub's start-up loads it once.
- The firmware image grows by about 172 KB for Noise, where TLS would have cost about 3 KB: the
  price of one scheme for the board, the browser and Bluetooth. The PAKE's share is to be measured.
- The hub holds its first secret of its own (the link key), and its config dir becomes worth
  backing up.
- Setting up a shrimp needs a computer with a USB port until Bluetooth setup exists.
- The pairing moment's look is open: the splash-screen round designs the QR code and the six
  digits. Round 4's Pair 2 board (compare and confirm) no longer describes the flow.

## What was verified and what was not

Measured in #83: everything in section 1's table, the WebAssembly build in Bun and Chromium, and
interop with an independent Noise implementation. Checked for this rework (2026-12-09): the
`spake2` and `pake-cpace` crates' versions, dependencies and READMEs (both say they are not
audited); `spake2 =0.4.0` builds and agrees on a key on the host and builds for
`wasm32-unknown-unknown`; the firmware's lock file has the same `curve25519-dalek` and `sha2`.
From the protocols' own descriptions, not re-checked here: the precedents (Magic Wormhole,
Matter, Thread, Bluetooth passkey entry and its 2020 attack).

Not measured or not verified:

- SPAKE2 (or CPace) on the C6: the build for `riscv32imac-esp-espidf`, time, stack, flash, and
  interop with python-spake2 (the proposed spike).
- Noise inside WebSocket frames (the spike used raw TCP with length-prefixed frames), and the
  "stuck first frame" with the device speaking first.
- A handshake while a move is drawing (the spike ran with the screen off), and the `mdns`
  component's heap, flash and browse on the real network.
- The board ↔ browser over a network (the browser was measured in-process only), and Bluetooth.
- TLS 1.3 (not on in our sdkconfig), mbedTLS's dynamic buffers or a smaller
  `SSL_IN_CONTENT_LEN`, TLS on the hub side, and TLS's flash cost if the WebSocket client ever
  dropped esp-tls: they matter only for the fallback.
- In #83 the TCP direction was reversed (the peers connected to the board, since the hub's
  machine admits the board only on the hub's own port). The Noise roles were as designed.
- Which mDNS responder works for the hub next to Avahi.
- Opening the board's USB serial port from Bun for `device setup` (the repo uses Python for that
  today).
- How the PWA reaches the hub confidentially (a precondition for the PWA flows).
- Whether React Native's engine runs WebAssembly (only matters for a native app).
