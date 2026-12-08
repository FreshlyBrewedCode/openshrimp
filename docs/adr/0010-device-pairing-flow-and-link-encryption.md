# 0010: Device pairing flow and link encryption

- Status: proposed (2026-12-08), for the user to decide; builds on
  [ADR 0009](0009-device-identity-and-pairing.md) (step 1 is built). Measured on the board in
  spike [#83](https://github.com/FreshlyBrewedCode/openshrimp/issues/83) (2026-12-08): the
  numbers below are the spike's, not estimates

## Questions for the user

Each with the recommendation in one line. Everything below assumes the recommendations.

1. **Link encryption: Noise or TLS?** Noise (`NK` to connect, `NX` to pair) through the `snow`
   crate, built once in Rust for the board, the hub and the browser. It is the only option the
   browser simulator and Bluetooth can use as well. Measured on the C6 (#83): a connect takes
   70 ms against TLS's 274 ms, 4 KB of peak heap against 36 KB, and 64 B per session against
   26 KB. Its one cost is flash: **+172 KB**, where TLS adds 3 KB because the WebSocket client
   already links it.
2. **How long is the code?** Six digits shown as `481 516` instead of the boards' four (`4815`):
   one chance in a million for an attacker in the middle rather than one in ten thousand, as in
   Bluetooth's numeric comparison. The Pair 2 board needs a smaller size for the code.
3. **QR code now or with the phone app?** With the phone app. Pairing from the CLI uses only the
   code to compare (boards Pair 2 and Pair 3), and nothing on a computer scans a QR code. What the
   QR code will carry is reserved here.
4. **Wi-Fi without a rebuild: USB now, Bluetooth later?** Yes: `openshrimp device setup` over the
   USB cable, then straight into pairing. No access point or captive page on the device. Setup
   over Bluetooth comes with the phone app.
5. **When may a shrimp ask to pair?** Only while `openshrimp device pair` runs (a window of 5
   minutes, one shrimp at a time). Pairing is never open by default.
6. **Must the simulator pair on loopback?** Yes, the same way as a board. An unsigned simulator
   only gets in with `serve --dev`, which `bun run demo` passes.

## What you will do, and what it protects you from

_For someone who has never heard of Noise or TLS._

**Setting up a new shrimp.** Plug it into your computer with the USB cable and run
`openshrimp device setup`. It asks for your Wi-Fi name and password and gives them to the
shrimp over the cable. Then it waits for the shrimp to find your hub on the Wi-Fi. A few seconds
later the shrimp shows six digits and asks "Same on your computer?". Your terminal shows six
digits too. If they are the same, press **Yes** on the shrimp and type `y` in the terminal, then
give it a name. The shrimp celebrates: it is paired. Unplug it. It comes back by itself after every
restart, every Wi-Fi drop, and after the hub moves to another address.

A shrimp that already knows your Wi-Fi (a second pairing, or after you forgot the hub) needs
only `openshrimp device pair` and the same comparison. Later the phone app replaces the
terminal: it scans the shrimp's QR code and sets up Wi-Fi over Bluetooth.

**Removing it:** `openshrimp device remove desk` on the computer, or "Forget hub" in the shrimp's
control centre. Either way the shrimp goes back to "Looking for a hub".

**What this protects you from:**

- **Someone else on your Wi-Fi** (a guest, a hacked smart plug) cannot read what your shrimp
  shows (session titles, the first lines of prompts, your answers). Everything between the
  shrimp and the hub is encrypted.
- **A fake hub** cannot take over your shrimp. After pairing the shrimp only talks to the hub it
  paired with and can check that it really is that hub. A fake hub cannot show it anything or
  collect your answers.
- **Someone in the middle** during pairing (a device on your network that sits between the
  shrimp and the hub) would make the two screens show different digits. That is why you compare
  them. Its chance of making them match is one in a million, and each attempt needs you to say
  yes.
- **A neighbour's shrimp or hub** on the same network cannot pair with yours by accident: pairing
  is open only while you run the command, and only after you have compared the digits.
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

Constraints this design is checked against:

- **Principle 5 (safe by default):** pairing and the LAN listener are explicit grants. Nothing is
  open by accident.
- **Principle 7 (any controller, one protocol):** the same scheme must run over WebSocket now and
  Bluetooth GATT later (ADR 0003: transport-independent). The controller may later be a phone.
- **Principle 8 (approachable):** one command and a comparison, no MCP, no certificates, no IP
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
  a maintained library, but no primitives and no new handshake.

## Threat model

What is worth protecting: the **screen content** (what agents do, prompt lines, asks), the
**answers** (an answered ask can approve an agent's action), and **which device** answered.

| Attacker                                                                   | Can                                                       | Must not be able to                                                                       |
| -------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **A1 passive on the LAN** (a guest, a hacked IoT device, open Wi-Fi)       | read every packet                                         | read content or answers                                                                   |
| **A2 active on the LAN** (ARP or mDNS spoofing, its own hub or device)     | answer mDNS, intercept and change traffic, run fake peers | pose as the hub to a paired device, pose as a paired device to the hub, sit in the middle |
| **A3 a neighbour's shrimp or hub** on a shared network (a flat, an office) | try to pair, advertise a hub                              | pair without the owner's action on both sides                                             |
| **A4 a rogue device asking to pair** (spam, bait)                          | connect as often as it likes                              | be paired without the user comparing codes; flood the CLI                                 |
| **A5 physical access to the board**                                        | read NVS over USB (no flash encryption): seed, Wi-Fi      | more than ADR 0009 accepts: pose as that device until it is removed                       |
| **A6 a copy of the hub's config dir** (a backup, synced dotfiles)          | read the hub's link key                                   | (accepted, like any server key) pose as the hub to its devices until the key is rotated   |
| Out of scope                                                               | a compromised hub machine; malicious firmware; radio DoS  | the device link is not the defence there                                                  |

What follows from it: A1 needs encryption. A2 needs the device to authenticate the hub (a key
learned at pairing and pinned) and the pairing itself to resist a man in the middle. A3 and A4
need pairing to be opened on purpose, on the hub side, and to be confirmed on both sides.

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
  then on, but the device does not know whose key that is: the code comparison (below) settles
  it, and the device pins the key afterwards.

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
in the image. It is the suite ESPHome's
native API uses on ESP32s
([`Noise_NNpsk0_25519_ChaChaPoly_SHA256`](https://developers.esphome.io/architecture/api/protocol_details/)),
which shows the approach works on the same chips and that independent implementations of this
suite exist (Python, JavaScript, C++, Elixir).

**One implementation, three places.** A small Rust crate, `shrimp-link` (Apache-2.0 like the
protocol), wraps [`snow`](https://github.com/mcginty/snow) with our framing, the signed payload,
the commit-reveal and the code. It is built natively for the firmware and to WebAssembly for the
hub (Bun) and the lab (browser). The repo already builds `shrimp-core` for `wasm32-unknown-unknown`
and has `wasm-bindgen` in the dev shell. `snow`'s default resolver uses pure-Rust primitives
(`curve25519-dalek` is already in the firmware through `ed25519-dalek`; `chacha20poly1305`,
`sha2`). On WebAssembly it needs `getrandom` 0.4 with its `wasm_js` feature
([`snow` README](https://raw.githubusercontent.com/mcginty/snow/main/README.md),
[`getrandom`](https://github.com/rust-random/getrandom)).

**Dependencies.** `snow` is pinned exactly (`=0.10.3`, the version the spike measured).
It brings `curve25519-dalek` 5.1 and `sha2` 0.11, while `shrimp-core`'s `ed25519-dalek` 2.2 uses
`curve25519-dalek` 4.1 and `sha2` 0.10: the image carries **two copies of each**, and they are part
of the measured +172 KB. Task 1 aligns them where it can: an `ed25519-dalek` on dalek 5 once one
is released, or a `snow` resolver over the crates `shrimp-core` already has. Until then the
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
ms a side in Bun and 0.3 ms in Chromium. Board ↔ Bun over the LAN: 3 of 3 pairings with matching
codes, 20 of 20 NK connects. Board ↔ Python `noiseprotocol` 0.3.1 (an independent implementation)
as the hub: the NX pairing with the code and an NK connect both worked. So firmware or hubs
written elsewhere can speak this (principle 7), and the test vectors have a second implementation
to be checked against.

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
  A code over the certificate's hash would work without one, but it all adds up.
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
implementation of our own framing and code to test. WebCrypto now has X25519 in all three
engines (Chrome 133, Firefox 130, Safari, [caniuse](https://caniuse.com/mdn-api_subtlecrypto_derivebits_x25519)),
so a WebCrypto-based implementation stays possible for others: the protocol does not depend on our
crate.

### 2. The pairing flow on a LAN

The device already has Wi-Fi (setup is section 3).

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
  it connects in pair mode. With several (two people pairing at the same moment), it lists their
  names and the first four characters of their fingerprints, and the user picks one with the
  buttons. With none it keeps looking, and the hint says what to run.
- **mDNS is not trusted.** Anyone can advertise anything. A spoofed entry can only waste a
  connection attempt: a paired device checks the hub's key in the handshake, and an unpaired one
  pairs only after the codes match.
- **The device:** Espressif's `mdns` component (`espressif/mdns`, a managed component next to
  the WebSocket client: `mdns_query_ptr` or `mdns_browse_new`,
  [docs](https://docs.espressif.com/projects/esp-protocols/mdns/docs/latest/en/index.html)).
  **The hub:** Bun has no mDNS. A JavaScript responder (such as `bonjour-service` or
  `multicast-dns`) or the system's Avahi. The task picks one after checking that it coexists with
  an Avahi that already holds port 5353. Not verified here.

#### Opening a window on the hub

Pairing is opened on purpose (principle 5): `openshrimp device pair` (later a button in the PWA)
opens a **window of 5 minutes** for **one** shrimp (`--keep-open` keeps it open for several). If
the LAN listener is off, the command asks "Let shrimps on your network reach this hub? [Y/n]" and
saves the answer in the hub's settings. That replaces `--lan <address>` for most people: the hub
listens on every interface on its LAN port, still for `/device` only. `--lan` stays for experts
who want to choose the address.

The CLI talks to the running hub over its loopback HTTP API, with an owner credential the hub
creates at first start (a 0600 file in the config dir). The PWA will use the same API.
**`devices.json` keeps its single writer, the CLI:** the CLI writes the new device when both
sides have said yes, and the hub, which watches the file, sees it within a second and finishes
the pairing.

#### The handshake and the code

```
device (unpaired)                                       hub (window open)
 │ ── 0x03 0x02 ‖ NX msg 1: e ────────────────────────────▶ │
 │ ◀──────── NX msg 2: e, ee, s, es, payload hub{…} ────── │  hub's static key, encrypted
 │ ── pair {key, sig over h} ─────────────────────────────▶ │  the device's Ed25519 identity
 │ ◀──────────────────────── pair-commit {c} ───────────── │  the hub commits first
 │ ── pair-nonce {Nd} ────────────────────────────────────▶ │
 │ ◀──────────────────────────────── pair-reveal {Nh} ──── │  the device checks c
 │      code from h, Nd, Nh on both sides (below); the shrimp and the CLI show it
 │ ── pair-answer {yes} ──────────────────────────────────▶ │  "Yes" on the shrimp
 │ ◀──────────────────────────────── pair-answer {yes} ─── │  "y" in the CLI; the CLI writes devices.json
 │ ◀──────────────────────────────────── paired {name} ─── │  the device pins the hub's key, celebrates
 │ ── closes; reconnects at once with NK ─────────────────▶ │
```

**Why a code over the handshake, with a commitment.** The code is a short authentication string
over the whole handshake hash, which covers both ephemeral keys, the hub's static key and (through
the signed `pair` message) the device's key. A man in the middle runs two handshakes with two
different hashes, so the two screens show different codes. Without the commitment it could try
keys until the two codes match (10⁶ tries take moments). With it, the hub's nonce is fixed before
the device's is known, and the device's before the hub's is revealed, so the attacker's chance is
one in 10⁶ per attempt, and each attempt needs a "yes" from the user. This is the scheme of
Bluetooth LE Secure Connections' numeric comparison, whose security rests on the commitment
hiding the nonce ([Bluetooth pairing, part 4](https://www.bluetooth.com/blog/bluetooth-pairing-part-4/)).

**Why both sides confirm.** "Yes" on the shrimp protects the shrimp from a fake hub (it pins only a
hub whose code the user saw match). "y" in the CLI protects the hub from a rogue device. The CLI
also shows the device's key fingerprint, which the shrimp shows on its pairing screen too.

**Alternatives considered:**

- **Trust on first use with a fingerprint compare.** Twelve hex characters are not compared in
  practice. A 48-bit fingerprint can be ground offline by a determined attacker. And it covers only
  one direction. Rejected.
- **A PAKE (CPace or SPAKE2) with a code shown on the device and typed into the CLI.** Strong
  (one online guess per attempt) and it forces the user to look. But it needs a PAKE on all three
  platforms, where Rust and JavaScript implementations are young and not audited, and it gives the
  device no way to confirm (the user types on the hub side only). Typing the code could be added
  to the CLI later as extra friction against a careless "y", on top of the comparison.
- **A Noise pre-shared key from a 6-digit code (`XXpsk`, `NNpsk0`).** A low-entropy PSK can be
  brute-forced offline from one recorded handshake. Rejected. (A 128-bit secret in the QR code
  is fine as a PSK: that is how the phone app's path can work later, below.)
- **Pairing over the USB cable** (the CLI swaps both public keys over serial). The cable is a
  trusted channel, so it would be secure. But it works only when the board is plugged into the
  hub's machine, and it would be a second pairing path to secure and test. It stays as the expert
  hatch "by hand" (section 4), not the flow.

**Code length: six digits.** Four digits give an attacker one chance in 10⁴ per user "yes", six
give one in 10⁶ (Bluetooth uses six). Shown as two groups of three (`481 516`) in the Pair 2
layout. Six digits at the boards' code size do not fit in 240 units, so the code drops a size
(question 2).

#### What each side shows

| Moment                         | Shrimp                                                                        | CLI                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| No Wi-Fi set up                | "Not set up" · "connect USB"                                                  | (`device setup` finds the board on USB)                                                |
| Unpaired, no window            | "Looking for a hub" · "run: openshrimp device pair"                           |                                                                                        |
| Window open, several hubs      | the hubs' names and fingerprints, pick one                                    |                                                                                        |
| Handshake done                 | **Pair 2:** "Same on your computer?", `481 516`, No / Yes; small: "key 21fe…" | `A shrimp wants to pair (key 21fe-31df-a154). Code 481 516. Same on the shrimp? [y/N]` |
| One side said yes              | Yes filled, "waiting for the computer"                                        | "waiting for the shrimp…"                                                              |
| Both yes                       | **Pair 3:** celebration, "Paired", the hub's name                             | `Name it [shrimp]:` then `Paired: desk (21fe-31df-a154)`                               |
| Either said no, or 2 min pass  | "Not paired" · "codes differed?"                                              | `Not paired. If the codes differed, something else answered; try again.`               |
| Window closed meanwhile        | "Hub not pairing" · "run: openshrimp device pair"                             | (the command has ended)                                                                |
| Another shrimp pairing already | "Hub busy" · "try again in a moment"                                          | (shows only the first)                                                                 |

The CLI tells the user not to say yes if the shrimp in front of them shows nothing or another
code: that is the rogue-device case (A4), where a stranger's device reached the window first.

#### Failure cases

| Case                                                       | What happens                                                                                                                                                                                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commitment does not match the reveal                       | the device closes and shows "Pairing failed"; the hub logs it                                                                                                                                                    |
| The link drops before `paired`                             | the device pins nothing and stays unpaired. If the CLI already wrote the key, the next pairing simply re-pairs the same key (no duplicate)                                                                       |
| `paired` arrives, the device loses power before NVS commit | the device is unpaired, the hub lists it; pairing again repairs it                                                                                                                                               |
| A pair-mode connection when no window is open              | the hub completes the handshake, says `pairing: false` in its payload, and closes; the device shows "Hub not pairing"                                                                                            |
| A second shrimp during a pairing                           | `error pairing-busy` (fatal) after the handshake                                                                                                                                                                 |
| Flood of pair attempts                                     | one pairing at a time; handshakes from one address rate-limited; refusals summarised in the log as today                                                                                                         |
| A paired device's NK handshake fails                       | the hub's key changed (config lost) or someone is in the middle: the device cannot tell. It shows "Can't verify the hub" · "pair again: hold KEY" and keeps retrying with the backoff. It never unpins by itself |
| `not-paired` from the hub over a verified NK channel       | the hub removed this device: the device forgets the hub and goes back to "Looking for a hub"                                                                                                                     |

#### The hub's long-term key

- **A new X25519 key pair, the hub's link key,** created at the first start next to the hub id. The
  public key is in `hub.json` (`linkKey`). The private key is in `hub-link.key` (32 bytes,
  base64url, mode 0600, atomic write) in the config dir, never logged. When ADR 0008's secret store
  exists, it moves there (the OS keychain, or a key file kept apart on a home server).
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

#### Unpairing and pairing again, from both sides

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
- **A second device:** the same flow. Every device has its own key and its own entry, and the CLI
  proposes `shrimp-2`.

#### The simulator

The lab's simulator is a device like any other. It keeps an Ed25519 seed in the browser's
storage (per browser profile; the lab can show its fingerprint and draw a new one), runs
`shrimp-link` as WebAssembly, and pairs through the same NX flow and code comparison, with the
CLI confirming. On loopback the encryption adds nothing, but it costs little and keeps one code
path. An unsigned simulator gets in only with `serve --dev`, which `bun run demo` and the lab's
dev flow pass, and the start log says so (question 6). The storage of a browser page is readable by
any script on that origin, which is acceptable for a development tool.

### 3. Getting Wi-Fi and the hub's address onto a new device

**In scope now: setup over USB serial.** `openshrimp device setup`:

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

**Waits for the phone app over Bluetooth:** Wi-Fi setup without a computer, pairing by scanning
the QR code, pocket mode. **Not planned:** the device as a temporary access point with a captive
page. It would be a second setup UI on the device (HTTP server, DNS capture, a network list), a
password sent over a network the phone has just joined, and Wi-Fi in AP and station mode on the
C6's heap. All that for a path the Bluetooth app replaces. ESP-IDF's own provisioning component
(BLE or SoftAP, with SRP6a in "security 2") is worth a look for the app, but the app should
preferably speak our own protocol over GATT. That is decided with the app.

**The QR code (reserved, built with the app):** `openshrimp:pair?v=1&k=<device public key,
base64url>&s=<16-byte one-time secret, base64url>`. The key lets the app pick the right shrimp and
gives the hub a full-length check of the device's identity. The secret, new each time the screen
shows, can serve as a Noise PSK (`NXpsk2`): someone who scanned the screen is the person in front of
it, so the app path may not need the code comparison. That is for the app's design to decide.
About 90 bytes: QR version 6 at level M (41 modules, 49 with the quiet zone), about 4 units a
module in 240 units.

### 4. What changes

#### Protocol, version 3 (draft, not in `packages/protocol/README.md` yet)

> **Draft.** This section becomes the protocol README's "Link" and "Pairing" sections when task 1
> lands. Until then the README describes version 2.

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

| `t`           | Direction    | Says                                                                                                        |
| ------------- | ------------ | ----------------------------------------------------------------------------------------------------------- |
| `hub`         | hub → device | the payload of handshake message 2: `v`, `hubId`, `name`, `pairing` (pair mode: is a window open)           |
| `hello`       | device → hub | as in version 2, with `key` and `sig` required; `sig` over the v3 payload (below)                           |
| `pair`        | device → hub | pair mode: `v`, `device`, `profile`, `firmware`, `key`, `sig` (separator `openshrimp/device-pairing`)       |
| `pair-commit` | hub → device | `c`: SHA-256(`commit` · `h` · `Nh`), 32 bytes (below)                                                       |
| `pair-nonce`  | device → hub | `n`: `Nd`, 16 random bytes                                                                                  |
| `pair-reveal` | hub → device | `n`: `Nh`, 16 random bytes                                                                                  |
| `pair-answer` | both         | `yes`: true or false. Each side sends its own once                                                          |
| `paired`      | hub → device | `name`: the device is in `devices.json`; pin the hub and reconnect                                          |
| `unpair`      | device → hub | the user forgot this hub on the device                                                                      |
| `hub-key`     | hub → device | later: `key`, the hub's next link key (rotation)                                                            |
| `challenge`   | removed      | `h` replaces its nonce                                                                                      |
| `error`       | hub → device | new codes `pairing-busy`, `pairing-closed`, `pair-failed`; `not-paired` now makes the device forget the hub |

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

**The commitment and the code,** byte for byte as the spike built and checked them (the board,
Bun and Python agreed on every pairing):

- `c` = SHA-256(ASCII `commit` · `h` · `Nh`): 6 + 32 + 16 bytes in, 32 out.
- `code` = the first **8** bytes of SHA-256(ASCII `code` · `h` · `Nd` · `Nh`) (4 + 32 + 16 + 16
  bytes in) as an unsigned big-endian integer, modulo 1,000,000: six digits with leading zeros,
  shown `ddd ddd`. The bias of 2⁶⁴ modulo 10⁶ is below 10⁻¹³.
- The labels are short because `h` already binds everything to this protocol (the prologue); they
  only keep the two hashes apart.
- **Test vector** (also in the protocol README and the crate's tests with task 1):

  | Input                          | Bytes (hex)                                                        |
  | ------------------------------ | ------------------------------------------------------------------ |
  | `h`                            | `000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f` |
  | `Nd`                           | `a0a1a2a3a4a5a6a7a8a9aaabacadaeaf`                                 |
  | `Nh`                           | `b0b1b2b3b4b5b6b7b8b9babbbcbdbebf`                                 |
  | `c`                            | `b8865ca98b8e97fc66e7eda103d3fed4970dbf707658fa3f770b88314f474362` |
  | first 8 bytes of the code hash | `4514584a6a21c1d2`                                                 |
  | code                           | `662098`, shown `662 098`                                          |

**The hub's checks on `hello`** stay those of version 2 (signature, then paired, one attempt per
connection, a delay before a refusal). A `hello` that is not the first transport message, or a
`pair` in connect mode, is fatal.

**Test vectors:** fixed ephemeral and static keys for both patterns, with `h`, the frames, both
signatures, `c` and the code, in the README and in the crate's tests (Rust and, through the
WebAssembly build, TypeScript).

**Old peers.** Version 2 and 3 do not interoperate, and there is one board to reflash.

- A **version 3 hub** receiving a text frame (a version 2 `hello`), or nothing within 5 s,
  answers with a clear-text version 2 `error` `version` ("update the firmware") and closes. A
  version 2 board shows "refused: version".
- A **version 3 device** receiving a text frame (a version 2 hub's `challenge`) shows "Hub too
  old" · "update the hub".
- `PROTOCOL_VERSION` becomes 3. The hub's loopback listener keeps accepting the version 2
  simulator until the lab speaks version 3 (task 4), then stops.

#### Hub

- `hub.json`: `name`, `linkKey` (public). `hub-link.key` (private, 0600). `devices.json`: `pairedAt`
  and `via` (`pairing` or `hand`) per device.
- The LAN listener speaks version 3 through `shrimp-link` (WebAssembly). It can listen on all
  interfaces by a saved setting (the question in `device pair`). `--lan-allow-unsigned` goes away.
- mDNS advertisement while the LAN listener runs, `pair=1` during a window.
- The loopback pairing API with the owner credential. CLI: `device pair` (`--keep-open`,
  `--name`), `device setup`, `hub` (name, id, fingerprint), `hub name`. `device add` stays for
  experts, together with `hub key` for the other half.
- `serve --dev` for the unsigned simulator on loopback.

#### Firmware

- `shrimp-link` and the `mdns` component. NVS (namespace `shrimp`): `seed` (as is), one hub binding
  as `h0_id`, `h0_key`, `h0_name`, `h0_addr` (last address that worked), `h0_fixed` (a configured
  address), and `wifi_ssid`, `wifi_pass`. The `h0_` slot leaves room for a list (the reef, pocket
  mode). A board with step 1's `hub_id` but no key counts as unpaired.
- Screens (widgets of `screens.rs`, short enough for 240 units): "Not set up", "Looking for a hub",
  the hub picker, Pair 2 (code, No / Yes, the key's fingerprint small), Pair 3 (celebration and the
  hub's name), "Not paired", "Hub not pairing", "Hub busy", "Pairing failed", "Can't verify the
  hub", "Hub too old". "Other hub" goes away (a pinned key replaces it).
- The control centre's hub tile (#69): "This shrimp" with the device key's fingerprint, plus the
  hub's name, its key's fingerprint, "encrypted", and "Forget hub".
- Serial commands `wifi`, `hub`, `hub-key` (by hand), `setup-status`. Build-time Wi-Fi and hub URL
  removed.
- **Heap, flash and time, measured (#83):** 4 KB of peak heap in a handshake, 64 B per session,
  messages encrypted in their existing buffers (+16 bytes each). Flash +172 KB for `snow` and its
  crates (with the duplicates above), 4.83 MB of the 8 MB partition. About 100 ms of CPU per
  reconnect (the handshake 66 ms, the signature 28 ms); a 4 KB scene costs 1.6 ms to decrypt.
  The `mdns` component's heap and flash are not measured yet.
- **Which task runs the handshake:** not the main task, and not the WebSocket client's event
  task. The handshake and the signature over `h` need about **7 to 10 KB of stack** (7.3 KB
  measured on the network path, 10.5 KB with the benchmark). The main task has 16 KB and the
  drawing already uses part of it; the WebSocket client's event task has 4 KB by default. So a
  short-lived **link thread** with a 12 KB stack (taken from the heap only for the ~100 ms a
  handshake lasts, as the spike ran it) does the handshake and hands the transport state to the
  main loop over the existing event channel. Encrypting and decrypting then run on the main task
  at 1.6 ms per 4 KB, on small buffers. The main loop never stalls for a reconnect.

#### Lab

The simulator speaks version 3 through the WebAssembly build, keeps its key in browser storage,
shows the same pairing screens (the `pairing` scenario, updated to six digits and "Same on your
computer?"), and pairs with the CLI.

#### Docs

The protocol README (Link, Pairing, the vectors), `architecture.md` (device protocol, security
model, "Not decided yet" loses the link line), `agents/hub.md` (pairing, mDNS, the link key,
backup), `agents/firmware.md` (setup, screens, NVS, numbers), `agents/lab.md`, ADR 0009's
consequences pointing here, and this ADR accepted with the measured numbers.

#### Order: one PR each

0. **Spike: Noise on the C6:** done, [#83](https://github.com/FreshlyBrewedCode/openshrimp/issues/83)
   (code at `spike/83-noise-on-c6`). Verdict: Noise, with the numbers in section 1. Neither
   threshold (500 ms per handshake, 20 KB of heap) was near. Left for the tasks: the `mdns` browse
   and its cost, and a handshake while a move is drawing.
1. **`shrimp-link` and the version 3 spec:** the crate (framing, NK/NX, payloads, commit-reveal,
   code), host tests, test vectors, WebAssembly build, the protocol README's draft sections. No
   device.
2. **Hub, version 3 to connect:** the link key, `hub key`, version 3 on the LAN listener,
   version 2 refused there, loopback unchanged.
3. **Firmware, version 3 to connect,** with the hub's key set by hand (`flash.sh` sends
   `hub-key`). **The first change users feel: from here the LAN link is encrypted and the hub
   authenticated.** Pairing is still by hand.
4. **Lab simulator on version 3** with its own key; `serve --dev`; loopback version 2 removed.
5. **Hub pairing:** windows, NX, the loopback API, `device pair`, mDNS advertisement. Tested
   end to end with the simulator.
6. **Firmware pairing:** mDNS browse, the screens, NX, forgetting on `not-paired`, "Forget hub" in
   the hub tile (after #69, or the boot hold until then).
7. **Setup over USB:** `device setup`, the serial commands, NVS Wi-Fi, build-time values removed,
   `flash.sh` updated.
8. **Clean-up:** `--lan-allow-unsigned` and the early ping (if the board test allows) removed,
   docs, this ADR accepted. Rotation (`hub-key`) is a later task.

#### On the real board

- Handshake time and heap again in tasks 3 and 6 with the real firmware (#83 measured them with
  the screen off): minimum free heap with the link up while moves run, no drop in frame rate, and
  the link thread's stack high-water mark.
- An hour's soak as in the firmware guide, with `wifi-drop` and a hub restart: reconnects with NK
  within the backoff, no leak.
- mDNS on the real network: discovery, a hub that changes address (DHCP), two hubs advertising, a
  network where multicast is dropped (the configured address).
- The whole flow on a board erased with `espflash erase-region`: `device setup`, then pairing,
  the code on the panel readable at arm's length, No on either side, a 2-minute timeout, pulling
  power at each step.
- Unpairing from both sides; the hub's config dir replaced (the board shows "Can't verify the
  hub" and pairs again).
- The "stuck first frame" with the device speaking first.

#### Known limits afterwards

- No flash encryption: the device seed and the Wi-Fi password can be read with the board and a
  USB cable (A5). A Secure Boot and flash encryption release remains a separate decision.
- The hub's link key is a 0600 file until ADR 0008's secret store exists.
- Traffic analysis: sizes and timing show activity, not content.
- A user who says yes without comparing defeats the comparison. The design makes it two actions,
  on two screens, with the key fingerprint as a second check.
- `snow` has had no formal audit (its README says so). The Noise patterns are standard. A change
  of library stays inside `shrimp-link`.
- mDNS can be spoofed (availability only). Networks that drop multicast need a configured address.
- The simulator's key lives in browser storage.
- Denial of service on the LAN (floods of handshakes) is rate-limited, not prevented.

### 5. The reef and pocket mode: what this must not prevent

- **A friend's shrimp on your controller.** Pairing does not depend on the LAN, only discovery
  does: the NX flow and the code work over any byte pipe, including a relay that sees only
  ciphertext (Noise is end to end, where TLS behind a proxy would end at the proxy). The hub
  already knows each device by its key, so per-device views can follow. A shrimp can be bound to
  more than one controller later (the `h0_` slot becomes a list, one active).
- **The phone as controller over Bluetooth.** The same frames over GATT, the same handshake, the
  same sign-in, and the phone holds a controller key in the Keychain or Keystore (ADR 0008).
  `shrimp-link` needs a native build for the app (React Native's Hermes engine may not run
  WebAssembly; not verified), or a second Noise implementation checked against the test vectors.
  BLE's own link-layer pairing is not relied on. Scanning the QR code (with its one-time secret)
  is the phone's pairing path.
- **Nothing here assumes the controller is a Bun process,** only that it can keep a long-term
  X25519 key and run Noise.

## Consequences

- Protocol version 3 replaces the clear-text link. Every peer (the board, the hub, the simulator)
  is updated in the same stack, and version 2 is refused with a message that says so.
- The project takes on `snow` (pinned `=0.10.3`) as a security dependency and a WebAssembly
  build of a Rust crate in the hub (185 KB, 2 ms to instantiate). The hub's start-up loads it once.
- The firmware image grows by about 172 KB, where TLS would have cost about 3 KB: the price of one
  scheme for the board, the browser and Bluetooth.
- The hub holds its first secret of its own (the link key), and its config dir becomes worth
  backing up.
- Setting up a shrimp needs a computer with a USB port until the phone app exists.
- Design: Pair 2 changes to six digits and "Same on your computer?" (the board says "phone").
  The pairing scenario follows.

## What could not be verified here

Measured in #83: everything in section 1's table, the WebAssembly build in Bun and Chromium, and
interop with an independent implementation. Not measured:

- Noise inside WebSocket frames (the spike used raw TCP with length-prefixed frames), and the
  "stuck first frame" with the device speaking first.
- A handshake while a move is drawing (the spike ran with the screen off), and the `mdns`
  component's heap, flash and browse on the real network.
- The board ↔ browser over a network (the browser was measured in-process only), and Bluetooth.
- TLS 1.3 (not on in our sdkconfig), mbedTLS's dynamic buffers or a smaller
  `SSL_IN_CONTENT_LEN`, TLS on the hub side, and TLS's flash cost if the WebSocket client ever
  dropped esp-tls: they matter only for the fallback.
- In the spike the TCP direction was reversed (the peers connected to the board, since the
  hub's machine admits the board only on the hub's own port). The Noise roles were as designed.
- Whether mbedTLS accepts a pinned self-signed leaf certificate as its only trust anchor in the
  WebSocket client, and the exact semantics of its `cert_common_name` (fallback only; the spike
  pinned through esp-tls directly).
- Which mDNS responder works for the hub next to Avahi.
- Opening the board's USB serial port from Bun for `device setup` (the repo uses Python for that
  today).
- Whether React Native's engine runs WebAssembly (only matters for pocket mode).
