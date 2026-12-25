# Firmware: build, flash, run a hub for the board, back up and restore stock

ShrimpOS for both Waveshare Touch AMOLED 2.16 boards (ESP32-C6 and ESP32-S3) lives in `crates/shrimp-firmware`: Rust std
on ESP-IDF (`esp-idf-svc`), with the Rust core (`crates/shrimp-core`) for layout, display lists
and pixels. It joins Wi-Fi, connects to the hub's LAN listener, draws the hub's scenes and moves between
them, and sends the three buttons back. The serial port and other machine facts are in `LOCAL.md` (main checkout); `$PORT` below means that
port. It signs in to the hub with its own Ed25519 key, paired by hand (below).

## Rules first

- **Never burn eFuses.** No `espefuse` writes, no Secure Boot, no flash encryption, no JTAG or
  download-mode disabling. They are one-way and can brick the board. Both `flash.sh` and
  `image.sh` check the generated `sdkconfig` (under `target/.../build/esp-idf-sys/*/out/`).
  They refuse anti-rollback, secure boot and flash encryption. Still look before flashing a
  changed `sdkconfig.defaults`.
- **Back up a board before its first flash** (below) and keep the image in `.local/`
  (git-ignored, main checkout).
- One agent at a time on the serial port. Flashing and monitoring both hold it.
- `espflash` and ESP-IDF print the chip's MAC address, and a connected station logs its IP
  address and the network name. Never paste raw output into the repo, issues or PRs: use the
  redacted log `flash.sh` writes.
- The Wi-Fi credentials and the hub URL live in the board's NVS, set over USB
  (`openshrimp device setup`, [Setup over USB](#setup-over-usb)): a default build contains no
  secrets. Only the **migration build** (`with-env.sh`, values from `.local/`) carries them: such
  an image stays in `.local/` (mode 0700) and never leaves `target/` otherwise.
- The board's **public key** is not a secret, but it identifies a real board: it goes into
  `.local/` and the `device add` command, never into the repo, an issue or a PR (use its
  fingerprint there). The private seed never leaves the board's NVS; nothing logs it.
- You cannot see the screen. A clean log and sane timings prove nothing about a write-only
  display: the firmware boots with an unmistakable screen (below); ask the user what they see.

## What it does

| Module                | What                                                                                                                                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.rs`             | The loop: network, button and serial events over one channel; at rest a redraw per batch and per tick, a move's frames on their schedule                                                                                                                                                                                                                |
| `net.rs`              | Wi-Fi station (rejoins on every drop) and the WebSocket client, re-created with a backoff (0.25, 0.5, 1, 2 s, 2 s connect timeout); `/device` or `/device?v=3`, sealing and opening (#132); joins with the values setup gives it, scans for `wifi-scan`                                                                                                 |
| `setup.rs`            | Setup over USB: the record and the saved networks in NVS (keys `setup`, `wifi`), the migration of a build's values at boot; the rules and the trial are `shrimp_core::setup`                                                                                                                                                                            |
| `link.rs`             | The link thread (#132): the version 3 handshakes (`NK`; pairing inside `NX`) on a task per connection (C6) or one reserved task (S3), with a frame channel per connection                                                                                                                                                                               |
| `hub.rs` (core)       | What the hub sent: widgets (`define`, `patch`, `grids`, `forget`), the scene; the answers given on the device; the version a change replaced (lean for a grid). It lives in `shrimp_core::hub`, so the host tests it                                                                                                                                    |
| `ota.rs`              | Updates over the air (ADR 0015, #186): the hub's offer and image chunks into the free slot (`esp_ota_*` under `shrimp_core::update`), the proof and the rollback, the report, what is kept in NVS, the trusted keys, the image's own app description                                                                                                    |
| `buttons.rs`          | BOOT, PWR, KEY (left to right) polled and debounced; their edges run the core's one clock for presses (`press`), the table is `buttons::TABLE`                                                                                                                                                                                                          |
| `clock.rs`            | The device clock: the hub's (`welcome.now`) first, SNTP once it answers                                                                                                                                                                                                                                                                                 |
| `motion.rs`           | A move between two frames: the core's content morph on an absolute frame schedule, the crisp fallback, and its numbers                                                                                                                                                                                                                                  |
| `keys.rs`             | The device key (Ed25519 seed in NVS), the hub it is bound to (version 2) and the hub it pinned at pairing (version 3)                                                                                                                                                                                                                                   |
| `console.rs`          | Serial commands from the USB port: `setup`, `setup-status`, `wifi-scan`, `setup-clear`, `wifi-list`, `wifi-forget`, `safe-mode …`, `reboot`, `forget-hub`, `pair-code`, `key`, `press`, `wifi-drop`, `status`, `tune`, `bench`, `preview` (binary chunks then), `firmware` (update state, read only); `talk`, `talk-stop`, `scene`, `mic` for measuring |
| `boot.rs`             | Safe mode (#105): the boot record in RTC memory, the stages, the halt; `safe-mode …` and `reboot` (run on the console's own thread)                                                                                                                                                                                                                     |
| `audio.rs`            | Voice capture (#123): the ES7210 on the PMIC's I2C bus, I2S at 16 kHz, the audio task, the binary audio frames to the link (or a bench sink), the level                                                                                                                                                                                                 |
| `audio/speaker.rs`    | Spoken replies (S3 only): the ES8311 and the amplifier, played by the audio task from the core's buffer                                                                                                                                                                                                                                                 |
| `bench.rs`            | Hub messages made on the board for measuring (`talk`, `talk-stop`, `scene`): the overlay in any state, widgets and scenes for moves                                                                                                                                                                                                                     |
| `store.rs`            | The `tune` settings a person keeps (speed, easing, idle times, brightness), as one `key=value` line in NVS                                                                                                                                                                                                                                              |
| `screens.rs`          | What shows without the hub's scene (#147): `moment` maps a `Why` to the splash's title card or a pairing screen (`shrimp_core::splash`), the version 2 refusals' plain widgets, the "Reconnecting" strip                                                                                                                                                |
| `screen.rs`           | Draws a display list in column strips, right to left; skips strips (and rows) whose commands did not change                                                                                                                                                                                                                                             |
| `panel.rs`, `pmic.rs` | The CO5300 over QSPI (brightness, sleep, wake), the AXP2101's rails, the panel's power-cycle reset, the battery and the power key (read), the power-off                                                                                                                                                                                                 |

**The connection** (protocol version 2, `packages/protocol/README.md`, "Sign-in"): the hub
sends `challenge` when the socket opens; the board signs it and answers `hello` (profile
`square-240`, the eight elements the core draws, `buttons: 3`, `touch: false`, `key`, `sig`).
**No challenge, no hello:** without one the board waits (it logs once after 3 s) and the hub
closes the connection. `welcome` sets the clock and drops every widget; the hub then resends
every `define` and the `scene`. A fatal `error` shows on the "no hub" screen (below); the board
keeps retrying with the backoff, so a key added on the hub gets in at the next try (within
about 5 s).

**The stuck first frame:** ESP-IDF 5.5.2's WebSocket transport keeps the bytes that arrive with
the HTTP upgrade answer in its own buffer, and the client polls only the socket, so a frame the
hub sends right after the upgrade (the `challenge`) waits until more data comes in: 10 s later,
with the client's own ping (spike #9 saw this as "the first message is 10 s late"). The firmware
sends a WebSocket ping as soon as the socket opens; the hub's pong releases the challenge (it arrives 5 to 410 ms after the socket opens).

**Screens:** design round 7's splash (#147, [The splash, the pairing moment and the empty
state](#the-splash-the-pairing-moment-and-the-empty-state-147)); `cargo run --release -p
shrimp-render --bin pairing <out-dir>` draws what the board shows for each case through the
firmware's own `screens::moment` (the same display lists).

- **The title card** from the first frame (before Wi-Fi starts: the orange shrimp and the word),
  "Joining Wi-Fi", "Connecting to <the pinned hub>" ("the hub" when it has no name or the name
  does not fit), "Connected" held until the splash has been up 1.2 s (and drawn at least once,
  also after a slow connect); then the hub's first pane grows over it (a move from the empty frame with the card drawn under the panes). "Set me up over
  USB" (no Wi-Fi in NVS and none in the build) and "Ready to pair" (looking for a window, or asking after the hub's
  notice) are full orange. "Hub too old" carries the warning badge.
- **The hub away** (the link dropped after the hub was there): the hub's last scene stays, its
  time values keep ticking, and after 3 s (so a quick hub restart does not flash it) the strip
  rises over the bottom edge: the device's icon, "Reconnecting" and the hub's name (or "hub
  away" / "joining Wi-Fi"). After two minutes without the hub (from boot too) the sleeping
  card: "No hub since HH:MM" when the device knows its zone (`utcOffset`), else "No hub"; when a
  connection gets under way the splash connects again. Buttons still work: presses wait for the
  link (below).
- **The sign-in's screens** (version 2's refusals; plain catalog-2 widgets, not redesigned),
  black, shown at once (no grace) and kept while the hub keeps answering the same way. The plain column, no mark: the full-screen outcome a mark
  makes drops the detail under a two-line headline, and the detail says what to do.
  - **Not paired** (the hub's `not-paired`): "key 21fe-31df-a154" (the key's fingerprint) in the
    byline, "Not paired", "add it on the hub".
  - **Sign-in failed** (the hub's `sign-in`: it did not accept the signature): "key …",
    "Sign-in failed", "hub refused the key".
  - **Other hub** (the board's own refusal, below): "ShrimpOS", "Other hub", "hold KEY at
    boot".
- **The hub's scene**, redrawn when a message changes something on screen and when a time value
  on it ticks; a new scene moves there (Motion, below).
- **Dimmed, then dark** after a while without a press or news (Dim and screen off, below).

## The splash, the pairing moment and the empty state (#147)

Design round 7 ([design README](../design/README.md#the-splash-the-pairing-moment-the-empty-state-round-7),
`R7Build`). The main loop keeps the decision (`Showing`: `NoHub(Why)` mapped by
`screens::moment`, `Connected`, `Handover`, `Hub`), the core draws (`shrimp_core::splash`).

- **Drawing:** a splash moment is its own display list (cached until the moment changes); its
  frame has no panes. When the hub's scene arrives, the move from that empty frame takes what
  the splash drew last as an **underlay** (`splash::insert_under`: after the screen clip and the
  black fill, before the panes), so the first pane grows over the card or the celebration. The
  empty state's shrimp is the same kind of underlay under an empty scene.
- **The hand-over:** `Paired` starts `Handover`; a second `Overlay` (not the hub's talk) is fed
  `Handover::talk`: idle for 3 s (the celebration), then "Here I am." (rise 640 ms, 4 s), then
  idle (it sinks); the celebration is dimmed under it with the overlay's `dim`. The `NK`
  connection and the hub's scene come meanwhile; the scene waits until the hand-over ends.
- **The QR code:** at the code, `shrimp_link::address` (the device key, the session's QR
  secret) encoded by `Qr::encode` once per code (`NUM|pair|qr_us=…|modules=41`). The middle
  button or a tap on the white pane shows it alone; any button or tap goes back.
- **The empty state:** drawn while the hub's scene has no pane at all and the link is there;
  its step from the clock since boot (`splash::empty_step`), a wake-up at the next step, which
  redraws its two boxes (the strip cache skips the rest): `NUM|empty_frame|…`. No wake-up while
  the panel is dark, a preview or the tiles show: the empty state never holds the screen on.
- **Too low to start:** at boot on the battery (no USB) at or under 2 % the card shows 3 s,
  then the power goes (`tune poweroff=dry` boots on).
- **The control centre:** the tiles' corner shows the device's name (`welcome`'s `name`);
  "This shrimp" has Back and Forget (Pair when not paired), answered by a tap or a hold of left
  or right; Forget asks "Forget <hub>?" (the OS's question, like "Power off?") and then does
  what the serial `forget-hub` does. "Can't verify the hub": the middle button or a tap opens
  "This shrimp".
- **To measure on the board** (night window): the title card's and the pairing screens' frames
  against the budget (`NUM|redraw`, `NUM|msg_to_flush_us`), the arrival over the card, the
  hand-over's frames (`NUM|talk_frame` does not count them: the hand-over's overlay is its own),
  `NUM|empty_frame` and that the panel still dims and goes off with an empty scene, free heap,
  flash.

## Setup over USB

ADR 0010 section 4 and amendment 34. The Wi-Fi network, its password and the hub's URL are one
record in NVS (namespace `shrimp`, key **`setup`**: a version byte and three length-prefixed
values, written whole, so a power cut leaves the old record or the new one). The key **`wifi`** holds
the saved networks (below). Setup never writes or removes any other key: `seed`, `hub_id`,
`settings` and the pinned hub (`h0_*`) stay
(`shrimp_core::setup` tests it on the desk board's NVS as a map). The station starts at every
boot, set up or not (the scan needs it, and the key's RNG the radio).

**The migration (the desk board):** at boot the record wins whenever it is there. A firmware
built **with** values (`with-env.sh`) writes them into the record on the first boot that finds
none, logs `setup: this build's Wi-Fi and hub written to NVS (the migration)`, and uses them; from
then on every build reads the record, so the next build can be secret-free. A firmware built
**without** values reads the record, or shows "Set me up over USB" when there is none. Why the
desk board cannot be stranded by it: the migration build connects exactly as today's (its own
values, the same keys, pairing untouched), also when the write fails (then for that boot only);
a secret-free build on a board whose record is missing shows "Set me up over USB" and is set up
over the cable (or the migration build flashed again); a record of another version (a later
firmware's) is never overwritten by a build's values; firmware from before setup ignores the key
(a rollback connects with its own values). `NUM|setup|boot|nvs=…|source=nvs|build|none|baked=…`
says which at every boot.

**The serial lines** (the console; replies are plain `SETUP|…` lines on stdout, between the log):

| Line                                                  | Reply                                                                                                                                                                   |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup-status`                                        | `SETUP\|status\|state=not-set-up\|trying\|joining\|joined\|ssid=<hex>\|pass=set\|open\|none\|hub=<url>\|source=…\|baked=…\|wifi=…\|link=…\|paired=…\|last=…\|saved=<k>` |
| `wifi-scan`                                           | `SETUP\|ap\|ssid=<hex>\|rssi=<dBm>\|auth=password\|open` (strongest first, one per name, at most 20), then `SETUP\|scan\|done\|n=<k>` (or `scan\|failed`)               |
| `setup ssid=<hex> pass=<hex> [hub=<hex>] crc=<crc32>` | `SETUP\|accepted\|trying`, then `SETUP\|joined` or `SETUP\|fail\|wrong-password\|no-network\|timeout\|reason=<n>` and `SETUP\|kept\|old\|none`                          |
| `setup hub=<hex> crc=<crc32>`                         | `SETUP\|saved\|hub` (the address alone, kept at once; the link starts over)                                                                                             |
| `setup-clear`                                         | `SETUP\|cleared` (the record and the saved networks go: "Set me up over USB"; nothing else changes)                                                                     |
| `wifi-list`                                           | `SETUP\|net\|ssid=<hex>\|pass=set\|open\|current=yes\|no` for each saved network (`current`: joined last), then `SETUP\|nets\|n=<k>\|max=8`                             |
| `wifi-forget ssid=<hex> crc=<crc32>`                  | `SETUP\|forgot\|left=<k>`, once it is written                                                                                                                           |
| a refused line                                        | `SETUP\|error\|bad-line\|bad-hex\|bad-crc\|bad-ssid\|bad-password\|bad-hub\|too-long\|no-hub\|no-wifi\|not-saved\|full\|busy\|unknown-network\|list-unreadable`         |

After a join (or a saved hub) the next connection that opens says `SETUP|hub|reached`.

- **Values in hex** (either case), so spaces, `=`, `|` and any UTF-8 survive the line; an empty
  `pass=` is an open network. The SSID is 1 to 32 bytes, the password 8 to 63 printable ASCII
  characters or 64 hex digits, the hub `ws://…` up to 128 bytes without spaces or `|`.
- **The CRC-32** (zlib's) of everything before ` crc=` comes last: a line cut short, or a
  half-typed line that the host's next newline ends, is refused (`bad-crc`), never kept shorter.
  The CLI sends a newline before every command for that reason. A line over 512 bytes is dropped
  whole (`too-long`), never cut and run (the console's limit used to cut lines at 200 and run
  the rest).
- **The password** is never logged, echoed or printed: the console hands setup's lines to
  `shrimp_core::setup::parse` before anything logs a line, `Debug` of the values prints lengths
  only, `setup-status` says `pass=set`. Log lines say `NUM|setup|command|Wifi { .., hub: true }`,
  `NUM|setup|refused|<code>`, `NUM|setup|saved`, `NUM|wifi|join|ssid_bytes=…|open=…`.
- **The trial:** new Wi-Fi is tried (the screen says "Joining Wi-Fi") and kept only once the
  station has an address. Three disconnects that say the key exchange failed (reasons 2, 14, 15,
  202, 204) are a wrong password; three that say no network answered (201, 210–212) are
  `no-network`; nothing within 30 s is `timeout`. Then the old values come back (or "Set me up
  over USB"). After a join that replaced a live association, "up" counts only once the old one
  has been seen gone. A new `setup` during a trial replaces it.
- **The saved networks** (ADR 0010, amendment 35): the key **`wifi`** holds up to 8 networks that
  have joined; `setup` stays the one joined last, and the hub, so older firmware still starts after
  a rollback. The network in use is asked for first; after two reasons that say no network answered,
  three that say the key exchange failed, or 30 s without an address, the next one's turn comes
  (`Setup::disconnected`, `Setup::roam`), round and round. `NUM|wifi|join|…` marks each turn,
  `NUM|setup|saved` a change that joined, `NUM|setup|boot|…|list=<k>` how many there are. While
  `wifi-drop` or a scan holds the station, no turn runs out. One saved network: asked for without
  end, as before. The hub plays no part in the choice. `device wifi` in
  [hub.md](hub.md#setting-up-a-new-shrimp-device-setup) is the CLI.
- **The owner at the cable:** nothing else protects these lines; the USB cable is physical access
  (ADR 0010). `flash.sh --send` refuses a `setup` line (it would be an argument in the process
  list); `openshrimp device setup` sends it ([hub.md](hub.md#setting-up-a-new-shrimp-device-setup)).
- `flash.sh` redacts `ssid=<hex>` in replies and ESP-IDF's `connected with <ssid>` even when the
  build does not know the network.

To measure on the board (night window): the migration's first boot (`NUM|setup|boot|nvs=none|
source=build`), the next boot (`source=nvs`), the secret-free build connecting from NVS, a scan
(`NUM|setup|scan|networks=…`; the time it takes), a wrong password's reason codes on this
router, the trial's join time, free heap after a scan. With two saved networks: the time from
losing one to an address on the other, on the C6 and the S3; a wrong saved password passed over;
the way back after a restart; a list and a forget over the cable while joined and while not.

## The tailnet on the S3 (#383)

An S3 can reach its hub over the owner's tailnet when it is away from the hub's network
([ADR 0019](../adr/0019-networks.md)). Off until the owner turns it on; the C6 has none of it and
answers `unsupported`. The hub's half: [hub.md](hub.md#on-the-tailnet---tailnet). Trying it:
[networks.md](networks.md).

**Setup, once:**

1. In the tailnet's policy, add `tag:shrimp` to `tagOwners` and let that tag reach the hub's device
   port and nothing else ([an example](hub.md#on-the-tailnet---tailnet)). Broader grants add up:
   check the effective access.
2. Start the hub with `--tailnet`.
3. Turn remote access on for the shrimp in the phone app, at home, or over USB:
   `tailnet <the hub's 100.x.y.z>:<port>`. The shrimp must be paired already.
4. Scan the code on the shrimp and sign in, within 10 minutes. The page is a credential until
   used: it is on the screen only, never in the log. The shrimp keeps its own identity after that;
   no auth key exists.
5. Check that the new machine has exactly `tag:shrimp`. With another tag, or none, the shrimp stops
   by itself: log out (phone or `tailnet logout`), remove the machine from the tailnet, fix the
   policy and enable it again.

**Code:** `src/tailnet.rs` (the setting, the identity's removal, the code) and
`src/tailnet/policy.rs` (when the client runs and which way a connection goes: plain Rust, with
its tests), `tailnet/` (the client). Run the tests from the repo root:

```sh
nix develop -c rustc --edition 2021 -D warnings --test crates/shrimp-firmware/src/tailnet/policy.rs -o /tmp/policy && /tmp/policy
```

**The client** is [MicroLink](https://github.com/CamM2325/microlink) 2.3.0, built into every S3
image. `tailnet/microlink.nix` fetches the release (pinned by SHA-256), applies
`tailnet/microlink.patch` and adds a C shim whose calls never block. Nix does it on
`nix develop .#s3`; there is nothing to install. The patch:

- asks for `tag:shrimp` in every request and takes nothing from the control plane (peers, policy,
  relays) unless this node has **exactly** that tag;
- refuses to run with keys it could not store;
- compiles out every log line of the client, and its peer cache;
- moves two of its four stacks (26 KB) to PSRAM.

The shim does not compile without the relays' certificate checks and the policy filter, or with
the client's settings page, routing or its own confirmation of updates. To take a new version:
change version and hash, apply the patch by hand to the new source (its hunks have no context and
must be read against it), and review what changed upstream. The licences' notices come from the
source at build time: they are in the image, and next to it in CI's artifact.

**Which way a connection goes:** the LAN first. After three tries there without the hub's
welcome, and with the tunnel up, two over the tailnet, then the LAN once, and so on. After a
session one try over the LAN is enough. Only `welcome` counts as success: any network may have
something at the hub's LAN address. The tailnet carries the same encrypted link to the pinned
key, and only that: never version 2, never pairing. A session over the tailnet stays there until
it ends or the Wi-Fi changes.

**States** (`tailnet` over USB, and the phone):

| State        | Means                                                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`        | Not enabled                                                                                                                                           |
| `waiting`    | No Wi-Fi, or about to start                                                                                                                           |
| `login`      | The code is on the screen                                                                                                                             |
| `connecting` | Joining the tailnet, or the hub has not answered there yet (its listener, the policy)                                                                 |
| `connected`  | The hub answered over the tunnel since the client started                                                                                             |
| `error`      | No sign-in in time, another tag, refused, too little memory, two crashes in a row, or storage. Enable it again for a new code; the log says the state |

- **`disable`** keeps the identity, **`logout`** removes it; both restart the board when the client
  runs. Losing the hub (`forget-hub`, removed on the hub, `setup-clear`) is a logout too. A removal
  writes a marker first and is finished at the next boot before the network starts, and no enable
  works until it is. The machine stays in the tailnet's list: remove it there as well.
- NVS is not encrypted, and erased entries can stay readable in flash until their page is reused.
  A lost board: remove it on the hub **and** in the tailnet.
- Not in safe mode. Below 48 KB of free internal RAM it does not start (tried again every
  minute); below 8 KB while it runs it stops for 5 minutes.
- The control plane is reached over port 80, inside Tailscale's Noise protocol with the server key
  compiled in; relays over TLS. The client also asks `stun.l.google.com` and Tailscale's STUN server
  for its public address, and prefers one fixed relay region (9).

The log: `NUM|tailnet|state=…|route=…|do=…|internal=…|largest=…` on every change, and
`ml_net_io`, `ml_derp_tx`, `ml_coord` and `ml_wg_mgr` in the stack lines while it runs.

To measure on the board before relying on it: free internal RAM and the largest block with the
tunnel up, during a sign-in and during an update; the four stacks and `link`; a session through a
relay only; two Wi-Fi networks back and forth; `disable`, `logout` and a power cut during a logout;
idle current.

## Safe mode (#105)

The device review's finding 11 (#159): any boot step that failed (the PMIC, the panel, NVS, Wi-Fi)
ended `main` with `?`, and a firmware that hung at boot has happened on the bench (a larger TCP
buffer hung the network task; the idle task's watchdog printed every 10 s, nothing restarted).
Now the board comes up in stages, remembers which one was in progress, and after three failed
boots in a row comes up in safe mode instead of trying the same thing again. The rules are the
core's (`shrimp_core::boot`, host-tested); `boot.rs` keeps the record and does what they say.

**The record** (24 bytes, a CRC-32 at the end) lives in the C6's LP SRAM, in ESP-IDF's
`.rtc_noinit` section (`RTC_NOINIT_ATTR`): nothing initialises it, so it survives `esp_restart`,
a panic, the watchdogs and a deep sleep (the C6 keeps its LP SRAM powered in deep sleep: ESP-IDF
5.5 has no power-down option for it there). A brownout may or may not keep it. A power-on leaves garbage there: the CRC (and the reset reason) start
the counter from zero. No NVS: no flash wear, and no existing NVS key is ever rewritten. It
holds the image it was written by (the first four bytes of the ELF's SHA-256), the counter, the
stage in progress, the mode, the last failure (stage and how), the owner's wish for the next
boot, a test failure, the halts in a row and the boots since the record began.

**The stages**, in order, each written to the record before it starts (`NUM|boot|stage|…`, which
also feeds the watchdog):

| Stage     | What                                                                     | On an error before (`?` ended `main`: the main task was deleted, no restart)          | On an error now                                                                                        |
| --------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `power`   | the PMIC on I2C: chip id, DCDC1, ALDO1–4 on                              | dead, panel dark, nothing logged after the error                                      | **halt** (below)                                                                                       |
| `panel`   | the SPI bus, ALDO3's power cycle, the init, the buffers                  | dead, panel dark                                                                      | **halt**                                                                                               |
| `splash`  | the first card on the panel; the buttons' task                           | dead on a dark panel (buttons: a warning)                                             | **halt** (the panel took no pixels); buttons: a warning, `soft=buttons`                                |
| `storage` | KEY held at boot; NVS; the settings line                                 | dead on the card; a settings line that does not parse was already the defaults        | the defaults, not kept, and no network (the key is in NVS): `soft=storage` / `soft=settings`           |
| `network` | the setup record, the Wi-Fi driver (create, start, join), the device key | dead on the card                                                                      | offline this boot, "Joining Wi-Fi" stays when values are set: `soft=wifi` / `soft=keys` / `soft=setup` |
| `touch`   | the touch task; the controller answering                                 | a warning (`touch: not read`), or a task that polls a silent controller               | the same, plus `soft=touch`                                                                            |
| `audio`   | the ES7210 answers a register read (nothing written)                     | not checked at boot: `NUM\|capture\|error` at the first listen                        | no listening this boot (the double press does nothing, `capture.start` refuses): `soft=audio`          |
| any       | a hang (an I2C read that never returns, a starved idle)                  | frozen until the power was cut (the main task was watched only from the loop's start) | the main task is watched from `main`'s first line (30 s, a panic): a restart, the stage blamed         |
| any       | a panic or a watchdog                                                    | a reboot loop for as long as it lasts                                                 | counted: three in a row, safe mode (or a halt)                                                         |

**With setup over USB** (#168): the network stage reads the Wi-Fi and the hub's address from the
setup record (above). **No record, or a password that does not join, is not a failure**: the
stage completes, the device shows "Set me up over USB" (nothing set) or "Joining Wi-Fi" (set, not
joined), the main loop runs and draws, and the boot turns healthy after 60 s like any other. A
record that does not open fails soft (`soft=setup`): this build's own values for this boot, if
it has any. The record is read whenever storage is up, also in safe mode with the network off,
so `setup-status` answers there; a `setup` line that needs the station then ends in `timeout`
(nothing to join with).

**Healthy** (`shrimp_core::boot::healthy`, one function for the counter and, later, an update's
proof): the main loop has drawn a frame and 60 s have passed since boot (twice the main task's
watchdog, so a hang that starts at boot fires first). Reaching the hub is **not** part of it: a
hub that is away never pushes the device into safe mode. A healthy boot in normal mode clears
the counter (`NUM|boot|healthy|…`).

**The counter** counts boots in a row that ended in a **fault reset** (`panic`, `int-watchdog`,
`task-watchdog`, `watchdog`, `cpu-lockup`) before they were healthy; the stage in the record is
blamed. A clean restart (`software`), a deep-sleep wake, a brownout, USB, JTAG or an unknown
reset neither counts nor clears. A power-on, an unreadable record and **another image** (a flash
over USB or, later, over the air) start from zero. **K = 3:** two could be bad luck (a power dip
while the radio starts); three of the same kind are a loop.

**What a boot comes up as** (`decide`):

- **Safe mode** after three failures whose stage is `splash` or later: the panel, the safe card
  ("Something failed · Hold left + right to retry", the warning badge as on "Hub too old"; "Safe
  mode" when the owner asked), the serial console, and storage and the network (Wi-Fi and the
  link, so the hub sees the device and a later update over the air can fix it) unless the
  suspect is storage (no key) or the network itself. The suspect and every stage after it stay
  off; touch only stays on when the suspect is audio; audio and the overlay's listening never
  run. Hub messages are applied but not drawn (the card stays), the hub's `talk` is ignored, a
  press only wakes the screen. The screen still dims and goes dark as usual.
- **Halt** after three failures in `power` or `panel`, at once on an error there (retrying at
  once is the loop), and when safe mode itself dies before it is healthy (safe mode never
  loops): no panel, the console only. The main task feeds the watchdog and logs
  `NUM|halt|suspect=…|retry_in_s=…|usb=…|…` every 30 s. With a USB host (start-of-frame packets,
  not a charger) it waits awake; on its own it stays awake a minute (to plug in and read), then
  sleeps deeply for the rest. The backoff is 1, 5, 15 minutes, then every hour; then one normal
  try. A reset storm cannot drain the battery: at worst a boot a minute, then fewer.
- **Normal** otherwise, and once after the owner asked (below) or after a halt's backoff.

**Leaving it:** `reboot` on the serial console, or **left and right held together 3 s (at most
15 s), then let go**, the middle button untouched: a restart into one normal try. If that boot
fails too, it is straight back to safe mode (the counter is still at 3), no three more tries. A
healthy normal boot clears everything; so does a new image. The gesture cannot happen by
accident and does not fight the boot's own button rules: it fires on the release, so nothing is
held when the board restarts (KEY held at boot forgets the hub; BOOT is a strapping pin), the
middle button is the PMIC's power key (touching it cancels the gesture), and a pair held longer
than 15 s is a weight, not a person. It exists only in safe mode.

**Serial** (handled on the console's own thread before its table, so they work in a halt and
when the main loop is stuck):

```sh
./with-env.sh ./flash.sh --send "safe-mode" $PORT 3             # the boot line again
./with-env.sh ./flash.sh --send "safe-mode next" $PORT 3        # the next boot comes up in safe mode
./with-env.sh ./flash.sh --send "safe-mode fail network" $PORT 3  # the next 3 normal boots panic there
./with-env.sh ./flash.sh --send "safe-mode fail touch 1" $PORT 3  # … once
./with-env.sh ./flash.sh --send "safe-mode fail off" $PORT 3
./with-env.sh ./flash.sh --send "safe-mode clear" $PORT 3       # counter, blame, wish, test failure
./with-env.sh ./flash.sh --send "reboot" $PORT 30               # from safe mode or a halt: one normal try
```

`status` adds `NUM|status_boot|reset=…|mode=…|suspect=…|fails=…|stage=…|last=<stage>:<how>|ask=…|test=…|halts=…|boots=…|off=…|soft=…|audio=…`.
At boot: `NUM|boot|reset=…|start=<PowerOn|Lost|NewImage|Kept|Counted>|image=…|…` and, in safe
mode or a halt, `boot: SAFE MODE` / `boot: HALT` with the suspect and what is off.

**With updates over the air** (ADR 0015, built in #186: [Updates over the air](#updates-over-the-air-186)): a new image boots
`PENDING_VERIFY` and proves itself with `shrimp_core::boot::proven`: **healthy (the same
function) and** `welcome` over `NK` from its pinned hub, within 2 minutes (`PROOF_MS`). Healthy
needs 60 s, so the proof comes between 60 and 120 s. An image that dies before is rolled back by
the bootloader at its **first** fault reset, long before the counter reaches 3; the image before
then finds a record written by another image and starts from zero (the rollback was the fix). So
rollback comes first, and safe mode is for an image with nothing to roll back to (proven, then
broken by something it meets later: a setting, a pinned hub, a part). Two rules for the OTA
work: safe mode never marks an image valid (it may run on a pending image only when the owner
asked for it), and in safe mode the link stays up so the update that fixes it can arrive (the
safe card stays while it does: the update screen shows only in normal mode). The 64 KB `coredump`
partition the ADR reserves is where a crash's backtrace goes next
(`CONFIG_ESP_COREDUMP_ENABLE_TO_FLASH`, with the new table): `status` can then say what
crashed, not only in which stage.

**Not changed:** `EspDefaultNvsPartition::take()` erases an NVS partition that is full or of a
newer version and starts again (esp-idf-svc's own rule): the device then boots, but with a new
key and unpaired. The panic handler stays ESP-IDF's default (print, restart).

## Keys and pairing by hand

ADR 0009, step 1. The hub side (`openshrimp device add/list/remove`, `--lan`) is in
[hub.md](hub.md); the wire format and its test vector in `packages/protocol/README.md`
("Sign-in"; `shrimp-core`'s `sign_in` module passes the vector in the root gate).

- **The key:** at the first boot the board draws a 32-byte Ed25519 seed from the hardware RNG
  and stores it in NVS (namespace `shrimp`, key `seed`). It draws **after Wi-Fi has started**:
  the C6's RNG is a true RNG only while the radio runs (or the ADC entropy source is on, which
  the firmware switches on around the draw in a build without Wi-Fi). A seed is refused and
  drawn again when it is constant (all zeros, all `0xff`), its public key is a small-order point,
  or a test signature does not verify; a stored seed that fails these checks is replaced. Pure
  Rust (`ed25519-dalek` with the precomputed tables, in `shrimp-core`): about 150 KB of code,
  67 ms to draw and store, **28 ms to sign** at 160 MHz.
- **Not protected:** no flash encryption, no eFuses, so anyone with the board and a USB cable
  can read the seed: ADR 0009 accepts that (a login, not a vault). Revoke a lost board with
  `device remove`. Erasing NVS (`espflash erase-region 0x9000 0x6000`) gives the board a new key
  at its next boot, so it has to be paired again.
- **The log:** every boot prints the fingerprint (`keys: fingerprint 21fe-31df-a154, hub …`) and
  one line with the whole public key, `KEY|<43 characters>|fingerprint=…`. `flash.sh` turns
  that line into the pairing command and writes `KEY|<key>|…` to the redacted log; it is the only
  place the whole key appears.
- **Pair by hand:** flash (or `--monitor`, or `--send key`), and `flash.sh` ends with

  ```
  board key (fingerprint 21fe-31df-a154); pair it with your hub:
    openshrimp device add desk <public key>
  ```

  (`OPENSHRIMP_DEVICE_NAME` names it; default `desk`). Run that against the hub (from the repo:
  `nix develop -c bun run hub device add desk <key>`, with the hub's `--config-dir` if it has
  one). The board shows "Not paired" with the same fingerprint until then, and comes in at its
  next try. `device remove` closes its connection within about a second (the hub's poll) and
  the board shows "Not paired" again.

- **One hub per board:** the board remembers the hub id of the first hub that lets it in (NVS
  key `hub_id`, logged as the first 4 bytes in hex, `keys: bound to hub a0a1a2a3`) and signs for
  no other: a challenge with another hub id gets no `hello`, the log says `OTHER HUB`, the
  screen "Other hub". This stops a hub the board happens to reach from making it sign in
  elsewhere (protocol README). A hub that loses its config dir gets a new id and counts as
  another hub.
- **Forget the hub** (to pair the board with another hub, or a hub with a new config dir), the
  key stays:
  - hold **KEY** (the **right** one of the three buttons, GPIO 10) while the board boots, for 3 s,
    then let go (the boot screen stays meanwhile; a button still held after 15 s is stuck and
    forgets nothing, `keys: KEY still held after 15 s`), or
  - the serial command `forget-hub`: `./with-env.sh ./flash.sh --send forget-hub $PORT 10`.

  The next hub that lets the board in becomes its hub.

## The encrypted link and pairing (#132)

ADR 0010 with its amendments; the device side step by step in [link.md](link.md); the plan and
the sessions are host-tested in `shrimp_core::link` (feature `link`, the firmware's).

**Which connection, from what is stored** (`shrimp_core::link::Plan`):

| The board has                                                                                                                                                                | It connects                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| no pinned hub (paired the old way, or forgotten)                                                                                                                             | **version 2, exactly as before** (`/device`, the challenge, a signed `hello`); flashing this firmware changes nothing on the wire                                           |
| no pinned hub, and the hub says `pairing {open: true}` (sent to signed version 2 devices when `openshrimp device pair` opens a window, and after `welcome` while it is open) | leaves version 2 and asks to pair (`/device?v=3`, `NX`) up to 5 times, 2 s apart; no answer: back to version 2, notices ignored for 20 s                                    |
| no pinned hub, version 2 refused (`not-paired`, `sign-in`, …)                                                                                                                | looks for a window: asks to pair every 2 s (6 s after a minute), version 2 again every 10th try (a key added by hand still gets in); "Not paired · on the hub: device pair" |
| a pinned hub (`h0_id`, `h0_key`, `h0_name`)                                                                                                                                  | **`NK` only** (`/device?v=3`). Never version 2 again until the hub is forgotten                                                                                             |

**Pairing on the board:** frame 1 (`NX`), the hub's frame 2 (its key and name), then a fresh
code from the hardware RNG (radio on) on the panel: black, the hub's name in the byline, the six
digits (P2, with the QR code of the pairing address; #147). `openshrimp device pair` asks for
them; "Checking the code", then `pake-confirm` is checked before the board sends `pair` (signed
over `h`); `paired` pins the hub (NVS) and the board reconnects with `NK` after 1.5 s while the
celebration and the hand-over play (8.3 s in all). A wrong code: "Wrong code" for 2 s, then the
new code ("2 of 3"); three in a row: a board that has version 2 goes back to it (notices ignored
for a minute), a board that looks stops ("Pairing paused · Press or tap to retry": any button or
a tap). The serial command `pair-code` prints the code while it is on screen (for setup at the
cable without eyes on the panel); nothing else prints it.

**Pinned:** `NK` to the pinned key; frame 2 must verify and name the pinned hub id, then `hello`
(v 3) signed over `h`, sealed. The hub closes before frame 2 (another key: its config dir was
replaced, or someone in the middle), or frame 2 does not verify: **"Can't verify · hold KEY at
boot"**, tried again every 2 s, never in clear text. A hub that answers `?v=3` in clear text:
"Hub too old" (every 5 s). `not-paired` over a verified `NK` link (`device remove`): the pin is
forgotten and the board looks for a window. **The way back** from either: forget the hub (the
serial `forget-hub`, KEY held 3 s at boot, or **Forget** in "This shrimp" behind the control
centre's hub tile, after "Forget <hub>?"; #147): back to version 2. A hub refuses version 2
for a key it paired by code (ADR 0010, amendment 33), so a forgotten board shows "Ready to pair"
and pairs again with `device pair` (same key, same name); only a key added by hand
(`device add`) still gets in over version 2.

**NVS** (namespace `shrimp`, `shrimp_core::link::store`, host-tested against the desk board's
keys): pairing **adds** `h0_id` (16 bytes), `h0_key` (32), `h0_name` and never writes `seed`,
`hub_id`, `settings` or the Wi-Fi driver's namespace. `h0_id` is written last and removed first,
so a power cut leaves the board unpaired, never half paired. Firmware from before #132 reads none
of the new keys: **a downgrade boots and connects the old way** (version 2 with `hub_id`, its key
still in `devices.json`), and an upgrade again finds the pin.

**Threads and memory.** Both handshakes run on the link thread (`link.rs`). A job ends after
frame 2 for `NK` or when pairing ends for `NX`. The C6 creates a task with a 12 KiB stack per
job. On the S3 one task with a 16 KiB stack waits for jobs from the start of networking.
The frame channel and generation belong to a single socket on both chips. After `NK` the main loop sends the
sealed `hello` and owns the link: every message is sealed under the socket's lock (main loop,
audio task) into a buffer kept with the socket, and opened in place into a buffer `Net` keeps
(no allocation per message once grown).

**Closing the link** (#297). A peer can stop reading while Wi-Fi stays up. After removing
the shared socket, both boards stop the WebSocket task before dropping the client.
Otherwise `esp-idf-svc` calls `esp_websocket_client_close` on a running client. In component
1.8.0 the send can wait forever before its timeout starts. Only the restart into an update
needs a close handshake. It budgets 3 s for the sender lock, a timed CLOSE and the reply.
`NUM|ota|restart|closed_clean=true` means the board saw a close frame from the hub.
An unanswered close still leads to the planned restart. After an explicit stop,
`esp-idf-svc` can log `WebSocket close failed during drop: ESP_FAIL` because the task
has already ended.

**Reproduced on S3** (#297, 2026-12-16). A temporary loopback WebSocket peer accepted the
upgrade and stopped reading with Wi-Fi up. Send 662-byte synthetic frames through
`send_audio` until the socket stays non-writable for 100 ms (13 frames here). The old
`esp_websocket_client_close(handle, 5000)` call triggered the main watchdog at 30 s.
Three `abandon` calls on successive full connections took 884–887 ms each and the board
reconnected each time without resetting. The update close returned false at 3004 ms with
a full socket and at 3000 ms with a silent peer, and true at 7 ms with an echo. These
are measurements of the close path alone, with no microphone or actual update involved.

**The watchdog** (the device review): from the main loop's start the task watchdog watches the
main task as well as the idle task, with a 30 s time-out, and a task that does not check in
restarts the board (`NUM|wdt|main|…` at the start; ESP-IDF's settings until then). The loop
checks in at least once a second. Before, the watchdog only printed, and a main loop that hung
left the board frozen until its power was cut.

**Measured on the board** (#132, 2026-12-10, the desk board on the user's hub over the LAN,
the screen on, release build `0.1.0+104ee0f`):

| What                              | Measured                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `NK`, the device's work           | frame 1 45–48 ms; frame 2 + `hello` signed over `h` 69–70 ms                                                                                |
| `NK`, socket open → `welcome`     | 248–296 ms (5 connects)                                                                                                                     |
| Pairing, the device's work        | frame 2 46 ms (the code drawn), `pake-reply` 89 ms, `pake-confirm` checked + `pair` signed 47 ms                                            |
| Link thread stack (of 12,288 B)   | `NK` 9,460–9,600 B; pairing 9,860 B                                                                                                         |
| Free heap                         | 128 KB at rest (version 2 before: 129–133 KB); a handshake dips it by about 4 KB; 105 KB while listening; the boot's low point 88.6–93.6 KB |
| Reconnect after `wifi-drop`       | 6.2 s and 7.0 s from the drop to `welcome` (#126 on version 2: 6.8 s)                                                                       |
| Reconnect after a hub restart     | 1.8 s from the close to `welcome`                                                                                                           |
| Moves (the #126 bench, `speed=2`) | as before or better: split 20.8 fps, ask leaving 20.8, full screen 22.9, peek 30.4 (PR #134)                                                |
| Flash                             | app image 5,053,728 B (+224,112 B against `2b708e1`): 60.2 % of the partition                                                               |

**Numbers in the log:** `NUM|link|nk|frame1_us=…|frame2_and_hello_us=…`, `NUM|link|nk_up|…`,
`NUM|link|nx|frame1_us=…`, `NUM|link|pair_step|n=…|us=…` (frame 2, the PAKE, the confirmation and
`pair`), `NUM|link|pair_end|…|session_ms=…`, `NUM|link|ended|attempt=…|ending=…|next=…`, and
`status` gains `attempt`, `encrypted`, `pinned`.

**Serial commands:** `console.rs` reads lines from the USB serial port (the USB-Serial-JTAG
driver, next to ESP-IDF's console, which still writes the log). They stay in release builds:
they are harmless, and agents and the playtest use them.

| Command                            | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `forget-hub`                       | forget the hub the board is bound to and the hub it pinned at pairing (the key stays): back to version 2                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pair-code`                        | print the pairing code (`PAIR\|code=…`), only while the pairing screen shows it (the owner at the cable); otherwise `PAIR\|no code on screen`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `key`                              | print the `KEY\|` line again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `press <button> [long\|hold=<ms>]` | a press of `top`, `middle`, `bottom`: the button's down edge now and its up edge after the hold (timed by the main loop: a thread per press leaked about 200 bytes each on ESP-IDF, 70 KB in the first soak) (60 ms; `long` 1200 ms; `hold=` 1 to 15000 ms), the same two edges a real button sends, so a hold of any length runs exactly as a finger would; also by place (`left`, `right`), by what it does (`up`, `select`, `down`) or by pin (`boot`, `pwr`, `key`). `top` = `left`. The first press on a dimmed or dark screen only wakes it, as a real one |
| `wifi-drop <seconds>`              | disconnect the station for 1 to 600 s, then let it rejoin: link loss without touching the network                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `status`                           | one `NUM\|status\|…` line: link, screen, clock source, events waiting, answers, ticks, heap, idle state and brightness, battery                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tune key=value …`                 | the kept settings (below: `speed`, `ease`, `dim_after`, `off_after`, `bright`, `dim`, `fade`, `morph`, `poweroff`, `budget`, `dots`, `hold_tiles`; `tune reset` for the defaults) and the drawing switches for measuring moves (`nearest`, `fill`, `paced` 0/1, `floor` on/off, `fps`, `slow_fps`, `strip`; not kept). `tune` alone logs them all                                                                                                                                                                                                                |
| `bench`                            | render what is on screen again (not to the panel), timed by kind of command, plus synthetic fills                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `preview 480 480 <crc>`            | an image for the panel follows as binary chunks: sent by `preview.sh` ([Panel preview](#panel-preview-a-design-on-the-panel)), not by hand. `preview off` ends a preview                                                                                                                                                                                                                                                                                                                                                                                         |
| `firmware`                         | one `FW\|…` line, the update state ([Updates over the air](#updates-over-the-air-186)); read only                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

`flash.sh --send <command> $PORT [seconds]` sends one with `serial.py` (Python stdlib, no reset:
it opens the port without touching DTR/RTS, unlike `espflash monitor`) and logs the answer,
redacted, like the monitor:

```sh
./with-env.sh ./flash.sh --send "press bottom" $PORT 5
./with-env.sh ./flash.sh --send "press middle hold=2500" $PORT 5   # the tiles at 0.8 s, "Keep holding" at 1.6 s
./with-env.sh ./flash.sh --send "wifi-drop 20" $PORT 40     # the strip after 3 s, back in ~25 s
```

For a longer test keep one reader on the port and feed it commands (one agent at a time on the
port): a small stdlib script that opens it like `serial.py`, appends everything to a file and
writes the lines of a FIFO to the port. Never paste its raw output anywhere: redact it the way
`flash.sh` does (MAC, IPv4, SSID, key) first.

**Drawing:** 48-pixel column strips, right to left (the panel scans along x from right to left,
spike #22), two strip buffers of 46 KB in internal RAM, one rendering while the other is on the
wire. A strip whose display-list commands (grown by 2 px) are the same as last time is skipped;
where they changed in place (a clip that moved included), only the rows they reach are drawn.
The screen's black fill is left out (the rasterizer clears to black). While moving, strip `i`
(from the right) is not put on the wire before `i × 48 × 34.7 µs` after the frame's start, so
the write never runs ahead of the panel's scan; a full-scene frame is render-bound and slower
than the scan anyway.

**Flash:** the app image is about 5.4 MB (5,406,464 B for the desk build with the OTA spike,
secret-free, release, measured 2026-12-10), almost half of it the core's baked glyph bitmaps
(2.6 MB: 20 font sizes and 30 icons at about 15 sizes). `partitions.csv` gives the app 8 MB of the
16 MB; [ADR 0015](../adr/0015-firmware-updates-over-the-air.md) replaces it with two 7 MB update
slots (where every byte goes, and the headroom: its section 7). The desk board already runs the
two-slot layout since spike #155. A USB flash of a two-slot build must erase `otadata`
(`--erase-parts otadata`), or the bootloader keeps booting the slot an update chose; a build with
the factory table needs nothing extra.

**See what the board should show** without the board: record what the hub sends on its loopback
`/device` (one JSON message per line) and draw it with the same core,
`cargo run --release -p shrimp-render --bin messages -- <recording> <out.png>` (from the repo
root, stable shell). `--answer <widget>:<element>:<option>` draws a Choice answered on the board
(its "got it"); the "No hub" strip is a peek with the `~link` widget of `screens.rs`.

## Buttons

`buttons.rs` polls the three buttons on the top edge every 5 ms and debounces over 20 ms. What
each one does is **one table**, the core's `shrimp_core::buttons::TABLE` (host-tested), the same
for navigating and for answering, and the simulator's three buttons in the same order:

| Seen from the front (USB-C at the bottom) | Pin                 | Name     | Navigates                                          | Answers                        |
| ----------------------------------------- | ------------------- | -------- | -------------------------------------------------- | ------------------------------ |
| **left**                                  | BOOT (GPIO 9)       | `top`    | up: the pane above, the previous widget            | the first option (held 0.8 s)  |
| **middle**                                | PWR (PMIC, GPIO 18) | `middle` | select / back; held: the control centre, power off | nothing                        |
| **right**                                 | KEY (GPIO 10)       | `bottom` | down: the pane below, the next widget              | the second option (held 0.8 s) |

**The order is confirmed** by the first playtest on the board (#58): the log said `boot` for
the left button and `key` for the right one, and an ask answered with the left button took the
first option. What looked mirrored was one rule of the hub's OS: with **nothing open in a stack**
(an even split), its `top` opened the _last_ pane. #59 bridged that on the board; the OS now
opens the **first** pane on `top` and the last on `bottom`, so the board sends the names as they
are in every state (#60: flash it only against a hub with that OS change).

**One clock for every press** (#69, the core's `press`, host-tested): `buttons.rs` sends each
debounced edge (`Event::Edge`), the main loop feeds it to `shrimp_core::press::Presses` with the
time and draws what its `view` says. Every edge is logged (`button: key (right) down`), every act
as `NUM|press|<act>|uptime_ms=…`.

| Held for    | Middle (PWR)                                                                                                                    | Left or right, where a hold means something                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| under 0.3 s | the release is a short press (navigation, to the hub)                                                                           | the same                                                                                             |
| from 0.3 s  | the hold mark under the button (the app icon; the back arrow when the hold began in the control centre); a release does nothing | the mark with the check; the option fills; putting away: the mark with its glyph and the hold's word |
| 0.8 s       | the control centre opens (or closes if open): `tune hold_tiles`                                                                 | an answer acts, the button still down; putting away is armed and acts on the release (below)         |
| 1.6 s       | "Keep holding to power off" with its bar (twice `hold_tiles`); letting go: the tiles                                            |                                                                                                      |
| 0.75·T      | "Off": decided, letting go no longer stops it (at least 1.2 s before the power-off)                                             |                                                                                                      |
| T − 0.3 s   | the power-off (`tune poweroff=real`), or its dry run                                                                            |                                                                                                      |

T is the PMIC's power-key time, read at boot ([Power off](#the-hold-and-power-off)): 6 s on the
board, so "Off" at 4.5 s and the power-off at 5.7 s: "Off" shows 1.2 s (#94; T − 1 s before,
0.7 s of "Off", too short to read). While one button is down the others are
ignored.

**A long press acts on the widget you look at** (decided when the button goes down, so the hold
shows at once): left or right on an unanswered ask whose buttons show (the core's
`input::button_choice`: the focused ask, the open pane of an accordion, a half pane when it is the
only ask showing buttons) picks the first / second option at 0.8 s: "got it" at once and `choose`
to the hub. **Left on anything else you look at puts it away** (round 9, #251; the core's
`shelf::looked_at`: the only pane, or the clearly largest one; `shelf::put_away` says how): the
hold is `press::Hold::Release`, the first step of a ladder. From 0.3 s the byline's time says
"Dismiss" (a notice, or a grid whose agents are all done) or "Hide" (calm, working, a grid with an
agent at work), and the mark carries the check or the arrow down (`control::push_mark_glyph`,
`holdHide`, baked at the mark's 14 units only). At 0.8 s it is armed (the ring whole, nothing
sent); when the button goes up after that the firmware sends `dismiss` for the widget (the hub
dismisses or hides it), unless the widget went or would now go another way
(`input: … changed under the hold; not put away`). Letting go before 0.8 s does nothing. A hub
that does not say `shelf` in its `welcome` (older than #251; `Hub::shelf` is 0) gets only a
notice's `dismiss`: a living widget then has no hold. Before #251 a notice's hold sent a long `top`
at 0.8 s; the hub's OS still takes that from older firmware. **The ladder's second step opens
the shelf** (#252, `shelf::left_hold`): to a hub at `shelf` 2 with something on it (the scene's
`shelf`), the hold is `Hold::Ladder`. Letting go between 0.8 and 1.6 s puts away as above; held on,
the ring runs again with the shelf's glyph (`View::shelf`, `shelf::mark_glyph`: `holdShelf`) and at
1.6 s `Act::Shelf` sends the `shelf` event while held (`input: top held: opens the shelf`); the
release after it does nothing. Where nothing is looked at (an even split, the empty screen) the
hold is `Hold::Shelf`: the shelf at 0.8 s, the mark with the word "Shelf" (`shelf::mark_word`,
`control::push_mark_word`). **On the shelf** (`os:shelf`, a grid the hub defines while it is
open) left and right step the pointer as on any grid, and middle sends `choose` on `os:shelf`
with the pointed item's id (`Hub::shelf_choice`, no `rev`): the hub brings that widget back. The
item middle went down on is remembered (`middle_on`); if a patch moved the pointer before the
press ends, the press is dropped (`input: middle dropped (the shelf changed under it)`). While the
device steps the shelf (a button or a tap on the roster) it sends `shelf` again at most every
10 s (`shelf::InUse`: the hub restarts its 60 s), and opening the tiles over it (a middle hold,
the top-edge flick) sends `shelf` with `open: false` (the hub closes it). Anywhere else (right on what is not a question, an even split with nothing on the shelf,
the tiles) nothing shows and the release is a short press however long it took. **Short presses
always navigate**: the rule of #35 that a short left / right answered a lone ask is gone. Long
middle is the device's and never sent.

What a press does, in this order:

0. **A preview shows:** the press ends it and does nothing else.
1. **A dimmed or dark screen:** the down edge wakes it; released early the press does nothing
   else; the middle hold counts on (the tiles at 0.8 s from a dark screen).
2. **The control centre is open:** short presses are its own (below); nothing goes to the hub.
3. **The hub's scene:** short presses go to the hub as
   `{"t":"event","kind":"button","button":…,"press":"short","n":…}`; long presses as above.
   **Except on a grid shown alone full screen** (#215, the core's `Scene::alone_full`): a short
   left or right steps the grid's pointer on the device (`Hub::step_pointer`,
   `input: … steps the grid's pointer`), the hero and the bar morph in place; at the first or
   last item, or when the grid shows text rows (up to three), the press goes to the hub as
   above, which pages to the neighbouring widget. The pointer is the device's (never on the
   wire): a `define` or `patch` puts it on the item that changed last (`Widget::carry_pointer`).
   **The middle button there opens the pointed item** (#222, `Hub::toggle_open`, `input: middle
opens the grid's item`): the single press, once the double press's window has passed, goes
   to `Hub::press` first. The item shows full screen as an ordinary agent widget built on the
   device from its fields (`Widget::opened`; `Hub::drawn` gives it to the drawing in the grid's
   place), on the grid's calm surface; left and right open the neighbouring item (at the ends
   they go to the hub as above), and middle again goes back to the grid. A scene that does not
   show the grid alone full screen, the item leaving, or the grid falling to text rows closes
   it. Holds, the idle rules and touch still see the grid as sent (`Hub::widget`).
4. **No hub on screen** (boot, "no hub", a refusal): short presses are only logged; the middle
   hold still opens the control centre.

**Events are numbered** (from a random start per boot) and kept until the hub's `ack`
(`shrimp_core::input::Outbox`, the lab's `device/state.ts` rules). A press made while the link
is down waits; after the next `welcome` every event still fresh is sent once more, at most twice
in all. A button press is fresh for 10 s (the lab's `RESEND_WITHIN_MS`: a press a minute ago is
not news, `input: a … press older than 10 s was not sent`), an answer for 120 s; an answer that
never reached the hub is dropped and the Choice can be answered again. The hub ignores numbers it
has seen.

**Hold KEY (the right button) at boot for 3 s** still forgets the hub (above); the button driver
starts after it and ignores a button that is already held.

## Touch (#145)

Round 7's **B · direct, as flicks** (the rules: [the design README](../design/README.md#touch)).
`src/touch.rs` drives the panel's controller; the core decides (`shrimp_core::touch`: the
recogniser, the hit areas, the rule set, the CST92xx report), so the simulator does the same.

- **The part:** a Hynitron CST9220 (the board's controller says so itself; Waveshare's board
  code names it CST9217: one CST92xx protocol) at I2C **0x5A** on the PMIC's bus (SDA 8,
  SCL 7, 100 kHz), **INT = GPIO 5** (a falling edge per report), **RST = GPIO 11**. Sources:
  Waveshare's board code for this board (`XiaoZhi-v2.2.5/main/boards/waveshare/esp32-c6-touch-amoled-2.16/`:
  `esp_lcd_touch_cst9217`, `TP_INT_GPIO 5`, `TP_RST_GPIO 11`, `swap_xy`, `mirror_y`), its Arduino
  example (`08_LVGL_V8_Test/lcd_touch.cpp`: the report and the mapping written out), Waveshare's
  `esp_lcd_touch_cst9217` component and LilyGo's SensorLib `TouchDrvCST92xx` (the command
  registers, sleep, the read acknowledge); spike #88 saw the chip answer at 0x5A.
- **The report:** write `D0 00`, read 10 bytes (one point and the header): byte 6 is `AB`, byte
  5's low bits count the points, a point's low nibble `06` touches, x `b1<<4 | b3>>4`, y
  `b2<<4 | b3&0F` (the controller's axes). Then `D0 00 AB` is written (SensorLib's
  acknowledge; `tune touch_ack=off` drops it). On the screen: x = 479 − y_raw, y = x_raw
  (`Map::BOARD`, both Waveshare sources agree; `tune touch_map=<0…7>`: bit 1 swap, 2 mirror x, 4
  mirror y).
- **The task:** sleeps on the interrupt (a FreeRTOS notification from the pin's ISR), reads the
  report and feeds the recogniser. `Event::Touch` carries down, gesture and cancel decisions
  plus the samples between them. Nothing is read per frame. With a finger down and no interrupt for
  80 ms it reads once more (a missed lift must not leave a contact down). At start: a reset (low
  20 ms, then 100 ms), the command mode for the chip's id, resolution and check code (logged as
  `touch: CST9220 at 0x5a …`), a reset again.
- **The main loop:** touch events do not clear the layouts a move reuses. A contact down wakes a
  dimmed or dark screen and does nothing else (`Idle::touch`), is ignored while asleep by the
  Sleep tile (the controller sleeps then: command mode, `D1 05`; a reset wakes it), ends a
  preview, and on a live option shows it pressed (the hold's fill, whole). **Live** (the device
  review, `touch::live`): nothing moves, and the scene and the option's widget stood still for
  0.4 s **before the finger landed**: an ask that arrives, moves or changes in place under a
  resting finger answers nothing (`input: … changed under the finger; not answered`). A held
  left or right does not answer an ask that changed while it was held either. A gesture goes to the tiles (`touch::rules::control`), the overlay
  (`Overlay::touch`) or the scene (`touch::rules::scene`: `tap`, `choose` with "got it",
  `button top|bottom`, `dismiss`); a flick down from the top band opens the tiles from anywhere.
  A sideways flick sends `dismiss` for what the hold of left would put away (`Scene::shelf`: the
  hub's level, so an older hub gets only notices); on a question it does nothing. A flick right
  that starts in the left edge band (`touch::SHELF_BAND`, where the hint is) sends `shelf` instead
  where `shelf::opens` (#252: `TouchAction::Shelf`), and nothing elsewhere: it never puts away. On the shelf a tap on the hero or on the
  pointed icon sends its `choose` (`TouchAction::Bring`); another icon points.
- **The grid's roster** (#223): on a grid alone full screen with a pointer
  (`Hub::pointer_grid`, given to the rules as `Scene::grid`) a tap on a roster icon or "+N"
  points at its item on the device (`TouchAction::Point`, `Hub::point`: the bar and the hero
  morph as after a step), a tap on the pointed place or on the opened item is the grid's middle
  (`TouchAction::Open`, `Hub::press(Middle)`). A flick goes to `Hub::press` first, as a short
  left or right does, and to the hub only when that is false. None of it reaches the hub. The
  hit test lays the grid out once per tap and reads the icons' places off its draws
  (`touch::target::roster_at`): nothing per frame, no list of places.
- **The hold's word:** left held to put away shows "Dismiss" or "Hide" where its byline's time
  was (`control::push_hold_word`), from 0.3 s, as `control-centre.md` drew "Seen".
- **Serial:** `touch tap <x> <y>`, `touch up|down|left|right [<x> <y>]`, `touch edge` inject a
  gesture (a contact down first) without a finger, in design units. `tune touch_log=on` logs
  every report.
- **The log:** `NUM|touch|down|x=…|y=…|raw=…` per contact, `NUM|touch|gesture|…|contact_ms=…`,
  `NUM|touch|frame|<what>|contact_to_frame_ms=…|gesture_to_frame_ms=…` at the first frame drawn
  after a gesture acted (the latency), `NUM|status_touch|touch_reports=…|touch_downs=…|touch_errors=…|touch_stale=…|touch_ints=…`
  with `status`.

**To verify on the board** (built without one; the first night window):

1. The chip answers and says `CST9220` (the board's own answer; the code knows `9217` too); `status_touch` shows reports and interrupts
   only while a finger is on the glass (none at rest: the interrupt, not a poll).
2. The orientation: a tap at the top left logs `down` near (0, 0), at the bottom right near
   (240, 240); if not, find the bits with `tune touch_map=` and fix `Map::BOARD`.
3. A lift always reports (`touch_stale` stays near 0); whether the acknowledge write matters
   (`tune touch_ack=off`, then taps and flicks again).
4. Touch latency: contact to the first frame of the move (`NUM|touch|frame|…`), the pressed
   option within two frames; frame pacing of the moves against #138's numbers with the touch
   task running; free heap (`status`); false touches while idle for 15 minutes
   (`touch_downs` before and after); the wake (a touch on a dark screen only wakes; after the
   Sleep tile only a button does).
5. The top edge's band of 4 mm and the overlay's pills by finger (needs the user).

## Shared checklists (#369)

C6 and S3 share [the same adapter](../../crates/shrimp-firmware/src/checklist.rs).
The [core guide](core.md#focused-checklist-in-the-core-365) covers layout and paging.
The [wire contract](../../packages/protocol/README.md#checklist-edits) is unchanged.

- The pinned handshake waits for the touch task to identify a supported controller and
  enable its interrupt. Safe mode, a missing driver or an older hub gets no row echo.
  Only after sending the sealed hello on that socket does the main loop install the
  receipt. It applies network messages in order through `Hub::receive` before touches.
  An unreadable or lost frame ends the link. A new connection starts with full definitions.
- At rest the focused list bypasses the layout cache and content morph. Keep its receipt
  with the display list through the position dots and `Screen::show`, which waits for the
  last strip. Rest starts then, or at the end of a wake fade. The 400 ms must precede
  the down interrupt. Redrawing the same page preserves its age. A local cover, dim,
  sleep, hold, button or transition invalidates the hits. Redraw after the last cover
  leaves, including a sinking overlay. The wake contact cannot edit. A hold keeps the
  selected page visible without hits. Until the replacement frame settles, a tap on
  the old row area cannot pass through to the new pane.
- The driver stamps samples at the interrupt. At most eight intermediate reports wait
  in the event queue. A gap, a read or acknowledge failure, a recovery poll or a report
  delayed by 80 ms cancels the edit. An unreadable report blocks all touch gestures
  through a confirmed lift and the palm quiet interval. The serial gesture simulator
  can navigate but cannot edit rows.
- A press uses one encrypted write on its original socket. No retry or outbox entry.
  Only hub drawings move the checks. A conflict or unknown result borrows the byline for
  three seconds. A failed send or ten seconds without confirmation forces a reconnect.
  The last page stays readable during the grace period, without offers or hits. The
  usual reconnecting strip and sleeping card still take their turns.

Run `nix develop -c cargo test -p shrimp-core --test checklist` at the root. The
[board traces](../../crates/shrimp-core/tests/checklist/firmware.rs) include an in-memory
encrypted peer and a failed socket write. Rebuild both targets and run
[`stack-check.py`](#stacks-283). There is no extra frame buffer or task stack.
The receiver holds at most eight drawings and four visible hits. The offline page
adds only a page offset to the hub’s existing last picture.

**Still to playtest on both boards** with a synthetic eight-row list and duplicate labels

1. Check both pages, including reopening a completed row, boundaries, rapid taps,
   out-and-back motion, a second finger, flicks, side buttons, shelf, split and peek.
   Compare ordinary lifts against `touch_stale` and check for missed interrupts.
2. Hold a finger through a concurrent edit, stacked controls and talk, sleep and wake.
   Lose the link during a press and after sending it. Check the byline, the reconnecting
   strip and the fresh rest interval. Confirm the hub never sees a replay.
3. Record free heap, its low point, stack minima and frame timing during bursts of
   patches and page turns. The ELF checker cannot measure runtime high-water marks.

## The control centre

The middle button held 1 s opens it (#69, the design's `control-centre.md`, boards
`Cc2*.png`); the core's `control` draws it as plain display lists, so it works with no hub,
while not paired and over the pairing screens. `cargo run --release -p shrimp-render --bin
control -- out.png` draws every screen on one board (the same lists the board draws).

- **Six tiles** (54 units, 9 apart, from 30 / 54): Sleep, Battery, Brightness, Clear, Hub, Power
  off. A ring of 3 marks one, the line under the grid names it and says how it stands. Left and
  right move the ring (round the ends), a short middle presses the tile. It always opens on
  Sleep.
- **Sleep:** the idle state off at once (`Idle::sleep`, the usual fade), the tiles closed; any
  button wakes on what was there before (that press only wakes).
- **Battery:** the tile carries the percent (or a bolt while charging); middle opens the
  detail (the percent at 72, "charging"); no time left (no estimate yet). Read from the PMIC when
  the tiles open and every 5 s while open.
- **Brightness** 25 / 50 / 75 / 100 % steps round on middle and is the kept setting (`bright`
  64 / 128 / 191 / 255), saved at once and applied live; the step shown is the nearest to the
  kept value, so `tune` still sets any value.
- **Clear** (design round 9, #255) took Speed's place: a cross and the number of widgets on
  screen (this connection's scene, one that came since the `welcome`: `Hub::live_scene`,
  `Scene::on_screen`, those waiting for room included); the line says what it takes, "5 of 6"
  (the scene's `clearable`). Middle (or a tap) sends the hub `clear` and closes the tiles (never
  sent again after a reconnect, and dropped unacknowledged after 10 s, as a press:
  `input::Outbox::resend`); the scene is shared, so it clears every shrimp's screen; the hub puts everything away (finished: dismissed; alive: hidden;
  an open question: spared). Without a live link, or from a hub whose scene carries no
  `clearable` (an older one, which would refuse the event), it is muted ("nothing to clear") and
  a press does nothing. **Speed** is no longer on the device: set it over USB with
  `tune speed=<0.5…4>` (2 by default; the tiles' old steps were 1.25, 2 and 3) until the phone's
  page for this shrimp can (#182).
- **Hub:** Wi-Fi bars (RSSI ≥ −55, −65, −75 dBm: 4, 3, 2, else 1; none without Wi-Fi), a cross
  badge without the hub; the line says "Hub · connected", "No hub · joining Wi-Fi" / "looking for
  it", "Not paired · key 28c9". Middle opens "This shrimp": hub, Wi-Fi, the key's fingerprint, the
  version. The welcome carries no names and no time zone, so the tiles show "ShrimpOS" where the
  design has the device's name and no clock (a protocol change, later).
- **Power off:** middle opens the OS's own ask "Power off?" (a local widget on orange, Cancel and
  Turn off), answered like every ask: hold right Turn off, hold left or a short middle Cancel.
  Turn off shows "Off" for 2 s, then the power-off.
- **It closes** on the middle hold (1 s), after 20 s without a press, with Sleep and when the
  screen goes dark by itself. No press goes to the hub while it is open; the "No hub" strip does
  not rise over it.
- **An ask arriving meanwhile** (a widget newly wanting attention) shows as its peek over the
  bottom edge (orange for an ask); no tile answers it. Leaving lands on it: if it still peeks,
  or settled where the hub's middle focuses it (the pane you look at, or an even split), the
  device sends one short middle and the hub shows it full screen.
- **Idle underneath:** the dim and off timers keep running and every press restarts them; the
  tiles close after 20 s, long before the 2 minutes to dim, so they do not dim while open (unless
  `dim_after` is under 20 s). When the screen goes off, the tiles close.
- **Frames** (on the board, #69; `NUM|os_frame|<kind>|draw_us=…`): opening is a cut, one full
  redraw of 52 ms (10 strips); a ring move 30 to 45 ms; the confirm 47 ms; the bar of "Keep
  holding" 2 to 5 ms a frame at 30 fps (2 strips); "Off" 33 ms.

## The hold and power off

- **T, the PMIC's power-key time:** AXP2101 REG 27H bits 3:2, OFFLEVEL (00: 4 s, 01: 6 s, 10:
  8 s, 11: 10 s; bits 5:4 IRQLEVEL, 1:0 ONLEVEL). REG 22H bit 1 lets a long press power the board
  off, bit 0 picks restart instead. **On the board (#69): REG 27H = 0x14** (OFFLEVEL 6 s, IRQLEVEL
  1.5 s, ONLEVEL 128 ms), **REG 22H = 0x06** (long-press power-off on, power-off not restart). The
  firmware reads them at boot (`NUM|pmic|power_key|…`) and writes neither: 6 s is the design's
  recommended T. The steps take any T from 4 to 10 s: "Off" at 0.75·T but at least 1.2 s before
  the power-off at T − 0.3 s (on a 4 s chip at 2.5 s), "Keep holding" at twice `hold_tiles` but
  at least 0.5 s before "Off" (`shrimp_core::press`, every T and `hold_tiles` host-tested).
- **The power-off:** REG 10H bit 0, "Soft PWROFF" (datasheet V1.4, 6.13.2.7: write 1, self
  clearing), set read-modify-write. On the board REG 10H reads 0x34 (bits 5, 4, 2: internal
  discharge, PWROK restart, PWRON 16 s shutdown), so the write is 0x35. If it ever hangs, the
  PMIC cuts at T itself.
- **`tune poweroff=dry|real`** (kept, default `real`): `dry` runs the whole sequence, shows
  "Off", logs `NUM|power_off|dry|reg10_read=0x34|would_write=0x35`, keeps "Off" for 1 s and
  returns to the scene. Test holds over 5.7 s and the power tile only with `dry`: nobody can press
  the button to turn a board on again remotely.
- **Measured** (#69, before #94's timings; dry, `press middle hold=7000`, from the down edge):
  the tiles at +1003 ms, "Keep holding" at +2001 ms, "Off" at +5000 ms, the power-off at
  +5701 ms. Expected since #94: +800, +1600, +4500, +5700. The mark's frames
  over the hub's scene: 12 to 15 ms each (2 strips, 120 rows) at 30 fps.
- **Not known yet** (only a person at the board can try): whether the board turns on again
  while the button is still held after the power-off (ONLEVEL is 128 ms), and how the real
  power-off feels.

## Dim and screen off

`shrimp_core::idle` (host-tested) keeps the panel's power state; `main.rs` applies it.

- **Active** (brightness `bright`, 255) → **dimmed** (`dim`, 48) after `dim_after` (2 min)
  without activity → **off** after `off_after` (3 min, the user's choice in #58), both counted from the last activity;
  0 means never; an `off_after` at or below `dim_after` goes dark without dimming. Brightness
  fades over `fade` (300 ms; the CO5300's 0x51 is one short command, sent every 20 ms of a fade).
- **Off** is the panel asleep, as spike #9 did it (confirmed on the board then): brightness 0,
  display off (0x28), sleep in (0x10). Nothing is drawn (no moves, no ticks); the link, the
  clock, the outbox and the hub's scene stay up. **Waking** sleeps out (0x11, 130 ms), draws the
  current scene in full while the display is still off, then display on (0x29) and fades up;
  the fade starts once that redraw is on the panel (`Idle::shown`), not at the press, so
  it is not spent in the dark.
- **Activity:** a button press (on a dimmed or dark screen the first press **only wakes**: not
  sent, answers nothing); a widget that **newly wants attention** (its status becomes notice or
  needs-you, or a peek rises) wakes the screen from dimmed or off; a widget **new on screen**
  restarts the count while active but does not wake. A **countdown on screen with under a minute
  left** keeps an active screen awake (it does not wake a dimmed one).
- **Not activity:** updates to widgets already on screen, a working agent ticking along (else the
  screen would never dim while an agent works), time values counting, the "No hub" strip.

The log says `NUM|idle|Dimmed|quiet_s=…`, `NUM|idle|Off|…`, `idle: panel off`,
`NUM|idle|wake|sleep_out_us=…` and `NUM|idle|shown|draw_us=…`; `status` has `idle=` and
`bright=`.

## The position dots

In full screen with two or more widgets the hub's scene carries `dots` (the statuses in paging
order and which one is in view; [ADR 0003](../adr/0003-device-protocol-and-controller.md),
amendment 2). The firmware draws them over its frame with `shrimp_core::dots` (#81; the design
in [design/README.md](../design/README.md#position-dots)) and keeps their clock itself:

- **All of them for 2 s** after a scene with another widget in view (a move), on arriving in
  focus, after a wake (from dimmed or dark) and when the tiles or the hold's screens close; then
  they shrink to nothing in 0.2 s (a frame every 33 ms) and only the asks stay. A scene that only
  changes a status (an ask elsewhere) redraws the dots without a new brief.
- **`tune hold_tiles=<ms>`** (kept, default 800, 500 to 1500, #94): how long the middle button
  is held to open (or close) the control centre; "Keep holding to power off" comes at twice
  that, the power-off steps stay tied to T. Applied from the next press.
- **The tiles' clock** (#94): the hub sends its time zone in `welcome` (`utcOffset`, minutes east
  of UTC, the hub process's zone: set `TZ` for the hub when its machine runs on UTC); the device
  adds it to its own clock (SNTP, else the hub's) and shows `HH:MM` above the tiles, redrawn at
  each minute while they are open. A hub without `utcOffset` (older): no time shows. The offset
  is the one at connecting: a summer-time change shows after the next reconnect.
- **`tune dots=brief|always|off`** (kept, default `brief`): `always` keeps all of them, `off`
  draws none. It applies at once.
- **Not over** the "No hub" strip (the hub's last scene with the strip is a stack) or the
  device's own screens.
- **Cost:** a dot that comes or goes changes its one command in place (a hidden dot is an empty
  rectangle), so `screen.rs` redraws only the rows of the dots in the rightmost strip: by the
  C6 estimate (`bench -- c6`) 130 to 156 rows of one strip, 0.2 to 0.8 ms of render a frame of
  the shrink, 20 rows for an ask's dot arriving; in a move's full frame they add 0.6 ms. The log
  says `NUM|dots_frame|compose_us=…|render_us=…|draw_us=…|strips=…|rows=…` for a redraw only the
  dots asked for.

## The shrimp overlay (talking, #118)

The hub's `talk` message drives `shrimp_core::overlay` (the design in
[design/README.md](../design/README.md#the-shrimp-overlay-talking)); the firmware wires it to the
buttons, the link and the frame loop. Flashed and measured on the board in #123 (below).

- **Opening:** a single middle press on the hub's scene (link up, no "No hub" strip) waits 250 ms
  (`overlay::DOUBLE_MS`) before it goes to the hub; a middle press going down inside that window
  opens the overlay, listening, sends `listen-start` and is swallowed (its hold clock does not
  run). Where a double press means nothing (the tiles, a dark screen, the overlay open, no hub)
  a press acts as before.
- **While it is open** every short press goes to `Overlay::press` (its events: `listen-end`,
  `talk` `dismiss` / `no` / `yes`), never to the hub's OS; left and right holds answer nothing
  (no option fills under it). The middle hold still opens the control centre and powers off;
  **a listen of this device ends there** (the device review): whenever the overlay cannot be
  seen (the tiles, "Keep holding", "Off", a preview, a dark panel) it says `dismiss` and the
  microphone closes (`NUM|talk|hidden|listen_ends|…`).
  The screen stays lit (`idle.hold`); a `talk` that opens the overlay wakes a dimmed or dark
  screen. The link going down while it listens or thinks shows "I lost the connection. Try
  again." for 5 s (`Overlay::lost`, `NUM|talk|link_lost|was=…`); anything else closes. On
  `welcome` the overlay takes the talk state it carries (`Overlay::welcome`, #100: the truth at
  once, also after a hub restart mid-exchange; the link-lost bubble stays its 5 s when the hub
  says idle); from an older hub it closes and the hub's `talk` follows when not idle.
- **Whose exchange, and revisions** (#100, the protocol README's "Who owns the exchange"): the
  hub's `mine` decides whose exchange it is (the capture runs only while the overlay listens and
  is `mine`, so a listen the hub gives to another device stops at once); on `stop` with any
  reason the capture stops and the gate closes, and `busy` shows the dots (never a listening
  whose silence would dismiss). A hub whose `welcome` carried `talk` reads revisions
  (`answers_named`): a `choose` then names the widget's rev the choice was picked at
  (`ButtonChoice::rev`: the down edge of a hold, the finger landing), and the overlay's
  `talk` events name the hub's talk `rev`. An older hub gets neither (its strict schema would
  refuse the event). `hub: welcome (…, talk Some("idle"))` in the log says which hub it is.
- **Drawing:** after the scene's compose (and the dots) the list is dimmed (`overlay::dim`) and
  the overlay pushed. **The scene changes as a cut while the overlay shows** (the first spoken
  playtest; #123 held it): a move under the overlay ran about 10 ms a frame slower on the board
  (below) and every one fell back to crisp, so a new scene from the hub is drawn at rest under
  the dim, one redraw, scenes within `CUT_COALESCE_MS` (120 ms) of the first in one
  (`NUM|talk|scene_cut|panes=…`, then `NUM|talk_frame|scene_cut|…|draw_us=…|strips=…|rows=…`);
  a widget that changes in place is redrawn as it is, not morphed (`talk: the scene changes as
a cut under the overlay` / `moves again`). Moves come back once the shrimp has sunk. A move
  already under way when the overlay opens plays to its end; a cut interrupts it.
  `Overlay::next_at` schedules its own frames: 30 fps while the shrimp rises or sinks, then a
  dot step every 300 ms, a step of a reply's bar (100 ms), a part, or nothing.
- **A reply's clock** (design round 8): the core's `Overlay::poll` turns a reply's parts and
  closes one that ends; to a hub that sent `paced` it says `shown` and `hold` (`talk: the reply
was shown (its bar ran out)`, `talk: the reply is held`). A finger resting on the glass holds
  it: the main loop calls `Overlay::finger(true)` on `Touch::Down` while the overlay is open, and
  the touch task sends `Event::TouchLift` when the last finger leaves (after its gesture), which
  calls `Overlay::finger(false)` (the recogniser itself has no hold: a grip still ends in a
  lift). The serial `touch` stand-in lifts at once.
- **The log:** `NUM|talk|open|double_press|…`, `NUM|talk|hub|state=…|parts=…|size=…` for each
  `talk`, `talk: <button> on <state> -> <state>`, `talk: <Event> to the hub`, and
  `NUM|talk_frame|<state>|up=<0…100>|level=<bool>|compose_us=…|render_us=…|draw_us=…|strips=…|rows=…`
  for a redraw only the overlay asked for (a frame of the rise, a dot step, a bar step, a part, the level).
  `NUM|steady` has `talk=<state>` and `capture=<sink>`.
- **On the user's hub** the board's events are refused (it connects over the LAN listener)
  unless the hub runs with `--remote-talk` or the link is encrypted (epic #103): the board then
  shows the calm bubble "I can't talk over this link yet." for 5 s (the hub's own after `stop`,
  or the board's after an older hub's `error`).

**Measured on the board** (#123, `0.1.0+2b708e1`, the night of 2026-12-10, nobody at the desk;
the overlay and the bench scenes made on the board with the serial commands below, `speed=2`,
`morph=all`, `budget=55`, `floor=on`):

| What                                                         | Draw (to the panel) | Strips / rows |
| ------------------------------------------------------------ | ------------------- | ------------- |
| The first frame with the dim (opening, the whole scene)      | 42 ms (render 25.8) | 10 / 4800     |
| The first frame back in full colour (after the sink)         | 31.8 ms             | 10 / 4800     |
| A frame of the rise or the sink (53 frames)                  | 11 ms p50, 20 max   | ≤ 6 / 2880    |
| A thinking dot step (10)                                     | 3.7 ms              | 2 / 56        |
| A page turn of a long reply                                  | 27.8 ms             | 8 / 1370      |
| A step of the level                                          | 5.4 ms              | 4 / 92        |
| The bubble appearing (the rise done: reply, error, approval) | 28 to 50 ms         | 8–11          |

A move under the overlay (before the hold): split settling 20.7 → 17.9 fps, busy p50 49 → 60 ms,
12 of 12 fell back to crisp; a full-screen move 21.6 → 18.7 fps, busy p50 45 → 53 ms; the peek
rising unchanged (31.2 fps). Hence the hold. Free heap with the overlay open: 116 to 128 KB.
Flash: +47 KB for the overlay (#118) against `ee06a3c`.

## Voice capture (#123)

`audio.rs` streams the microphone to the hub while this device's overlay listens, in the frame
format of #119 ([the protocol README](../../packages/protocol/README.md#voice),
`shrimp_core::audio`). Spike #88 did it first (`spike/88-voice`); the register sequence, the pins
and the gain come from there.

- **Hardware:** the ES7210 four-channel ADC (0x40) on I2C0 with the PMIC (0x34). `pmic.rs` owns
  the bus (ESP-IDF's legacy I2C driver on port 0); `audio.rs` talks to the codec through the same
  port with the driver's own calls, which take the port's lock per transaction. I2S0 with the C6
  as master: MCLK GPIO 19 (4.096 MHz), BCLK 20, LRCK 22, DIN 21; 16 kHz, 16 bit, Philips, MIC1
  left and MIC2 right; MIC1 is sent. The codec's gain is **37.5 dB** (the maximum, the spoken
  test's choice), set while the codec is set up, before the stream starts (a gain change in a
  stream clicks).
- **When:** the double press (or the middle press on a reply that awaits, or the hub turning
  this device's exchange to listening: `Overlay::hub` returns `listen-start`,
  `NUM|talk|listen_again|by=hub`) opens the overlay listening; the firmware starts the capture
  and sends
  `{"t":"event","kind":"listen-start","format":"pcm16","rate":16000,"n":…}`. The capture runs
  while the overlay listens, this device opened it and the link is live; it stops on the middle
  press (`listen-end`), left (`talk` `dismiss`), 8 s without speech, the hub's `stop` (any reason;
  `cap` turns the overlay to the dots at once and sends nothing: the hub transcribes what it
  has), a `talk` that changes the state, the link going down, the overlay hidden (above), and
  **35 s after the `listen-start` in any case** (`overlay::LISTEN_CAP_MS`, the device review: the
  hub's cap is 30 s of audio; should its `stop` never come, the device ends the listen as the
  middle press does). The socket's audio gate closes whenever the capture stops, and opens only
  for a capture this `listen-start` started, once it is on the wire. 25 I2S reads in a row
  that bring no block end a capture (`NUM|capture|error|…`) instead of spinning the audio task. Only the device the exchange
  belongs to listens again (`Overlay::mine`: it opened the exchange or sent the sentence the reply
  answers; the protocol README's "Listening the hub opens"); a `listen-start` made while the hub's messages are
  handled goes out after them, and only while the link is live (never from the outbox after a
  reconnect). With no link the double press does not open the overlay.
- **Nothing goes out before the hub takes the listen:** the frames wait for the hub's `ack` of
  that `listen-start`. A hub that refuses answers `stop` (and its calm bubble) before the `ack`; a
  hub that does not know voice (the brain stack before #119) answers `error`: the firmware then
  shows the overlay's "I can't talk over this link yet." itself and forgets the `listen-start` (it
  is not sent again after a reconnect). Until the `ack` the task keeps the last 5 blocks (100 ms)
  and sends them first, numbered from 0. The device cannot buffer an utterance.
- **The frames:** `01`, the sequence number (u32 LE, from 0 per listen), 640 bytes of s16le mono:
  645 bytes every 20 ms, one WebSocket binary frame each, sent from the audio task
  (`net::send_audio`: ESP-IDF's client locks per send, so they go beside the main loop's text
  frames; a send waits up to `net::SEND_MS`, 2 s, for room in the socket: see "When a send
  stalls" below). On version 3 (#132) each is sealed
  as the link's binary kind (`0x02`, 662 bytes on the wire) under the socket's lock, so the
  nonces stay in the order the frames go out. The socket's audio gate opens once the `listen-start` is out (`capture.go()` too, so no frame
  precedes it on the wire) and closes,
  under the same lock, just before the `listen-end` (or the answer) that ends the listen: a
  frame still in flight is dropped on the board, not after `listen-end` on the wire (the board
  showed the last frame arriving after it every time, and the hub dropping it).
  The playtest's dropped links and what the board does about them: "When a send stalls" below.
- **When the audio starts** (#102, after #134): on the encrypted link the frames stream as soon
  as `listen-start` is out, not after the hub's `ack`. Every version 3 hub knows voice, and a
  refusal answers `stop` (or `error`) before any `ack` and closes the gate. On version 2 they
  still wait for the `ack`, with the last 500 ms kept (`PREROLL`, 25 blocks). #134's slow `ack`
  (1.5 s once in seven listens, the hub had it 1.49 s after the board sent it: a TCP
  retransmission on Wi-Fi, lwIP's RTO starts at 1.5 s) then cost no speech. **The codec starts
  on the first middle press** (into the null sink, at most 2 s): a double press finds it settled
  (the warm capture becomes the listen in place, `NUM|capture|switch`: its next block is the
  listen's first, instead of the codec's start and 8 settle blocks, about 190 ms); a single
  press stops it, and it lingers 30 s as after any capture (15 KB of heap meanwhile; nothing
  leaves the board without the link sink).
- **The audio task:** started at the first listen with a 6 KB stack, above the main loop's
  priority; it blocks on the I2S read and never busy-waits. After a capture it keeps the codec
  and the I2S channel open for 30 s (a conversation's next turn starts at once, dropping one block
  of the ring), then powers the codec down, deletes the channel and ends. A fresh start drops the
  first 8 blocks (160 ms) while the codec settles (15 until #132; #123 measured the level
  settled within about 8).
- **The level:** every 100 ms the task sends the main loop a reading (RMS and peak, dBFS). The
  overlay's bars follow it in 8 steps from −60 dBFS (flat) to −30 (the design's bars), redrawn
  only when the step changes (`NUM|talk_frame|listening|…|level=true`). Whether it is speech
  (the microphone turns to waves; it holds the 8 s silence close) is `shrimp_core::audio::
SpeechGate`'s, a new one per listen: speech is some dB above the room as measured in that
  listen (core.md, "Speech"), not a fixed level. `NUM|talk|first_speech|rms_dbfs=…|floor_dbfs=…`
  and `NUM|talk|speech_ends|…` say what it decided. The night room is −62 at this gain, speech −42.
- **`hello`** says `"audio": true`.

**Speech: what a board run should measure** (the gate's constants are guesses until then; not
run yet). With the user at the desk, in the safe window, the board on USB:

1. **The room for a minute:** a listen with nobody speaking (and the 35 s cap twice), at the
   desk's usual state (the fan, the computer) and quiet: the histogram of the 100 ms readings
   (`rms_dbfs`, 1 dB bins), their 10th percentile and their spread. This sets
   `SPEECH_MIN_DBFS` and `SPEECH_ON_DB` (the spread of the room must sit below the floor + 6).
2. **Speech at the desk:** the person reading a sentence at 50 cm and at 1 m, normal and quiet:
   the readings during words and in the pauses between them (sets `SPEECH_ON_DB`,
   `SPEECH_OFF_DB`, `SPEECH_OFF_READINGS`).
3. **The settling:** the first 1 s of ten listens (each 100 ms reading): when it reaches the
   room (sets `SETTLE_MS`; today 500).
4. **Sounds that are not speech:** a key pressed, typing for 2 s, a cup set down, a door: how
   many readings above the room each makes (sets `SPEECH_ON_READINGS`).
5. **The result:** ten listens with nobody speaking all close at 8 s (`talk: closes (no speech
for 8 s)` and no `first_speech`), ten with a sentence turn to waves within 300 ms of the first
   word and close 8 s after the last.

Every listen logs what it read when its capture ends: `NUM|talk|levels|floor_dbfs=…|
speech_heard=…|hist=-62:41,-61:73,…` (1 dB bins of its 100 ms readings after the settling, from
`SpeechGate::levels`), next to `first_speech` / `speech_ends` with the floor at that moment.

**When a send stalls** (the first spoken playtest: the board closed the link three times
0.14 to 3.6 s after a `listen-start`; the hub logged nothing of its own). ESP-IDF's WebSocket
client (`esp_websocket_client` 1.8.0) **aborts the connection itself when a write does not finish
within the send's timeout** (`esp_transport_write() returned 0`, then `Disconnected`: the board
closes), and returns without writing when it cannot take its lock in time (the receive path holds
that lock while it reads a whole frame from the hub). The audio's timeout was 50 ms against a
socket buffer of 5760 bytes (174 ms of audio) and Wi-Fi power save (the hub's ACKs wait for the
next beacon): one stall of a few hundred ms ended the link. And a frame sealed but never written
left a hole in the nonces that the hub can never open past. Now:

- every send waits up to 2 s (`net::SEND_MS`, above lwIP's first retransmission, 1.5 s); a stall
  costs audio (the I2S ring overruns; `NUM|capture|send_slow|seq=…|ms=…|overruns=…` for a send
  over 200 ms), not the link;
- the client sends with its own lock (`CONFIG_ESP_WS_CLIENT_SEPARATE_TX_LOCK`), so a large frame
  from the hub no longer holds up the microphone. The socket's send buffer stays at lwIP's
  default (5,760 bytes): 11,520 (`CONFIG_LWIP_TCP_SND_BUF_DEFAULT`) **hung lwIP's task at boot
  on the board** (the task watchdog every 10 s, `CPU 0: tiT`, right after Wi-Fi started; seen
  2026-12-10). The 2 s wait, not the buffer, is what keeps the link through a stall;
- the first 500 ms of a listen never count as speech (`audio::SETTLE_MS` in the core's gate): a
  codec that has just started read −50 dBFS at ~220 ms in a quiet room and turned the microphone
  to waves at once;
- Wi-Fi power save is off while the microphone streams (`NUM|wifi|power_save=false`, back on
  after);
- a sealed frame the client did not write while still connected is sent once more (it is still
  the next in nonce order: nothing else seals under the lock); if it cannot go, the socket is
  marked broken, nothing more is sealed on it, and the main loop closes it
  (`NUM|link|send_fail|who=audio|…`, then `NUM|link|close|by=board|reason=send-failed-audio`).

**Why a connection closed** is always in the log now: `NUM|link|close|by=board|reason=…` for the
board's own closes (`open-failed` after `NUM|link|open_fail|…`: a frame from the hub did not open,
out of order or damaged; `send-failed-…`; `link-thread-ended-…`; `clear-text-on-v3`;
`clear-text-on-encrypted-link` (a text frame after `NK`: the hub sends only sealed frames there,
so it is never obeyed); `frame-too-large` (a frame over 65,535 bytes, `net::MAX_FRAME`); `forget-hub`;
`pair-asked`; …), `NUM|link|close|by=wifi` (the station dropped), and
`NUM|link|close|by=socket|…|talk=…|capture=…|since_listen_start_ms=…` when the hub closed it or the
client gave up (the `websocket_client` / `transport_base` error line and `NUM|ws|event_error|…`
just before say which; `NUM|ws|close_frame|…|code=…` when the hub sent a close frame).

**Measured on the board** (playtest 1's fixes, `0.1.0+2d2c84b` / `99cd132`, 2026-12-10, the
desk in the day, the user's hub at `931eac4`): 27 listens (20 in a row: normal, dismissed
mid-listen, three that ran 8 s of room noise, three right after a `say` from the CLI; then the
follow-up listen, the cap, a forced Wi-Fi drop, five more) with **no link closed** but the forced
drop's (`send-failed-audio`, `connected=false`, by design), no `send_slow`, `send_retry` or
`send_fail`, 0 overruns; the hub had every chunk; a send took 2.2 ms p50, 4.6 ms at most. A
scene cut under the overlay: 46 ms (full screen) and 53 ms (a split), one redraw each. The forced
drop: the link-lost bubble, back in 8.7 s (5 s of it the held Wi-Fi), the next listen fine.

**Measured on the board** (#123, `0.1.0+2b708e1`, the night room):

- **Set-up:** the I2S channel takes 8.5 KB of heap and 1 ms, the codec's set-up 26 ms. After a
  fresh start the first three blocks are zeros, then the codec settles from −47 to the room's
  −62 dBFS within about 8 blocks (160 ms): the 15 dropped blocks are generous. A capture while the
  codec lingers starts at once (one block, −63).
- **The loop:** 0 overruns and 0 short reads in 24,869 blocks (four runs, up to 2.6 minutes, with
  moves drawing); reads 20.25 ms apart (max 21.4); a block's work 0.15 ms (max 2 ms); a send
  into the TCP sink 0.55 ms p50, 1.9 p99, 3.0 max. The task's stack: 3.4 KB used of 6 KB. The
  room: RMS −61 dBFS, peaks −42 to −52.
- **Over Wi-Fi** (the tcp sink, `capture.py`): 8,827 frames of 645 bytes in 177 s, kind `0x01`,
  sequence numbers 0 to 8826 with no gap, none malformed, arriving 20.0 ms apart (p99 34, max 49).
- **Heap:** a capture takes about 20 KB (the ring, the stack, its buffers). Lowest free with the
  overlay open and capturing, no moves (as in use, the scene holding): 94 to 99 KB. With bench
  moves drawing meanwhile: 92 KB (null sink), 77 KB (streaming over Wi-Fi). #79's lowest was
  104.8 KB without capture. The codec closing gives the 8.5 KB back.
- **Moves while capturing** (bench, no overlay): into the null sink nothing measurable (split
  20.3 → 20.0 fps, busy p50 50 → 51 ms); streaming over Wi-Fi costs 4 to 7 ms a frame (split
  18.2 fps, 11 of 11 crisp), as spike #88 found; in use no move runs while the board streams (the
  hold).
- **On the user's hub** (it does not know voice yet): the double press sent `listen-start` with
  `pcm16`; the hub's `error` came 89 ms later; the board showed the refused bubble and stopped the
  capture with 0 frames sent (5 blocks kept, dropped).
- **Flash:** +71 KB against the overlay's build (I2S driver, capture, bench commands); IRAM
  +1.1 KB, static RAM +64 bytes.

**Measuring without a hub that takes audio** (serial commands; nothing reaches the hub):

```sh
./with-env.sh ./flash.sh --send "talk listening" $PORT 3        # the overlay as if the hub said so
./with-env.sh ./flash.sh --send "talk reply How many legs? Ten." $PORT 3   # also thinking, approval, error, awaits, idle
./with-env.sh ./flash.sh --send "talk-stop refused" $PORT 3     # the hub's stop
./with-env.sh ./flash.sh --send "scene focus-a" $PORT 3         # bench widgets: focus-a, focus-b, peek, split
./with-env.sh ./flash.sh --send "mic 60 null" $PORT 70          # capture 60 s, frames built and dropped
./with-env.sh ./flash.sh --send "mic 60 tcp" $PORT 3 && python3 capture.py <board address> 60   # frames over Wi-Fi
./with-env.sh ./flash.sh --send "press middle double" $PORT 5   # the double press, as by hand
```

`capture.py` checks every frame (kind, size, sequence numbers, timing, level) and keeps nothing.
A bench scene stays until the hub's next scene or sign-in (`wifi-drop 3` gets the hub's back).

## Spoken replies (S3, an experiment)

The hub can speak through the S3's speaker. The C6 build has none of it. The frames and the buffer
are `shrimp_core::speaker` (host tests); the codec, I2S and the player are `src/audio/speaker.rs`.

- **Asked first:** `hello` says `speaker: true` only when the hub's encrypted `hub` message offered
  it and the codec answered at boot. An older hub reads `hello` strictly and never sees the field.
- **Frames**, hub to device, only on the encrypted link: `0x03`, a sequence number (u32,
  little-endian, 0 for an utterance's first), then 640 bytes: 20 ms of mono `pcm16` at 16 kHz. A
  bare header is the end (what is buffered still plays); a bare header numbered `0xffffffff` stops
  at once. Chunk 0 always starts a new utterance over the old one. The device answers nothing.
- **Pacing is the hub's:** up to 4 chunks at once, then one every 20 ms (60 ms of headroom). The
  device adds its own: it plays once 10 chunks are in (about 120 ms after the first at that pace),
  or 300 ms after the first, or at the end, and does so again after every pause. It keeps at most
  5.12 s and drops what comes on top. A pause between phrases is silence; after 5 s of it
  the speaker closes, and the next chunk opens it again.
- **It stops** within about 40 ms for a listen (the double press), a `dismiss`, the hub's stop, the
  link going down and an update. The rest of that utterance is then ignored until a chunk 0. A
  chunk 0 already on its way when a person dismisses starts again: the hub's stop ends it.
- **One bus:** the ES8311 (0x18) and the microphones' ES7210 share MCLK, BCLK and LRCK. The audio
  task does one or the other: it closes lingering microphones before it plays, and closes the
  speaker before it captures. So a listen right after speech pays the codec's fresh start.
- **Memory:** the buffer is 160 KB of PSRAM, made at the first utterance and kept. Internal RAM
  holds 4 × 20 ms of DMA ring (2.5 KB) while it plays, less than a capture's, and the audio task's
  stack, which is the same one.
- **Volume** is 0 dB in the DAC (`VOLUME`), so full-scale speech does not clip. Make it louder there.

The log: `NUM|speaker|probe|…` at boot (`id` is `(83, 11)`), `open` and `end` with internal RAM
and the utterance's numbers (`dropped`, `missing`, `dry`: how often it ran dry, pauses included),
`cancel|why=…`, `error|…`. Not measured on a board yet: how it sounds and how loud, internal RAM
with the tailnet up, and `NUM|capture|stack|speaker`.

## Settings kept over a reboot

`tune` takes these (`shrimp_core::settings`, host-tested), saves them in NVS (`store.rs`, one
`key=value` line) and loads them at boot (`settings: …` in the log). `tune reset` goes back to
the defaults; `tune` alone logs the current line (`NUM|tune|…|kept: …`).

| Key         | Value                                                                                                | Default |
| ----------- | ---------------------------------------------------------------------------------------------------- | ------- |
| `speed`     | motion speed factor, 0.5 to 4 (durations are divided by it)                                          | 2       |
| `ease`      | `token` (the tokens' curve), `out` (snappier ease-out), `linear`                                     | `token` |
| `dim_after` | idle time to dim: seconds, or `90s`, `2m`, `1h`; 0 = never                                           | 2m      |
| `off_after` | idle time to screen off; 0 = never                                                                   | 3m      |
| `bright`    | brightness when active, 1 to 255                                                                     | 255     |
| `dim`       | brightness when dimmed, 0 to 255                                                                     | 48      |
| `fade`      | brightness fade in ms, 0 to 2000                                                                     | 300     |
| `morph`     | content in a move: `all` (the morph), `crisp` (no text scales), `off` (snap and cross-fade)          | `all`   |
| `poweroff`  | the hold's and the power tile's power-off: `real` (REG 10H), `dry` (shows "Off", writes nothing)     | `real`  |
| `budget`    | ms a frame of a move may take at 20 fps before it counts as over budget for the steps down, 40 to 80 | 55      |
| `dots`      | the position dots in full screen: `brief` (all for 2 s, then only the asks), `always`, `off`         | `brief` |

The measuring switches (`nearest`, `fill`, `paced`, `fps`, `slow_fps`, `strip`) are not kept:
they are for one measuring session.

```sh
./with-env.sh ./flash.sh --send "tune speed=3 ease=out" $PORT 5
./with-env.sh ./flash.sh --send "tune dim_after=30s off_after=1m" $PORT 5   # to watch it happen
./with-env.sh ./flash.sh --send "tune reset" $PORT 5
```

## Battery

`status` ends with the AXP2101's view (`pmic.rs`, **read only**: no charging or power setting is
changed, and a measurement the PMIC has not switched on is reported as `-`, not switched on):
`usb=1|battery=1|charge=charging|percent=83|mv=4012`. `charge` is the charger's phase
(`charging`, `trickle`, `pre-charge`, `topping-up`, `done`, `discharging`, `idle`), `percent` the
PMIC's fuel gauge, `mv` the battery voltage. **On the board, on USB (#63):**
`usb=1|battery=1|charge=done|percent=100|mv=4167` to `4169` over an hour, plausible for a full
cell on a charger (4.2 V nominal end of charge). The gauge and the VBAT channel are already on
(both values read), so the firmware switches nothing on; it stays read only. The same fields go to the log at boot
(`NUM|battery|boot|…`) and every 5 minutes (`NUM|battery|uptime_s=…|…|idle=…`), so a run on the
battery can be read back from a log later.

## Clock and time values

`$countdown`, `$elapsed` and `$progress` count on the device clock (`clock.rs`), an offset from
the monotonic timer, so it never jumps by itself and keeps running while the link is down:

- `welcome.now` sets it first (and is the fallback);
- SNTP (`pool.ntp.org`, ESP-IDF's lwIP client) starts once Wi-Fi is up; when it answers (about
  2 s later) it takes over, and a later `welcome` only logs how far the hub's clock is off
  (`NUM|clock|hub_minus_sntp_ms=…`, 13 ms here).

A time value redraws when its text changes (`Widget::next_change`: the next second; a countdown
that has ended never changes again, `Ms::MAX`, and `Clock::local_us` turns that into no tick
rather than wrapping: before the fix the loop redrew about 2,000 times a second once a countdown
on screen had ended), a
`$progress` bar about once per device pixel of a full-width bar (every 100 ms to 1 s). The core
sizes a time once for its widest form, so a tick redraws only the rows of its line (11 to 20 ms).

## Motion

Between two pictures of the hub the panes move and their **content morphs** (the core's
`morph`, #57; the lab's "morph is the rule"): text moves and scales between its two layouts,
shapes and glyphs interpolate, what only one end has fades. The tokens' durations (960 ms,
1080 ms for an accordion, 640 ms for content that changes in place, the easing curve) run **at
the device's speed**: divided by `speed` (2 by default: 480 ms, 540 ms, 320 ms; the lab keeps the
tokens' timing until the speed is judged on the panel), with the curve `ease` (the tokens', a
snappier ease-out, or linear; the core's `pace`, handed to the core as a warped progress). All
three are `tune` settings (above). `motion.rs`, with the schedule in the core's `pace::Timeline`:

- **A move is prepared once:** `Morph::new(on_screen, to, token_ms, before, after, …)` lays out
  both ends of every pane whose content changes and pairs their draws (6 to 17 ms on the C6,
  `prepare_us`; 0.2 to 4 KB of heap, `morph_heap`). Each frame is then `frame_at` (the
  interpolated frame) plus `compose_into` into a reused display list (the one shown before last,
  `Screen::spare`).
- **Before and after:** a `define` or `patch` that changes a widget keeps its previous version and
  answer (`Hub::kept`) until the next move takes them as its "before" (or the change is drawn
  without a move): a pane whose widget changed with the move morphs from the old widget to the
  new one, carried by the move.
- **In place:** a widget on screen that changes without a new scene (an agent's detail, a value)
  morphs in place over `motion.durations.content` (`<frame>:in-place` in the log). A change that
  arrives mid-move restarts the move from what is on screen, with the new content.
- **A new scene mid-move** starts from what is on screen: the frame drawn last is the next
  move's start, and the panes that were morphing start from their picture (`Morph::snapshot`),
  so nothing jumps back to a layout.
- **An absolute schedule:** frame `k` belongs to `start + k × 33.3 ms` and shows the move at
  that moment; a frame that runs over skips to the next free slot (counted in `late`). Once two
  frames in a row do not fit, the rest of the move runs at **20 fps**, still on an absolute
  schedule (spike #22: 20 and 30 fps were hard to tell apart).
- **Steps down when frames do not fit** (#79), each for the rest of the move:
  A frame is **over budget** when it takes longer than `budget` (kept, default **55 ms**, 40 to
  80; `NUM|move` and `NUM|status` show it). That is above the 20 fps period on purpose: a frame
  of 50 to 55 ms just runs late on the absolute schedule (a skipped slot) instead of stepping
  down, and a snap to crisp is worse than 2 ms of lateness (#79; before, the limit was 50).

  1. two frames in a row over budget at 20 fps: drawn with **`raster::draw_moving`**, which leaves
     out every draw fainter than 10 % (`FADE_FLOOR`): a fade ends a little early or starts a
     little late, everything else draws as before. Log: `morph: frames over 55 ms at the slower
rate; faint draws left out for the rest of …`. `tune floor=off` skips this step (not kept,
     default `on`), for comparing with the firmware before it;
  2. two more frames in a row over budget after that: **`Scope::Crisp`** (text moves at its baked
     sizes, its size changes at halfway in one step), for a move that morphs with `all`. Log:
     `… crisp for the rest of …`.

  `tune morph=crisp` starts every move crisp; `tune morph=off` draws moves as before the morph
  (`interpolate`: sizes snap, content cross-fades; a widget that changes in place is redrawn at
  once). Both still take step 1.

- **Corner insets are remembered** across strips and frames (`raster::draw_in` with a 3 KB
  `Memo` in `Screen`): a button's pill and its outline take their row ends' square roots once,
  not in every strip they cross. The same pixels as `raster::draw`.
- **The last frame is always the rest frame**, drawn at the move's end (or the first slot after
  it) through the ordinary rest path. At 20 fps a 480 ms move is 10 frames. A move shorter than
  two frames (at speed 4, or `fps` turned down) is not made: it cuts to the new scene.
- **Between the device's own screens** (boot, "no hub") it cuts; between pictures of the hub (the
  "No hub" strip included) it moves.
- **Nearest-neighbour while moving** for scaled text and glyphs (`tune nearest=0` for bilinear, not
  kept), bilinear at rest.
- **A surface cross-fade is one opaque fill** of the mixed colour (the core's `open_pane`): the
  new surface over the old at the fade's alpha paints the same, and a full-screen alpha fill
  costs about 50 ms on the C6 (Working → Done in focus drew at 14 fps before, 22 fps now).
- **A widget the hub forgets** stays drawable until the move that takes it off screen ends.
- **Layouts are kept** from frame to frame (`display::LayoutCache`) for panes that only shift.

**Numbers with the morph** (#57, on the board, the link up, builds of #63 before the countdown fix; per move kind the
frame intervals and busy time per frame in ms; three rounds of a cycle of 12 moves each, `speed=2`,
`nearest=1`, `morph=all`; `late` is skipped slots / frames; `crisp`: moves that fell back):

| Move                                           | fps  | interval p50 / p95 / max | busy p50 / p95 / max | late   | crisp | prepare |
| ---------------------------------------------- | ---- | ------------------------ | -------------------- | ------ | ----- | ------- |
| a peek rises (a done agent over focus)         | 31.6 | 33 / 46 / 46             | 17 / 44 / 44         | 0 / 45 | 0 / 3 | 0.6 ms  |
| a two-pane split settles (peek → split)        | 21.1 | 46 / 59 / 60             | 45 / 58 / 59         | 0 / 33 | 1 / 3 | 9.6 ms  |
| a stack of two takes a third                   | 21.5 | 47 / 51 / 52             | 40 / 51 / 51         | 0 / 33 | 0 / 3 | 12 ms   |
| an accordion opens (stack of 3, left)          | 21.1 | 50 / 51 / 53             | 37 / 41 / 52         | 0 / 36 | 0 / 3 | 16 ms   |
| the open pane of an accordion moves on         | 22.3 | 49 / 51 / 51             | 34 / 40 / 46         | 0 / 75 | 0 / 6 | 7.9 ms  |
| in place: an agent's detail changes (focus)    | 31.9 | 33 / 34 / 34             | 17 / 20 / 20         | 0 / 30 | 0 / 3 | 7.0 ms  |
| Working → Done in focus (one fill, two rounds) | 22.6 | 49 / 51 / 51             | 43 / 47 / 48         | 0 / 44 | 0 / 4 | 5.7 ms  |

Against #56 (the same moves without the morph, below): the peek, the split and the accordion
hold the same rates (31 and 21 fps); the morph costs 3 to 7 ms of busy time a frame at p50, the
first frame of a move carries the preparation. Bilinear while moving (`nearest=0`) adds 2 to
5 ms and falls back to crisp more often (12 against 7 fallbacks in 36 moves); speed 1 gives the
same rates and twice the frames. `morph=crisp` saves 1 to 4 ms, `morph=off` 3 to 8 ms. Free heap
with a move under way 125 to 147 KB; the lowest seen in these runs 124.4 KB (#56: 114.3 KB in its
soak).

**Numbers before the morph** (#56, `interpolate`; four rounds each):

| Move                                    | fps  | interval p50 / p95 / max | busy p50 / p95 / max | late (skipped slots) |
| --------------------------------------- | ---- | ------------------------ | -------------------- | -------------------- |
| a peek rises (a done agent over focus)  | 30.7 | 33 / 34 / 48             | 17 / 21 / 46         | 0 %                  |
| a two-pane split settles (peek → split) | 20.7 | 49 / 51 / 55             | 38 / 46 / 53         | 0 %                  |
| an accordion opens (split → 3)          | 20.8 | 49 / 50 / 55             | 40 / 46 / 54         | 0 %                  |

The first frame of a move carries the message's whole redraw (45 to 53 ms). Render dominates: a
full-screen frame is 29 to 31 ms of rasterizing plus 2 to 2.5 ms of composing. How it got there,
each step measured (`tune` switches, then core changes; the issue has the whole table): the black
screen fill left out (split 13.3 → 18.4 fps: a fill under the screen's rounded clip cost 15 ms),
nearest-neighbour (no change), 20 fps fallback, 80-column strips (no change, 61 KB more RAM),
opaque runs as 32-bit stores (`[u16]::fill` is 31.6 ns a pixel on the C6, unrolled 32-bit stores
4.9), the screen corner's square roots from a table, the layout cache (compose 7 to 9 → 2 ms).
Still costly: 50 % alpha fills (220 ns a pixel: cross-fades), text (12 ms a full screen) and the
shrimp glyph (7 to 10 ms).

**Measure it yourself:** `tune morph=crisp nearest=0 speed=1` (or `fps=30 slow_fps=30 fill=1`)
and so on, feed the hub scenes, and read the `NUM|move|…` lines: per move the frame intervals
(`iv`) and busy times (`busy`), the averages of compose and render, `late`, whether it `slowed`,
`morph` (the scope it started with, `all`, `crisp` or `off`, then the steps down it took:
`all>moving`, `all>moving>crisp`, `all>crisp` with `floor=off`), `floor` (`on`/`off`), `budget` (ms),
`moving_at` and `crisp_at` (the frame each step was taken after; −1: not taken), `prepare_us`,
`morph_heap` and the free heap after it.

## A soak

Before handing a change on: an hour on the board with a test hub, a feeder and the serial reader
from above. The one for #35 (a Python script against the agents API, MCP and the FIFO): an
agent changes every 3 to 5 s (working, needs you, done, gone), a button press every 15 to 25 s
(some long), an `ask` every 3 minutes answered with `press middle` then `press bottom`, a
`wifi-drop 20` every 10 minutes and one hub restart half-way. Afterwards: no `panic`, `Guru`,
`rst:` or watchdog line in the log, one boot, and the `NUM|steady` lines' `free` flat.

## Panel preview: a design on the panel

A design tool: any PNG or JPEG, full screen on the real AMOLED at true size, sent over the
USB serial console. For judging a design round's boards (one device screen is 240 design units
= 480 px) on the panel before the design is built. USB only: nothing goes to or comes from the
hub, and the protocol with the hub is untouched.

```sh
# From the repo root's dev shell (stable Rust), with the preview firmware on the board:
nix develop -c crates/shrimp-firmware/preview.sh $PORT docs/design/rounds/png/DotMatrix.png
nix develop -c crates/shrimp-firmware/preview.sh $PORT board.png --crop 960,0,480,480
nix develop -c crates/shrimp-firmware/preview.sh $PORT off     # or press any button
# Without a board: what the panel would show, as a PNG.
nix develop -c cargo run --release -p shrimp-render --bin shrimp-preview -- board.png --out /tmp/shown.png
```

- **The picture:** read (PNG of any colour type, alpha over black; JPEG grey, RGB or CMYK), cut
  out with `--crop x,y,w,h` (the file's pixels), scaled to fit 480 × 480 (area average when
  shrinking, linear when growing; a 480 × 480 screen goes through untouched), letterboxed in
  black, then RGB565 big-endian, rounded as the rasterizer rounds. `--out FILE.png` writes it as
  the panel will show it. `--log` prints the board's log meanwhile (it can hold addresses: never
  paste it into the repo). The host side is `shrimp-render`'s `preview` module and the
  `shrimp-preview` binary (`preview.sh` runs it); the wire format is `shrimp_core::preview`,
  shared with the board and host-tested in the root gate.
- **On the board:** the image arrives in the panel's own order, **ten 48-px column strips right
  to left**, each strip row by row from the top: the bytes go into the two strip buffers the
  scene is drawn with, and each full strip is one window push. Nothing more is held (no frame
  buffer). While it shows, the hub's messages are still applied (state stays current) but
  nothing is drawn, the screen is at **full brightness** (255, not `bright`) and does not dim or
  go off. **Any button** ends it (the press does nothing else), so do `preview off`, a broken
  transfer and a widget that **newly wants attention** (an ask must not be missed); then the
  scene is drawn again in full and the idle count starts over. A second image replaces the
  first without leaving the preview. A preview sent to a dark screen wakes it at once (the old
  picture can show for the second the strips take).

**The wire** (`shrimp_core::preview`):

1. Host: `preview 480 480 <crc32>\n` (the CRC-32 of the whole image, 8 hex digits). Board:
   `PREVIEW|ready`.
2. Host: chunks of up to 1024 payload bytes, each `"SP"`, the chunk number (u16 LE, from 0), the
   length (u16 LE), the payload, the CRC-32 of number, length and payload (u32 LE). 450 chunks
   for an image.
3. Board: `PREVIEW|ack|<n>` once a chunk's bytes are on their way to the panel. The host keeps at
   most **4 chunks** unanswered; the board's USB receive buffer (4.6 KB) holds them, so it
   cannot overrun. After the last chunk (and the whole image's CRC checked): `PREVIEW|done`.
4. Anything wrong (no `SP`, a wrong number or length, a chunk's CRC, the image's CRC, no byte
   for **3 s**): `PREVIEW|error|<why>`, the board drops what is still in flight (until the port
   is quiet for 200 ms) and draws the scene again. `PREVIEW|end|<why>` says a preview ended
   (`button`, `off`, `attention`, or the error).

After the `preview` line the console reads the port as chunks only, so nothing typed in between
is taken as a command, and the ESP-IDF log only goes the other way (board to host): it cannot be
read as image data. The board's replies are plain lines on the console between the log lines;
the host picks them out by their `PREVIEW|` prefix. The log says `preview: …` and
`NUM|preview|shown|bytes=460800|ms=…`; `status` has `preview=off|receiving|shown`.

**Orientation and colours:** `crates/shrimp-firmware/testcard.png` (480 × 480): red, green,
blue and white quadrants (top-left, top-right, bottom-left, bottom-right; the white one ends at
the band), a black arrow pointing **right** in the red quadrant, a small white square in the
top-left corner, and along the bottom an orange, yellow, magenta and cyan band and an 8-step grey
ramp (black to light grey, left to right). On the panel it must look exactly so: a mirrored or
rotated picture, or blue where red should be (byte order), is a bug.

**Measured** (#63, on the board): **3.3 to 3.5 s an image, 127 to 136 KB/s** (the board's own
`ms=` 3.29 to 3.53 s from the `preview` line to the last strip), the same for a 480 × 480 crop and
a letterboxed board, a second image over the first, and an image sent to a dark screen (it wakes
it). With 4 chunks of 1 KB in flight the transfer is bound by the round trip of each `ack`, not
by the panel; a larger window and receive buffer are the knob if it should be faster. Free heap
after previews as before (147 KB). Checked on the board: any button ends a preview (and does
nothing else), `preview off` ends it (`preview ended (none)` with nothing showing), an `ask`
ends it (`attention`), it stays at 255 and does not dim with `dim_after=20s`, the tool stopped
mid-transfer gives `transfer failed (timeout)` after 3 s and the console is back in line mode;
a command typed within those 3 s ends the transfer as a bad chunk (`magic`) and is dropped with
the rest of the bytes in flight.

## Updates over the air (#186)

ADR 0015 is the specification; `ota.rs` is the firmware's side, on the core's
`shrimp_core::update` (the offer's checks, the transfer, the proof, the report: host-tested) and
`shrimp_core::update::device` (what is kept in NVS, the image's bytes, the words: host-tested).
The protocol is the lifeline in `packages/protocol/README.md`; the hub's side is
`openshrimp device update` ([hub.md](hub.md)).

**The layout** (`partitions.csv`, ADR 0015 section 1): `nvs` and `phy_init` where they always
were, two 7 MB app slots `ota_0` and `ota_1`, `otadata`, a 64 KB `coredump`. The bootloader is
built with `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` (no anti-rollback: eFuses). A board still on
the one-slot table (`factory`) refuses every offer (`slot`) and needs **one USB flash** with
`flash.sh` (bootloader, table, app, `otadata` erased); NVS is not touched by it (it lies outside every region `flash.sh` writes or
erases).

**A cable image has a valid entry before any update.** On the board (the run of #191, ESP-IDF
5.5.2 with rollback on) **the bootloader writes it itself**: with `otadata` erased it logs "No
factory image, trying OTA 0", loads `ota_0` and then "Set actual ota_seq=1 in otadata[0]"; the
app's first boot finds that entry valid (`NUM|ota|boot|slot=ota_0|state=valid|pending=false`)
and **no `NUM|ota|adopt` line comes**. The firmware's own adoption (`NUM|ota|adopt|…`:
`esp_ota_set_boot_partition`, then marked valid) is the fallback for an image that runs with
no entry or nothing valid in `otadata` (a bootloader that did not write one; the fallback after a
failed proof, below). Either way both sectors are sane before the first update: it writes the
other sector, and its rollback has a slot to go back to (shown on the board: the first update
after a cable flash, kept from its proof, went back to the cable image at 120 s). Without it,
ESP-IDF would refuse that rollback (`ESP_ERR_OTA_ROLLBACK_FAILED`; found in the review of #191).
A power cut between the adoption's two calls leaves the entry `new`: the next boot runs the image
pending and it proves itself like an update.

**An update, step by step** (`NUM|ota|…` in the log):

1. The hub's `update` comes over the encrypted link to the pinned hub only (anything else is
   ignored). Before a byte is written the core checks the manifest: who signed it (below), the
   board, chip and layout, the floor, the size, a running image that proved itself, not the same
   image, what it may replace, the power rule (USB, or the battery above 50 %; a gauge that does
   not read counts as USB), **idle** (not mid-listen or mid-talk: `busy`; the hub's system update
   waits for idle too), then the policy. A refusal is `update-state refused` with the reason.
2. The device pulls 8 chunks and again after every 4 written. **The erase is sequential**:
   `esp_ota_begin` with `OTA_WITH_SEQUENTIAL_WRITES` erases nothing; each `esp_ota_write` erases
   the one 4 KB sector it fills (tens of milliseconds, the flash cache off meanwhile), never the slot in one
   go (7 MB: more than a minute, past the task watchdog and the link's patience). Between two
   writes the Wi-Fi, lwIP and WebSocket tasks (all of higher priority than the main loop) run:
   the socket is read and pings are answered; at most 8 chunks wait in the main loop's channel.
   `NUM|ota|progress` says the slowest write since the line before (`max_write_us`) and the
   heap (`heap`, `largest`: the largest free block, `min_heap`).
   **Memory:** before the offer is checked the firmware reserves the transfer's frame buffers
   (`net::frames`: `shrimp_core::update::TRANSFER_FRAMES`, 10, of one sealed chunk each, 4122
   bytes, about 41 KB), and gives them back when the transfer is over (`NUM|heap|offer`,
   `reserved`, `released`). Short of it, a capture lingering after a listen closes at once
   (`NUM|capture|released`) and it tries again; then the offer is refused `memory`
   (`NUM|heap|no_room`). The WebSocket callback gathers each chunk into a pool buffer and the
   main loop gives it back after the write: no allocation per chunk. Any frame's buffer grows
   fallibly: one no memory is found for is dropped (`NUM|ws|no_memory|…`), the transfer ends
   `failed` `memory` and the link closes; never an abort. Before this (the board run of #191) each
   chunk's buffer grew by doubling to 8 KB, eight waited in the channel (64 KB), and on a heap
   fragmented by an hour's uptime or two listens the allocation failed and the firmware aborted
   twice; only the hub's retry finished those updates.
3. The screen wakes and shows design round 10's progress (#265): the shrimp filling in eight
   parts, the percentage, "0.2.4 → 0.3.0" (short hashes where there is no release to name),
   "Keep me plugged in" or "Leave me on", "Waiting for <hub>" while the link is down. A press or
   a tap says "Buttons pause for now" for 2 s and does nothing else (not even the tiles, nor a
   hold of left or the edge swipe: `update_ask::left_hold` gives the hold no mark, and an
   `Act::Long` or `Act::Shelf` of a hold begun just before only says the same); the
   screen dims but never goes off (`Idle::stay_on`). Safe mode keeps its own card.
4. Every byte is in: "Checking" is drawn first (`Out::Verifying` only marks the check due;
   `Ota::verify` runs it on the main loop's next round, a second or two of flash reads); then
   the try is kept in NVS (a write that fails ends the update `failed`,
   `write`: one the next boot could not report on does not happen); the SHA-256 the core computed
   while writing must be the manifest's; then `esp_ota_end` (ESP-IDF's check: segments, checksum, its appended hash)
   and `esp_ota_set_boot_partition`. Then `done`, "Restarting", a clean close of the link (the
   hub's echo of the close says `done` arrived), the restart.
5. The new image boots pending and proves itself within 2 minutes (a frame drawn, healthy at 60 s
   (safe mode's rule) and a full `welcome` over `NK` from the pinned hub): `NUM|ota|proven`, marked
   valid (a mark that fails counts as failed: the rollback follows), then its manifest kept and
   the floor raised (by a release only): `NUM|ota|proof_kept`. Kept, not only marked, before the
   report to the hub goes out (the hub forgets the try once it hears): a keep that fails (no
   memory for the signature check's stack, a write) says `NUM|ota|proof_not_kept|why=…` and is
   tried again every 10 s, the report waiting (`update::device::Keeping`). A power cut between
   the mark and keeping the manifest is finished at the next boot (`NUM|ota|proof_to_finish`,
   then `proof_kept`), the report waiting for it there too. Otherwise at 120 s
   `NUM|ota|rollback|reason=timeout` and the slot before boots; a crash, the watchdog or a reset
   before the proof makes the bootloader do the same (`reset`). An image that failed its proof
   never counts as proven. Should ESP-IDF refuse the rollback (no valid entry to go back to,
   `NUM|ota|rollback_refused`), the firmware restarts anyway: the bootloader marks the pending
   entry `aborted` and, with nothing valid left, boots `ota_0` (ESP-IDF 5.5.2,
   `bootloader_support/src/bootloader_utility.c`, `bootloader_utility_get_selected_boot_partition`),
   which is then adopted.
6. After the next `welcome` the image that runs reports `proven` or `rolled-back`, once (a tried
   image the firmware gave up is `rolled-back` even if the bootloader started it again). The
   report is not acknowledged by the hub: one sent just before the link dropped is not sent
   again (the hub sees the firmware in `hello`; an acknowledgement is a protocol change).

**After the restart** (design round 10's moments 3 and 4, #266; the rules are
`shrimp_core::update::after`, ADR 0015 "Built: after the restart"). The boot after an update
says "Connected · <version>" on its splash (`Ota::splash_version`). Once the new image proved
itself (`NUM|ota|after|strip|back=…|version=…`) the strip "Updated to <version>" ("Back on" for
an older one) goes over the hub's scene (`after::STRIP` with `splash::with_strip`, the widget in
`Locals::updated`) when the panel is lit and the tiles, a preview, a listen, "Reconnecting" and a
peek of the hub's are not there, for 6 s from when it was first drawn (`Ota::strip_seen`;
`Ota::after_tick` redraws when it ends). A rollback (`NUM|ota|after|went_back|reason=…`) and an
update the person saw that ended before the restart (`NUM|ota|after|stopped|…`) show "Went
back" / "Stopped" as the layer `After` (`Ota::after_wants`): on a lit panel over the hub's scene
or "Reconnecting", no tiles, overlay, listen, preview, hand-over or power-off, the shelf closed,
no button down and no finger on the glass. Its guard counts from the frame drawn on a lit panel
(`Ota::after_seen`, `after_unseen` at panel off); any press or tap begun 0.5 s later dismisses it
(`NUM|ota|after|press|…|gone=true`), a middle hold opens the tiles over it (it steps back,
`NUM|ota|after|steps_back`, and shows again).

**"Update?"** (design round 10's moment 1, #265; the rules are `shrimp_core::update::ask`, ADR
0015 "Built: Update? and the progress"). An offer the policy asks about (`origin` `auto` from its
own hub: `openshrimp device update --ask`) is held, not refused, while no transfer runs; nothing
goes to the hub and nothing of the transfer is reserved meanwhile (`NUM|ota|asks|id=…`). The main
loop opens it as the layer `Question` (under the overlay, over the widgets) when it is calm: the
link live, the hub's scene on screen, no tiles, overlay, listen, capture, preview, hand-over or
power-off, no ask in the hub's scene (`seen.wanting`), the shelf closed (`shelf::shown`), no
button down, no finger on the glass, and nothing pressed, touched or let go of for a minute
(`input_ms`, set on every edge and touch; `update_ask::Around`). Its first showing wakes a dark screen
(`News::Attention`); later showings wait for a lit one. Its guard counts from the frame drawn on a
lit panel (`Ota::question_seen`, after the fade up of a dark one); a dark panel makes it unseen
again. A hold of left or right (`Side::Update`, the pill filling from `press::View::fill`) or a
tap on a pill (`Choice::at`, the top band) answers; a short press does nothing on it. Later sends
`refused` `approval` at once (`NUM|ota|question|answer=later|…`) and holds for that image until
the next local day (the clock and the hub's zone), else 24 h. Update waits 1 s on its check,
then, once the power rule holds (the battery read once a second while anything of an update is
about) and the shrimp is idle, reserves the transfer's buffers and starts it as the owner's Yes
(`origin` `approved`, every check again): the first `pull`. It never starts under the tiles, a
preview or the power-off (`update_ask::Moment`: it waits until they close). Below the power rule
"Plug me in" shows for 5 s after the Yes and at every wake (any press or tap dismisses it,
`NUM|ota|question|plug_dismissed`), and the hub hears the Yes once as a `pull` of no chunks
(`NUM|ota|question|waits_for_power`). Anything that takes the screen closes it unanswered
(`NUM|ota|question|steps_back|why=…`); a dropped link hides it until the hub offers the same id
again, and a hub that does not within 30 s of the `welcome` has forgotten it
(`NUM|ota|question|ends`); `update-cancel` drops it. The Yes is kept for the transfer: the hub's
retry of the same offer (same id and image) is held approved and starts as an Update given does
(`NUM|ota|question|again_approved`). Only a `welcome` over `NK` from the pinned hub starts the 30 s
wait (`Question::welcomed`); the `pull` of no chunks is sent again until it went out once. An `auto` offer
while a transfer waits after a dropped link takes its place as a question (`NUM|ota|gives_way`).

**The update's screens cost nothing per frame:** `Ota::refresh` compares a small key (what the
screen says) and builds the `splash::Card` only when it changes (`Showing::Updating(n)` carries a
number, not the card; the moment is cloned only when that number moves). Held: the question
(an `Offer` of about 360 bytes with the manifest, the version), the card (under 100 bytes of
strings), the from/to strings; nothing else. The 8 gauge glyphs are baked at 176 px (about 124 KB
of flash, `SPLASH_SIZES`), drawn from flash. The transfer's buffers (about 41 KB) are reserved
before a transfer starts, as before, never while it only asks: `Ota::offer` takes the reservation
as a closure and calls it only for an offer that goes to a transfer now.

**What is kept in NVS** (namespace `shrimp`, all blobs, `shrimp_core::update::device`):
`fw_manifest` (the running image's manifest: its order, its release), `ota_try` and `ota_try_id`
(the image the last update restarted into, until reported), `ota_why` (why the firmware rolled
it back), `fw_floor` (u32). An image flashed by cable has no manifest: it counts as order 0 and
shows its hash. At boot the firmware removes what spike #155 left under these names with other
types and its own keys (`fw_keys`, `fw_dev`, `ota_epoch`): `NUM|ota|tidy|removed=…`. The spike's
floor (an epoch, not an order) goes with them.

**What the image is.** Its app description is `ota.rs`'s: the project `shrimp-firmware`, ESP-IDF's
version, and **no version, commit or build time** (ADR 0015, 5.4; `build.rs` no longer reads git;
ESP-IDF's own description is built without them too). The firmware shows itself as the release
its kept manifest names and its short hash (`0.3.0+5c25cc2`; a cable image only `5c25cc2`): in
`hello`, pairing and the tiles. It hashes the running image once at boot with the chip's SHA
accelerator (`NUM|ota|boot|…|hash_ms=…`), over the bytes its manifest's `sha256` covers (the
running or the tried manifest's size; the hub refuses an image file with anything after the
image's end, so the two agree). `image.sh` checks the release build's `.bin` and prints its size
and SHA-256; it refuses an image built with Wi-Fi or hub values (`with-env.sh`: setup.rs puts a
marker in every image saying whether it has them) and, with `SHRIMP_RELEASE=1`, one that
carries the TEST release key. It also refuses an image that holds a path of the build machine
(the checkout, `$HOME`, cargo's home, `/home/`, `/nix/store/`, a CI runner's directories): the
image is reproducible ([Reproducible images](#reproducible-images)). The bootloader carries its build date (`CONFIG_BOOTLOADER_COMPILE_TIME_DATE`),
but it is not part of an update. Also known: `ota.rs`'s app description names ESP-IDF `v5.5.2`
by hand (a compile-time check fails the build when esp-idf-sys's version differs), and
`sdkconfig.defaults` still says `CONFIG_PARTITION_TABLE_SINGLE_APP_LARGE`: the table ESP-IDF
builds is never flashed (`flash.sh` and espflash take `partitions.csv`), and the app and
bootloader read the table from flash, so it changes nothing; a custom-table setting would need a
path esp-idf-sys's generated project can find.

**Trust** (ADR 0015 section 2): the release keys compiled into `ota.rs` (`RELEASE_KEYS`, minus
`REVOKED`) and the pinned hub's firmware key, kept with the hub binding in NVS (`h0_fwkey`: the
hub's id and the key, counted only while that hub is the pinned one;
`shrimp_core::link::store::load_fw_key`; forgetting the hub drops it, following ADR 0015's
recommendation for open point 3). **Today `RELEASE_KEYS` holds one TEST key** (key id
`5bb8534e5eeee865`, its private half off the repository), and only with the cargo feature
`insecure-test-release-key` (a default feature for now: development builds). The hub mirrors it
(`TEST_RELEASE_KEY_SWITCH` in `packages/hub/src/update/manifest.ts`; a hub test keeps the two the
same; only a hub checkout trusts the key, never a release, see [releases.md](releases.md#the-hubs-release-tarball)). A release build (`SHRIMP_RELEASE=1 cargo build --release`) fails with the feature on
(`build.rs`), `SHRIMP_RELEASE=1 ./image.sh` refuses an image with the key, and the CI job checks
that both refuse it. Release CI (task 9) turns it off and brings the real keys. **`h0_fwkey` is written
only after a Yes on the panel** (task 4 of epic #174; `shrimp_core::update::trust`, the main loop
in `main.rs`, `keys::Keys::keep_fw_key`): the hub offers its key in `paired` (at pairing) or in
`firmware-key` over `NK` (`openshrimp device trust-firmware <name>`); anything else (version 2,
another hub, no pin) is ignored (`shrimp_core::update::trust::via` decides). The question
"Trust firmware key <fingerprint> from <hub>?" ("Trust the new firmware key … from <hub>?" when
another key is kept) is the control centre's `Page::Trust`, opened once nothing else of the OS's
is asking, no button is down and no finger is on the glass. The right button's whole hold says
Yes (a tap never does, `control::QUESTION_YES_BY_TAP`); the left hold, a tap on No, and leaving on
purpose (`Control::leave`: the middle hold, a flick up) say No; each counts only if it began
500 ms or more after the question was seen (`Control::question_seen`, set when its frame is on the
panel, past the fade up of a dark screen; `Control::accepts` with the hold's button-down time or
the touch's finger-down time, and a gesture with no finger-down seen does nothing). A second
button during a hold cancels it (`Control::button_down`, `Presses::void`), and `side`/`side_at`
change only for a press that is not ignored. Closed any other way (the screen going off, Forget
hub) it is not answered: it opens again on a lit screen, and only its first showing is news (it
wakes the screen); the screen keeps its normal timers. It never closes by itself. After a No
the hub is not asked again this boot (`declined-earlier`). The answer reaches the hub as `firmware-trust` once the link to the
pinned hub is up. "Forget hub" and `not-paired` drop the key (first) and close the question;
writing a pin drops a key left behind. Before the Yes a board takes only images signed by a key
in `RELEASE_KEYS` (`openshrimp device update <name> <image.bin> --manifest <signed manifest>`).
**Not tried on the board yet** (task 4 was built and tested on the host and in the simulator).
There is no developer mode, no unsigned image and no console command that changes trust.

**Versions and the lifeline** (task 5 of epic #174; `shrimp_core::update::lifeline`, the main
loop in `main.rs`):

- **`hello`.** On `NK` it says the hub's message version when that is this core's N−1, else its
  own (`hello_version` of the `hub` message's `v`). To a hub whose `hub` message said `lifeline`,
  it adds `image` and `order`: the running image (`IMAGE`, set at boot from `ota.running()`).
- **The `lifeline` message**, heard only from the pinned hub over `NK`:
  - it shows the "Older hub" card (design round 10's H1, #267: "Older hub · Update your hub ·
    hub x · shrimp y", or "Older shrimp · Your hub updates it"; `splash::Card::Older`, drawn in
    place of the control centre's `Page::Older`) once nothing else of the OS's is asking, and it
    stands: no press dismisses it. A middle hold opens the tiles over it (it shows again once they
    close; it never opens over them);
  - the link status says `refused: version`;
  - when the hub lists an image for this board at or above the floor that is not the one running,
    the card has the outlined pill "Go back" under the right button (below the floor no pill and
    "no way back to x"). A short right press or a tap on the pill (the right half of the top
    band) opens `Page::GoBack` in place: "Downgrade to <version>?", Cancel and Go back. It
    matters like the trust question (`Page::matters`, `Control::guarded`). It is seen when drawn
    (`question_seen`), and only input begun 500 ms after that counts. Only the whole hold of right
    says Go back; a tap may say Cancel, never Go back. Cancel (the left hold, a tap on Cancel, a
    short middle, leaving it) and 20 s without a press (`Control::lapse`) bring the card back
    (`OlderState::cancelled`). A second button cancels a hold. Closed by itself, it shows again
    at that step.
  - it opens only when it is first in the core's one order (`shrimp_core::screen::first` over
    `Layer::ORDER`): safe mode's card, an update under way, an overlay approval, the trust
    question, then this one; and only while the overlay is closed. One that is outranked closes
    unanswered (`Control::give_way`).
  - it also waits until no button is down and no finger is on the glass.
- **A new `lifeline` while the screen is open** (`lifeline::OlderState`): when what the hub
  says changes, the open screen closes unanswered and the new one shows, with the guard
  restarted. The Yes asks for exactly the image the question showed (`OlderState::yes`), and
  a Cancel on a screen that is no longer the newest leaves the newer news as it is
  (`OlderState::cancelled`).
- **What may go out** (`shrimp_core::update::outgoing::gate`, called through `may_send` in
  `main.rs`): trust answers and `update-report` wait until the pinned hub has answered (`welcome`
  or `lifeline`); `update-state` is dropped before that; `update-request` goes out only on the
  lifeline. So the trust answer reaches the hub on the lifeline too, which the hub needs before
  it lists an image signed by its own key.
- **Its Yes** sends `update-request`, and the hub's offer runs through every check as ever.
  When the hub turns it down (a non-fatal `error` `update`, `Effect::UpdateRefused`), the
  card shows again with the hub's words in place of "Update your hub"
  (`Older::refused`), with no pill. After the Yes the progress card runs from this firmware to
  the hub's, then "Restarting", and once the old image proved itself the strip says "Back on
  <version>" (#266). When the hub is updated, the next link gets its `welcome` and the card is
  gone without a word.
- **An image on the lifeline never gets a `welcome`**, so it never proves itself and goes back
  by itself.
- "This shrimp" shows **OpenShrimp** (the release) and **Firmware** (the short hash) from
  `firmware_text`.
- **Not tried on the board yet** (task 5 was built and tested on the host and in the simulator).

**The console** (read only): `firmware` prints one `FW|…` line: the running slot and its state,
the proof, the next slot and its size, the image's SHA-256 and what it says it is, its order,
the floor, the kept manifest's hash and order, the last try, the trusted key ids (release, test
marked; the hub's or none), a transfer under way, a report due.

## Choosing a board

Use the firmware flake from `crates/shrimp-firmware`. The default shell and `nix develop .#c6`
select the C6. Substitute `nix develop .#s3` throughout this guide for the S3. For example, to
build a clean S3 image without Wi-Fi credentials or the test release key, check it and flash it
**after backing up the board**:

```sh
nix develop .#s3 -c cargo build --locked --release --no-default-features
nix develop .#s3 -c python3 stack-check.py
nix develop .#s3 -c env SHRIMP_RELEASE=1 ./image.sh /tmp/shrimp-s3.bin
nix develop .#s3 -c ./with-env.sh ./flash.sh "$PORT" 80
```

The shell selects `MCU` and `CARGO_BUILD_TARGET` together. The targets have separate build
directories, component locks and `sdkconfig.defaults.<chip>` overrides. The chip cfg from
ESP-IDF selects the pins, panel reset, task stacks and update identity in `src/board/`.
Both scripts check the generated config. `flash.sh` detects the attached chip before writing.
`image.sh` checks the image header. Both boards use the same partition layout and rollback
rules. The hub checks the board and chip together. [Firmware CI](releases.md#firmware-builds) builds both boards and checks
reproducibility separately for each. A new release must include both images. An unchanged
image keeps its own first-shipped version and order within its channel.

## Toolchain (Nix, no global installs)

Everything comes from the crate's own flake: run `nix develop` in `crates/shrimp-firmware` (the
repo root's shell has no ESP tools, and the root workspace excludes this crate, so the gate
`bun run check` never builds it). Its own workspace is `crates/Cargo.toml` ([Reproducible
images](#reproducible-images)).

- **ESP-IDF v5.5.2** and Espressif's cross compilers come from
  [nixpkgs-esp-dev](https://github.com/mirrexagon/nixpkgs-esp-dev) (`esp-idf-riscv` or `esp-idf-xtensa`), patched to
  run on NixOS. Its setup hook exports `IDF_PATH`. The flake adds one upstream fix
  (`patches/esp-idf-4412b59933-verify-split-mmap.patch`, from ESP-IDF v5.5.5): without it
  `esp_ota_end` fails to verify an image as large as ours (ADR 0015, "the blocker"). Drop it with
  ESP-IDF v5.5.5 or later (epic #174's task 14).
- `ESP_IDF_TOOLS_INSTALL_DIR=fromenv` makes `esp-idf-sys` use that ESP-IDF and the tools on
  `PATH` instead of downloading its own (the downloaded gcc does not run on NixOS without
  `nix-ld`).
- C6 Rust: a **pinned nightly** with `rust-src` from rust-overlay (`rust-toolchain.toml`);
  `riscv32imac-esp-espidf` is tier 3, so std is built with `-Zbuild-std` (`.cargo/config.toml`).
- S3 Rust comes from [esp-rs/rust-build](https://github.com/esp-rs/rust-build/releases/tag/v1.100.0.0).
  `xtensa.nix` pins the compiler, matching std sources and Espressif libclang for bindgen.
  `handler!` in `main.rs` gives the largest handlers their own functions on Xtensa. Inlining
  the whole loop exceeded the range of Xtensa literal loads. The C6 keeps the inline blocks.
- `ldproxy` (linker wrapper), `espflash`, and `libclang` for bindgen (`LIBCLANG_PATH`).
- Crates: `esp-idf-svc` 0.54 / `esp-idf-hal` 0.48 / `esp-idf-sys` 0.39; `shrimp-core` as a path
  dependency (`no_std + alloc` inside the std binary).

Gotchas:

- **Nightly vs libc:** recent nightlies (seen with `nightly-2026-11-25`) build std against
  libc 0.2.190+, whose newlib `stat` no longer has `st_atime`/`st_mtime`, so std for `espidf`
  doesn't compile ("no field `st_mtime` on type `libc::stat`"). Pin a nightly whose std uses
  libc ≤ 0.2.189 (`nightly-2026-09-25` works) until std catches up. Check with
  `grep -A1 'name = "libc"' $(rustc --print sysroot)/lib/rustlib/src/rust/library/Cargo.lock`.
- **Relative paths in `sdkconfig.defaults`** (e.g. a custom partition CSV) resolve against
  esp-idf-sys's build dir, not the crate. Use a built-in table in sdkconfig and give espflash the
  real one with `--partition-table` (`flash.sh` does).
- **Extra ESP-IDF components** (`espressif/esp_websocket_client`, which `esp-idf-svc`'s
  WebSocket client needs on ESP-IDF 5) go in `[[package.metadata.esp-idf-sys.extra_components]]`
  in `Cargo.toml`; the component manager downloads them and writes `components_<chip>.lock`
  (committed). Changing that metadata does **not** rerun esp-idf-sys's build: run
  `cargo clean -p esp-idf-sys --release` first, or the Rust module stays missing. The S3's list
  is not that one: its dev shell points `ESP_IDF_SYS_EXTRA_COMPONENTS_FILE` at the file
  `tailnet/microlink.nix` makes, which replaces it ([below](#the-tailnet-on-the-s3-383)). A new
  WebSocket client version goes in both.
- The flake must be tracked by git (`git add`) before `nix develop` sees a change to it.
- The first build compiles all of ESP-IDF and std: expect several minutes (plus the nix download
  the first time); later builds are quick unless the toolchain, `sdkconfig.defaults` or the
  components change. Don't run two builds of the crate at once.

## Build, flash, monitor

```sh
cd crates/shrimp-firmware
nix develop -c ./with-env.sh cargo build --release
nix develop -c ./with-env.sh cargo clippy --release -- -D warnings   # the check for this crate
nix develop -c ./with-env.sh ./flash.sh $PORT 60              # flash, then 60 s of redacted log in logs/
nix develop -c ./with-env.sh ./flash.sh --monitor $PORT 600   # log only (the monitor resets the board)
nix develop -c ./with-env.sh ./flash.sh --send key $PORT 10   # a serial command, then 10 s of log (no reset)
nix develop -c ./image.sh <out.bin>                           # the image for an update over the air, checked
```

An image for the hub's `<data dir>/firmware/` (what a shrimp on the lifeline may go back to) is
always a plain `cargo build --release`, never one built with `with-env.sh`: the hub hands it to
any paired shrimp that says it is newer.

**No secrets by default:** `cargo build --release` alone makes an image with no Wi-Fi and no hub
URL in it; the board reads them from NVS ([Setup over USB](#setup-over-usb)). CI needs no dummy
values any more (the firmware workflow on PR #157's branch sets some: they can go).
**The migration build** (the desk board's, once): `with-env.sh` runs a command with
`OPENSHRIMP_WIFI_SSID`, `OPENSHRIMP_WIFI_PASS` and `OPENSHRIMP_WS_URL` (the hub's LAN listener,
e.g. `ws://192.0.2.10:7979/device`) from `.local/wifi.env` in the main checkout (or the file in
`OPENSHRIMP_ENV`). It splits each line on the first `=`, never sources the file and echoes
nothing. Such a firmware writes them into NVS on the first boot that finds none; NVS wins from
then on. `with-env.sh` around `flash.sh` still helps the redaction (the SSID in plain text).

`flash.sh` checks the sdkconfig (above), flashes with the bootloader ESP-IDF just built (rollback
on) and the crate's two-slot `partitions.csv`, **erases `otadata`** (the app goes into `ota_0`; without
the erase the bootloader keeps booting the slot an update chose last), then runs `espflash monitor` (which resets the board, so the log
starts at boot) under `timeout`, strips colour codes and redacts MAC addresses, IPv4 addresses,
the SSID and the public key (it prints the `device add` line for the key instead). Note that
espflash resets the board after a flash or an erase too: the boot the monitor shows is the
second one (a new key is drawn, unlogged, on the first). Agent shells are not interactive: `flash.sh` passes `--non-interactive`. The
USB-serial port re-enumerates on reset: if it is briefly missing, wait a few seconds and retry
before concluding the passthrough is down.

**In CI, apart from the gate:** `.github/workflows/firmware.yml` builds the crate in release and
runs clippy with `-D warnings` for `riscv32imac-esp-espidf` in the crate's own dev shell, and
makes and checks the update image (`image.sh`: its size and SHA-256 in the log), on
every pull request or push to main that touches `crates/` (the firmware's inputs: itself and
`shrimp-core`). It builds the secret-free image (no build-time values, as setup over USB
made the default) and uploads nothing. The Nix store and the cargo registry plus `target` (ESP-IDF's build included) are
cached (the build's key names the patched ESP-IDF, so a tree built with the unpatched one is
never restored); a cold run takes about 8 minutes, a warm one less. Still build and clippy the crate
yourself before a commit that touches it: the job only tells you afterwards.
The same workflow makes a release's image (`workflow_call` or a manual run with `release`) and
checks reproducibility weekly (the `repro` job): [releases.md](releases.md#firmware-builds).

## Reproducible images

The same sources give the same image, byte for byte, wherever and however they are built (#231):
the hub tells firmware apart by its SHA-256 (ADR 0015 5.4), so a build that differed would make
every shrimp update for nothing. What made it differ, and what fixes it:

- **Absolute paths in panic locations** (the checkout, `~/.cargo/registry`, the Nix store's
  rust-src for std): `.cargo/config.toml` sets the release profile's `trim-paths = "all"`
  (unstable: `[unstable] trim-paths`, read only by the firmware's own nightly build; never in
  `crates/Cargo.toml`, which stable cargo parses whenever it runs in another crate), so they read `shrimp-core/src/…`, `/cargo/registry/…` and `/rustc/<commit>/…`.
  ESP-IDF's C code already writes `/IDF/…` (`CONFIG_COMPILER_HIDE_PATHS_MACROS`, on by default).
  `image.sh` refuses an image that still holds a path of the build machine: the checkout (it
  fails when git cannot name it), `$HOME`, cargo's home, and any absolute path starting in a
  home, the Nix store, a temp or build directory or a CI runner's (`/home/`, `/Users/`, `/root/`,
  `/nix/store/`, `/runner/`, `/github/`, `/__w/`, `/tmp/`, `/build/`, `/var/folders/`,
  `/private/`, `/opt/`, `/srv/`, `/mnt/`; counted only where a path starts, so a trimmed
  `…/src/private/…` passes).
- **The checkout's place in every symbol:** cargo hashes a path dependency's place into the
  crate's identity, relative to the workspace root when it is inside it and absolute otherwise.
  The mangled names then differ by checkout, and rustc and LLVM order code by them: same size,
  different bytes. So the firmware's workspace root is **`crates/Cargo.toml`** (not this
  directory): its only member is `shrimp-firmware`, every other crate in `crates/` is in its
  `exclude` list (and belongs to the root workspace), and `shrimp-core` is inside it. The
  profiles and `Cargo.lock` live there; `.cargo/config.toml` keeps the build in this directory's
  `target/` and points esp-idf-sys at this directory (`CARGO_WORKSPACE_DIR`), where it finds the
  extra components and `sdkconfig.defaults`. **A new crate in `crates/` goes into that `exclude`
  list**: cargo run inside one that is missing takes `crates/Cargo.toml` for its workspace and
  fails ("error inheriting … from workspace root manifest"). The gate checks the list, that the
  file has no `cargo-features`, and that stable `cargo metadata` works inside each other crate
  (`scripts/check-firmware-workspace.ts`).
- **Already absent:** no version, commit, time or date (the app description is `ota.rs`'s own,
  `build.rs` reads no git; `image.sh` checks); the bootloader's build date is not in an update.
- **Do not set `CARGO_TARGET_DIR`:** esp-idf-sys finds its options from the target directory's
  place; one elsewhere silently drops the WebSocket component (the build then fails).

Checked on a dev machine (#231): the default build cold from two checkout paths, warm after
touching sources in both crates, and a commit that changes only hub code (cold, from the other
path) gave one image; the release build cold from one path and warm from the other gave one
image. To check it yourself: build in two checkouts (each with its own `target/`) and compare
`image.sh`'s SHA-256. CI's `repro` job ([releases.md](releases.md#firmware-builds)) does the same
on GitHub's runners.

## Stacks (#283)

Every task has a fixed stack, taken from the heap when it starts. Too small, and the board stops
with `Guru Meditation Error: … (Stack protection fault)` and the task's name, then restarts; on a
new image's first boot the bootloader goes back to the image before (#283: the main task, in the
keys' elliptic-curve arithmetic, about 4 s into the first boot).

**The rules:**

- **No deep crypto on the main task.** The keys (`Identity::from_seed`: a signature and its strict
  check, about 6.4 KB of frames), the sign-in (`Identity::sign`) and an update's signed manifest
  (`Manifest::verify`, through `update::assess`, `on_offer`, `device::proved`) run on a stack of
  their own: `stack::deep` starts a thread with a 10 KB stack (heap: 10 KB plus the task's few
  hundred bytes, while it runs, a few ms; freed after), waits for it and logs
  `NUM|stack|deep|what=…|used=…`. No heap for it: the caller fails soft. The stored key: not
  readable, so a key for this boot only and offline this boot (`keys: not readable`); no key at
  all, not even that one: a panic (a fault reset, which the boot record counts and an unproven
  update rolls back on; a clean restart would count for nothing). The sign-in: the attempt ends
  and the next one follows. An offer: answered all the same (`update::no_room_to_check`: its own
  transfer ends `failed`, `memory`; any other offer is refused `memory`, and a transfer under way
  for another offer goes on; `NUM|ota|no_stack_for_check`). A proof: tried again (above, step 5
  of the updates).
- **`main`'s frame stays small.** It lives as long as the device, so all `main` calls has the rest
  of the main task's 16 KB. State that lives as long as the loop and is larger than a few dozen
  bytes goes in a `Box`, built in its box (`boxed(…)`, or a constructor that returns
  `Box<Self>`, like `Ota::boot`): `Box::new(x)` in `main` would still keep `x` in its frame. The
  methods `main` calls once per event and that do real work are `#[inline(never)]` (every method
  of `Ota`): inlined, their locals land in `main`'s frame.
- **No stable sort in what draws.** `sort`/`sort_by` take a 4 KB scratch on the stack for more
  than 20 items; the core's drawing code sorts unstably on (key, place) instead (same order).

The S3 has a 20 KiB main stack, 20 KiB for the link and 6 KiB each for touch and the console.
Its checker reads Xtensa `entry` frames, direct calls and calls through a register loaded
from a known literal. Indirect calls can still escape it. Check the runtime stack minima too.

**The C6 budgets** (checked by `stack-check.py` in CI's firmware job, from the ELF, before any board
boots it): `main`'s own frame at most 6.5 KB (5,920 B after #283; 10,544 B in the image that
overflowed, 8,576 B in the one before); the main task's stack (16,384 B, as configured: ESP-IDF
adds 512 B of its own, `TASK_EXTRA_STACK_SIZE` without newlib's nano format, and keeps the
thread-local storage at its top, so the task's stack measured 16,880 B in the crash dump; the
check counts only the 16,384) holds the start (512),
`main`'s frame, the deepest chain of direct calls below it and 3 KB for what the check cannot
see; `main` reaches no elliptic-curve arithmetic by direct calls; each thread's stack (read from
the sources) holds its deepest chain plus its reserve (1 KB, more where the board measured more
than the chain: the link 3.75 KB, the audio 1.5 KB; `THREADS` in the script says why). It fails
closed: a thread of ours it cannot find in the ELF fails (unless it is listed as optional: none
is), and so does a thread of ours it finds that its list does not name. `--self-test` checks
the checker on a small disassembly of its own; CI runs it first. Run it yourself after a build:

```sh
nix develop -c python3 stack-check.py -v   # -v: each thread's deepest chain too
python3 stack-check.py --self-test
```

It cannot see calls through pointers (trait objects, formatting and the logger, fn pointers,
ESP-IDF's callbacks: the reserves stand for them), counts a recursion once, and may count a path
that never runs (on the safe side). It sees only the firmware's own code: ESP-IDF's tasks
(`sys_evt`, `tiT`, `wifi`, `websocket_task`, `esp_timer`) and their stacks are guarded by
nothing but the high-water marks below. It is a guard, not a measurement.

**The measurement** is FreeRTOS's high-water mark: the least stack a task has had left since boot,
in bytes. `NUM|stack|up|main=…|sys_evt=…|tiT=…|wifi=…|ws=…|esp_timer=…|console=…|buttons=…|touch=…`
after start-up, `NUM|stack|healthy|…` once the boot is healthy (a minute in), and
`NUM|status_stack|…` with the console's `status`; each of those adds a warning
`NUM|stack|low|task=…|left=…|at=…` for a task with less than 512 B left (and a `deep` call
that had less, `at=deep`). The link thread reports `stack_used` per job on C6
(`NUM|link|thread_end`) and the highest use since it started on S3 (`NUM|link|handshake_end`,
also `link=` bytes left in `status_stack`). The audio task reports `NUM|capture|…|stack used`. Read
`main=` after a busy minute (a full grid, an update): below about 2 KB is a finding, before a
board ever overflows. Measured on the board with #283 (an update, its first boot, a grid of 12 of 32 agents): main
7,648 B left at least (of 16 KB), the keys' own stack used 6,804 of 10,240 B, the proof's 7,260;
sys_evt 1,080, tiT 2,656, wifi 4,008, ws 2,444, esp_timer 3,720, console 2,284, buttons 1,764,
touch 3,028. Raising `CONFIG_ESP_MAIN_TASK_STACK_SIZE` costs its size in heap for good
(the bar: 90 KB free with a full grid); make `main` smaller first.

## Grid updates and memory (#285)

The hub offers `gridPatches` in the encrypted handshake. `Hello::for_link` echoes it
only after an offer, so a connection to an older hub still signs in. Both sides start
from complete definitions on every connection. Missing either half of the negotiation
means whole-array patches. See [ADR 0003](../adr/0003-device-protocol-and-controller.md).

`HubMessage::Grids` borrows the received frame. Each change names a widget revision
and an element. `Widget::patch_grid` validates the ids and replacements before editing
the vector, decoding one item at a time a second time to apply it. The trade is CPU
time for keeping only one extra decoded item at a time. A change can also
set or clear the grid name and count, advancing to `nextRev` when their presence changes.
Each list of changes, replacements or ordered ids is limited to 32 entries. The reader
borrows order lists from the frame and decodes one grid's ids at a time. A batch of
32 orders of 32 ids peaked at 6,656 extra bytes on the 64-bit host.

A rejected change invalidates later diffs. The board logs `display-resync` and reconnects
once for full definitions. It leaves `gridPatches` out of every subsequent `hello` until
reboot. Whole arrays skip unreadable items just as a definition does, so a future item
status cannot cause repeated disconnects.

Old words needed by a visible animation still cost memory. A settled hidden grid needs no snapshot.
In count-only panes with multiple items a headline can change without changing any
pixels. The device keeps the new words and pointer and skips that animation. During
a move it keeps the old layout available for both ends.

To check the allocation cost on a host, run
`nix develop -c cargo test -p shrimp-core --test memory -- --nocapture`. The 64-bit
test with 32 items at the CJK limits measured 25,650 extra bytes for a whole array,
5,664 for one replacement and 6,112 for all replacements. This counts from decode
through apply with the previous state needed for animation. It excludes the receive
buffer and the subsequent layout and drawing.

For a board comparison, replay one grid of 12 and four grids of three, then put two
away and open the shelf. Repeat at 32 items only in the probe. Let each scene settle
and queue a full burst of headline changes twice a second for a minute, then try
single edits. Repeat with failed and done alternating across four projects (counts
and items change together), then working and done (the widget status also changes
and each project needs a fresh definition). Compare the minimum free heap **during that window** and the smallest
sampled largest free block with the reading at rest. The boot minimum includes Wi-Fi
and sign-in. On S3 report internal byte-addressable RAM separately from the total
including PSRAM. Check `NUM|move` and note whether the text actually appears in the
pane. The S3 replay used Wi-Fi and local synthetic messages through the event queue.
It excludes WebSocket and Noise overhead. A C6 run with the actual link is needed
before increasing the shared cap.

## Run a hub for the board

The board connects out to the hub's LAN listener (`--lan`, see [hub.md](hub.md)) and signs in;
pair it first (above). No `--lan-allow-unsigned`: the firmware no longer sends an unsigned
`hello`.

```sh
bun run hub serve --port 7978 --lan <this machine's LAN address>:7979 --config-dir <a temp dir>
bun run hub device add desk <public key> --config-dir <the same dir>     # flash.sh prints it
bun run hub token create --name feeder --config-dir <the same dir>      # for the agents API
curl -s -X PUT http://127.0.0.1:7978/api/agents/demo -H "Authorization: Bearer $TOKEN" \
  -d '{"label":"openshrimp · main","state":"working","detail":"cargo build"}'
```

- Ports: the ones `LOCAL.md` lists as free; `OPENSHRIMP_WS_URL` names the LAN one.
- The machine's firewall must accept the LAN port: NixOS drops all inbound ports except the ones
  in `networking.firewall.allowedTCPPorts`. Changing that is the user's call, not an agent's.
- Listen only for the duration of the test, and stop the hub afterwards.
- A board paired with a test hub is **bound** to that hub's id: `forget-hub` before you hand it
  back (or it shows "Other hub" at the user's hub). A board **pinned** to a test hub by pairing
  (version 3) shows "Can't verify" at any other hub: `forget-hub` (or KEY held at boot) takes it
  back to version 2, and the user's hub pairs it again by its code.
- What the board shows is what the simulator shows in Hub mode for the same hub (`bun run demo`
  on the same port, then open it), at rest.

## Reading the log

Lines starting with `NUM|` carry the numbers (grep them out of the redacted log):

| Line                                                                    | Says                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NUM\|heap\|<when>\|free=…\|min_free=…`                                 | free heap at boot, after the screen, Wi-Fi up, socket open                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `NUM\|boot_screen\|…`                                                   | compose, render and draw time of the boot screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `NUM\|wifi_up_ms\|since_boot=…`                                         | Wi-Fi joined (and `wifi_up_again` after a drop); `wifi_disconnected` with the reason code                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `NUM\|ws_open\|…`, `NUM\|challenge_ms\|…`                               | socket open, and how long the hub's challenge took to arrive                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `NUM\|signed_hello\|…`                                                  | the challenge signed and `hello` sent: `sign_us` (Ed25519), `total_us` (with encoding and send)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `NUM\|first_welcome\|…`, `NUM\|reconnect_ms\|…`                         | in at the hub; after a drop, from the drop to `welcome`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `NUM\|msg_to_flush_us\|…`                                               | from a hub message's arrival to the last strip on the wire, with compose / render / draw time and strips drawn                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `NUM\|dots_frame\|…`                                                    | a redraw for the position dots alone (their brief ending, a frame of the shrink): compose, render, draw, strips, rows                                                                                                                                                                                                                                                                                                                                                                                                          |
| `NUM\|redraw\|…`                                                        | a redraw without a message (screen change)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `NUM\|steady\|…`                                                        | every minute: uptime, heap, link, clock, widgets, messages, redraws, ticks, moves (`morphs`, `in_place`, `crisp_fallbacks`, `moving_fallbacks`), presses, events sent/acked                                                                                                                                                                                                                                                                                                                                                    |
| `NUM\|move\|<from>-><to>\|…`                                            | a move (`<frame>:in-place`: content in place): `done` or `interrupted`, `morph`, `floor`, `budget`, `moving_at`, `crisp_at`, frames, `late`, `slowed`, compose/render averages, `prepare_us`, `morph_heap`, `free`, `iv`, `busy`                                                                                                                                                                                                                                                                                               |
| `morph: frames over …`                                                  | a move fell back to crisp                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `NUM\|clock\|…`                                                         | SNTP took over (`step_ms`: how far the hub's clock was off), or how far a later `welcome` is off                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `NUM\|resend\|events=…`                                                 | events sent again after a `welcome`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `NUM\|wifi_drop\|…`, `NUM\|status\|…`                                   | the serial commands `wifi-drop` and `status`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `NUM\|bench\|…`, `NUM\|tune\|…`                                         | the serial commands `bench` and `tune`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `button: <boot\|pwr\|key> (<left\|middle\|right>) down\|up`, `input: …` | a button edge; what a press did (woke the screen, answered a Choice, went to the hub, as which name, waits for the link, ignored)                                                                                                                                                                                                                                                                                                                                                                                              |
| `NUM\|idle\|…`, `idle: …`                                               | the screen dims, goes off, wakes (sleep-out time, the first draw)                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `NUM\|battery\|…`                                                       | at boot and every 5 minutes: USB, battery, charger phase, percent, mV                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `NUM\|press\|<act>`, `NUM\|hold_frame\|…`, `NUM\|os_frame\|…`           | what a press did (`Short`, `Long`, `Tiles`, `KeepHolding`, `StayOn`, `Off`, `PowerOff`); a frame of a hold over the hub's scene; a frame of the control centre or the hold's screens                                                                                                                                                                                                                                                                                                                                           |
| `NUM\|pmic\|power_key\|…`, `NUM\|power_off\|…`, `control: …`            | REG 27H / 22H at boot and T; the power-off (`dry` or `real`, the register read and written); what the tiles did and show                                                                                                                                                                                                                                                                                                                                                                                                       |
| `NUM\|talk\|…`, `NUM\|talk_frame\|…`                                    | the overlay: opened by a double press, each `talk` from the hub, `stop`, `listen_taken` (the hub's `ack`: audio goes out), `listen_refused` (an `error` before it), `listen_again` (the hub turned it to listening), `first_speech`, `link_lost`, `scene_cut`; a redraw only the overlay asked for (`level=true`: the level's step changed; `scene_cut`: the scene under it)                                                                                                                                                   |
| `NUM\|link\|close\|by=…`, `NUM\|link\|send_fail\|…`, `NUM\|ws\|…`       | why a connection closed (the board's reason, Wi-Fi, or the socket), a sealed frame that did not go out, the client's error event and the hub's close frame ([Voice capture](#voice-capture-123), "When a send stalls")                                                                                                                                                                                                                                                                                                         |
| `NUM\|capture\|…`                                                       | voice capture: `open` (the I2S channel's heap, the codec's set-up), `settle` (the first blocks' RMS), `go`, `first_frame` (its header in hex), `end` (sink, why, blocks, frames sent, last sequence number, failed sends, overruns, read gaps and send times, level, stack used, lowest free heap), `close`, `stack`                                                                                                                                                                                                           |
| `NUM\|boot\|…`, `NUM\|halt\|…`, `NUM\|status_boot\|…`                   | safe mode (#105): the boot's decision, each stage, healthy, the serial commands; a halt every 30 s; the boot's part of `status` ([Safe mode](#safe-mode-105))                                                                                                                                                                                                                                                                                                                                                                  |
| `NUM\|stack\|…`, `NUM\|status_stack\|…`                                 | the least stack each long-lived task has had left (bytes): after start-up (`up`), once healthy, in `status`; a deep call's own (`deep`: `used`, `stack`, `us`; `deep_refused`: no heap for it) ([Stacks](#stacks-283))                                                                                                                                                                                                                                                                                                         |
| `NUM\|ota\|…`, `NUM\|firmware\|…`, `FW\|…`                              | updates over the air ([Updates over the air](#updates-over-the-air-186)): the boot's slot, state, image hash, order and floor; an offer, accepted or refused (the reason); `begin`, `progress` every 10 % (ms, the slowest write, heap), `transfer`, `end` (ESP-IDF's check), `restart`; `proven` or `rollback` (`rollback_refused`, `mark_valid_failed`: see the section); the report; `adopt` (a cable image made the `otadata` entry, valid); `proof_kept` etc; `tidy` (the spike's keys removed); the console's `firmware` |
| `settings: …`                                                           | the kept `tune` settings loaded at boot                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `NUM\|setup\|…`, `NUM\|wifi\|join\|…`, `SETUP\|…`                       | setup over USB: where the Wi-Fi came from at boot, a command (never its values), saved, refused, a scan; the station joining new values; the replies for the host ([Setup over USB](#setup-over-usb))                                                                                                                                                                                                                                                                                                                          |
| `KEY\|<key>\|fingerprint=…`, `keys: …`                                  | the public key (redacted to `<key>` by `flash.sh`), the fingerprint, the hub the board is bound to                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `hub: NOT PAIRED`, `SIGN-IN FAILED`, `OTHER HUB`                        | why the board is not in, with the fingerprint or the two hub ids                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## Board facts (ESP32-S3-Touch-AMOLED-2.16)

Cross-check the [Waveshare schematic](https://docs.waveshare.com/ESP32-S3-Touch-AMOLED-2.16)
and [examples](https://github.com/waveshareteam/ESP32-S3-Touch-AMOLED-2.16) before changing
`src/board/s3.rs`. All GPIO numbers in the older measurements and walkthroughs are for the C6.

- **Panel** CO5300 via SPI2 at 40 MHz, CS 12, CLK 38, D0–D3 on 4–7, reset 39.
  MADCTL is 0xa0 as in Waveshare's HelloWorld. Reset with the GPIO. Leave the S3's AXP2101
  rails at their power-up settings. The C6's ALDO voltages and reset sequence are board-specific.
- **I2C** SDA 15, SCL 14. AXP2101 at 0x34, touch at 0x5a (CST9220, 480×480,
  interrupt 11, reset 40). The ES7210 answers. Its I2S pins are MCLK 42, BCLK 9,
  LRCK 45 and data in 10. The speaker's ES8311 (0x18) is on the same three clocks, with its
  data on 8. Its amplifier (NS4150B) is on while GPIO 46 is high, with 10 K to ground.
- **Buttons** BOOT on 0, PWR via SYS_OUT on 16 (active high), KEY on 18.
- **Memory** 16 MiB flash, 8 MiB octal PSRAM at 80 MHz. Large allocations can use PSRAM.
  The panel writes the same ten 48-column strips as the C6. Watch `NUM|internal` as well as
  `NUM|heap`. Plenty of free PSRAM does not guarantee room for a task stack or DMA.
  After a long stretch of failed connections the board had 43,223 bytes free internally,
  but its largest block measured only 16,384 bytes just before thread creation failed.
  The S3 allocates the handshake stack before Wi-Fi starts to avoid needing that block
  on reconnect. Check `status` for internal RAM and stack minima. To exercise a reconnect
  with a paired board, send `wifi-drop 1`, wait for `NUM|internal|link_up`, then confirm
  `link=Live`, `encrypted=true`, `pinned=true` and increasing uptime in `status`.
  Repeat several times. A watchdog reset once followed `NUM|link|close|by=wifi`.
  On Wi-Fi loss the S3 stops the WebSocket client before dropping it, to avoid a
  blocking close frame on the dead connection. The clean close before an update stays.
- **First board (#286)** With the USB setup build the splash took 8.6 ms to render and
  24.6 ms to write, the main task had 11,156 bytes left at the 60 s healthy mark and the
  battery reported voltage, percentage and USB charging. USB setup joined Wi-Fi. Both the
  setup and a speed change survived a reflash. The owner confirmed orientation, smooth
  motion, touch and all three buttons with both boards on the same hub. Check the scan
  direction separately before changing pacing. Microphone tests require room consent.

## Board facts (ESP32-C6-Touch-AMOLED-2.16)

- **Panel:** CO5300, 480×480, QSPI on SPI2: **CS = GPIO 15**, CLK 0, D0–D3 = GPIO 1–4, mode 0,
  40 MHz. Commands are a 32-bit word `0x02 << 24 | cmd << 8` on one line; pixels use
  `0x32 << 24 | 0x2C << 8` with data on four lines, RGB565 big-endian. No reset GPIO. The CO5300
  wants even window starts and sizes. It scans along x, right to left (spike #22).
  Waveshare's ESP-IDF demo has a stale `BSP_LCD_CS (GPIO_NUM_5)` in `user_config.h`; the demo
  actually uses its constructor default, 15 (GPIO 5 is the touch interrupt). With CS on 5 the
  panel stays dark and nothing in the log says so.
- **Power:** AXP2101 PMIC at I2C 0x34 (SDA 8, SCL 7). ALDO1–4 at 3.3 V must be on; the panel's
  "reset" is power-cycling ALDO3 (on, off, on, 100 ms apart), then the init sequence (software
  reset, sleep-out + 600 ms, vendor page settings, COLMOD 0x55, brightness 0x51 = 0xFF, display
  on). Screen off: 0x51 = 0, 0x28, 0x10; on: 0x11, 130 ms, draw, 0x29 (spike #9).
- **Battery:** the AXP2101's status 1 (0x00: bit 5 VBUS good, bit 3 battery present), status 2
  (0x01: bits 6:5 current direction, 2:0 charger phase), gauge percent 0xA4 (gauge on: 0x18 bit
  3), VBAT 0x34/0x35 (13 bits, mV; ADC channel on: 0x30 bit 0). Read only. The power key (the
  middle button): REG 27H OFFLEVEL 6 s (0x14), REG 22H 0x06; the power-off is REG 10H bit 0
  ([The hold and power off](#the-hold-and-power-off)).
- **Touch:** Hynitron CST9220 (CST92xx family) at I2C 0x5A (the PMIC's bus), INT = GPIO 5, RST = GPIO 11
  ([Touch](#touch-145)).
- **Radio:** Wi-Fi 6 on **2.4 GHz only**. A 5 GHz-only network never shows up in a scan.
- **Buttons** (left to right on the top edge, confirmed on the board in #58): BOOT = GPIO 9 (0 =
  pressed), PWR = the PMIC's PWRON inverted onto GPIO 18 (1 = pressed), KEY = GPIO 10 (0 =
  pressed). No reset button. KEY (right) held 3 s at boot forgets the hub. Don't hold BOOT while the
  board powers up: GPIO 9 is a strapping pin (download mode).

## The spikes

Spikes #9 (bring-up, link numbers) and #22 (scaled glyphs, tearing, scan direction) are at tags
`spike/9` and `spike/22` (`spikes/c6-bringup/`, never merged): their READMEs have the benchmark
and tearing demos and the rerun recipes. The firmware took the toolchain, the panel and PMIC
code, the Wi-Fi connect and the WebSocket client from there.

## Back up and restore stock

Before the first flash of a board, read the whole flash twice and compare:

```sh
mkdir -p .local/stock-flash && cd .local/stock-flash
espflash read-flash --port $PORT --non-interactive 0 0x1000000 a.bin   # 16 MB, ~2 min
espflash read-flash --port $PORT --non-interactive 0 0x1000000 b.bin
sha256sum a.bin b.bin    # must match; keep one copy and the checksum
```

Sanity-check the image: byte `0xE9` at offset `0x0` (bootloader) and a partition table at
`0x8000` (entries start with `AA 50`). Restore by writing the whole image back:

```sh
espflash write-bin --port $PORT 0x0 stock.bin
```

The restore has not been exercised yet.
