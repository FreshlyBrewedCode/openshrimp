# 0015: Firmware updates over the air

- Status: **accepted (2026-12-11), the user's decisions** in a decision session on spike
  [#155](https://github.com/FreshlyBrewedCode/openshrimp/issues/155)'s results. Where the
  decisions leave a point open, it is listed under "Open", each with a recommendation. **The
  user decided those points on 2026-12-12/13** (each is marked there: decided or deferred to the
  releases work), with design round 10's update moments, which add a rule (a tap never says Yes
  on the questions that hand over the firmware, section 6) and a new open point (13). The work
  is epic [#174](https://github.com/FreshlyBrewedCode/openshrimp/issues/174);
  the spike's code is on `spike/155-ota-b` and never merges as it is. Builds on
  [ADR 0005](0005-hardware-and-firmware-base.md) (the board, ESP-IDF under Rust, no eFuses),
  [ADR 0009](0009-device-identity-and-pairing.md) and
  [ADR 0010](0010-device-pairing-flow-and-link-encryption.md) (the device key, the pinned hub,
  the encrypted link, pairing), [ADR 0013](0013-the-secret-store.md) (where the hub keeps its
  keys), and on the desk build's safe mode (#169) and secret-free images (#168). **Amended
  2026-12-14** with the owner's decisions for the releases work (epic
  [#227](https://github.com/FreshlyBrewedCode/openshrimp/issues/227)):
  [the amendment](#amended-2026-12-14-releases-the-keys-and-the-hubs-own-update) replaces
  semantic-release with the project's own version script, decides open points 5, 7 and 13,
  defers 6 and 10, and adds stable releases to this iteration. The hub's release and its own
  update are [ADR 0016](0016-hub-releases-and-self-update.md).

## In short

The hub sends a new firmware image to a shrimp **inside the encrypted link it already has**,
with a **signed manifest** (256 bytes: which board and layout, the image's SHA-256, an order
number, a floor, an Ed25519 signature). The shrimp checks the manifest **before it writes a
byte**, writes the image into **the second of two 7 MB slots**, checks the bytes against the
manifest **before the slot can boot**, and restarts into it. The new firmware must **prove
itself** within two minutes (a frame drawn, safe mode's healthy 60 s, and `welcome` from its own
hub), or the shrimp **goes back** by itself.

**A shrimp trusts exactly two kinds of signer: the project's release keys, and its own hub's
firmware key.** Nothing else, and **nothing unsigned, ever**: there is no developer mode. Your own
builds are signed by your hub; firmware from anyone else goes through your hub, which checks it,
asks you, and signs it. The hub's key is trusted at pairing, with a Yes on the shrimp's screen.

Hub, firmware and phone app share **one version number**, and an update is **one system update**:
one Yes, the hub first, then the shrimps one by one. A small set of **lifeline messages** never
changes, so a shrimp that is refused for everything else can still be updated.

## What you will do, and what it protects you from

_For someone who has never heard of a partition table, OTA, rollback or code signing._

**Once, with the cable.** Your shrimp needs room for two firmwares (the one it runs and the one it
receives). That is a one-time flash over USB (a few minutes). It stays paired, on your Wi-Fi, with
your settings. Shrimps made after this start with the room.

**When you pair a shrimp,** it asks one more thing: "Trust firmware from Home hub?" You say Yes on
the shrimp. From then on your hub may install firmware on it.

**Updates.** Once a day your hub looks for a new OpenShrimp release and checks it really comes from
the project. When a shrimp is idle, it fills its screen: "Update to 0.3.0? · hub + 2 shrimps ·
Later / Update". One Yes (on any of your shrimps, or in the phone app) updates everything: the hub
first, then each shrimp, showing "Updating 42 %" and the versions. Later asks again tomorrow. A
shrimp that is off or low on battery updates when it is back and charged. "Check for updates now"
is in the phone app and on the shrimp.

**Your own builds.** `openshrimp device update desk shrimp.bin`: your hub signs the build with its
key and sends it. **Someone else's firmware** (a friend's fork, a community build): you add the
source to your hub once; the hub checks each image's signature, asks you, and signs it for your
shrimps.

**When something goes wrong.** If the new firmware does not start, crashes, or cannot reach your hub
within two minutes, the shrimp goes back to the firmware it had, and says so. A power cut or a Wi-Fi
drop in the middle changes nothing: the update starts again. If the hub's own update fails, it goes
back too, and the shrimps are not touched.

**What this protects you from:**

- **A broken update** never leaves you with a dead shrimp.
- **Firmware nobody you trust signed** (a tampered download, a wrong file, someone on your Wi-Fi, a
  friend's hub your shrimp visits): refused before anything is written.
- **Going back to an old firmware with a known hole:** a release can raise a floor your shrimp
  never goes below, not even when you ask.
- **Not covered:** someone holding your shrimp with a USB cable can flash anything (the board has
  no Secure Boot, on purpose: it would burn the chip's one-time fuses). Someone who controls your
  hub's computer can sign firmware for your shrimps (see "Honest limits").

## Context

The user asked for it on 2026-12-10 ("over the air updates for the shrimp device … even if it's
sitting on my desk, not connected via USB … in general this would be a feature we would need"),
and decided at once that signing is designed in from the first version ("once we have OTA
updates, auto updates from GitHub releases are not far off"). Spike #155 then proved the
mechanism on the C6 (below). On 2026-12-11 the user decided the open points: the trust model
around the hub, releases signed in CI, the update flow, and versioning across hub, firmware and
app.

What exists:

- **The board:** ESP32-C6, 16 MB flash, no Secure Boot, no flash encryption, eFuses never burnt
  (ADR 0005). The S3 (the main target) has the same flash.
- **The link** (protocol version 3, ADR 0010): Noise `NK` to the hub key pinned at pairing, a JSON
  kind and a binary kind inside. Today the hub refuses a `hello` with another protocol version
  (`error` `version`, fatal), so a mismatched shrimp could not even be updated.
- **Images are secret-free** (#168): Wi-Fi and the hub's address live in NVS, so one image can be
  published and installed on any board.
- **Safe mode** (#169): `shrimp_core::boot::healthy` (a frame drawn and 60 s up) and `proven`
  (healthy and `welcome` over `NK` within 2 minutes), written with this ADR in mind.

What ESP-IDF v5.5 offers (its C6 documentation, checked 2026-12-10):

- Two app slots (`ota_0`, `ota_1`) and `otadata`; the OTA functions write the slot not selected,
  and `otadata` switches only after the image is verified: a power cut mid-transfer leaves the
  running firmware as it was. `otadata` is two sectors with a counter: a torn write falls back.
- `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` (a bootloader option, so USB once): a new image boots
  once as pending; the app confirms it, or the next reset (a crash, the watchdog, a power cut)
  boots the slot before. The rule is ESP-IDF's; what counts as proof is ours.
- Anti-rollback keeps a security version in **eFuses**: ruled out. ESP-IDF's own signed apps
  (RSA-3072 or ECDSA, checked at install only, no board or floor) were considered and not taken.
- The bootloader and the table can be rewritten over the air only in an "unsafe" mode where a
  power cut can leave a board that boots only after USB. ESPHome, Tasmota and WLED all learned
  the same: **pick the table once, with room to grow, and keep NVS where it is.**
- espflash erases nothing it does not write: every USB flash of a two-slot build must erase
  `otadata`, or the bootloader keeps booting the slot an update chose.

## Decision

### 1. Two 7 MB slots, reached by one USB flash (also for the S3)

```
# Name,   Type, SubType,  Offset,   Size        (16 MB)
nvs,      data, nvs,      0x9000,   0x6000      unchanged
phy_init, data, phy,      0xf000,   0x1000      unchanged
ota_0,    app,  ota_0,    0x10000,  0x700000    7 MB, where factory started
ota_1,    app,  ota_1,    0x710000, 0x700000    7 MB
otadata,  data, ota,      0xe10000, 0x2000
coredump, data, coredump, 0xe20000, 0x10000     64 KB, for crash reports later
                                    (0xe30000 – 0x1000000: 1.8 MB free)
```

- `nvs` and `phy_init` keep offset, size and name, so the one-time flash (the bootloader with
  rollback, the table, the app at 0x10000, `otadata` erased) keeps the device key, the pinned hub,
  the settings and Wi-Fi. Proven on the desk board (below).
- No change of table over the air. The S3 starts with this table.

### 2. Trust: the release keys and your own hub, nothing else

- **The release keys** (Ed25519, a primary and a spare) sign published releases. Their public
  halves are compiled into the firmware, minus a compiled list of revoked ids. Signing runs **in
  CI** (section 6), the spare key is kept **offline**, for revocation.
- **The hub's firmware key** (Ed25519, in the hub's secret store, ADR 0013) signs everything that
  is not a release: the owner's own builds (development builds included) and third-party
  firmware the owner approved. It is **a separate key from the hub's link key**, and from the
  device's sign-in key.
- **It is trusted at pairing, after a Yes on the shrimp's panel**, with no USB step: the hub sends
  its firmware key inside the verified pairing channel, the shrimp asks "Trust firmware from
  _Home hub_?", and on Yes keeps it **with the hub binding** (next to `h0_*` in NVS).
- **Nothing unsigned is installed over the air, ever.** No developer mode, no unsigned row in the
  policy. A development build is signed by the hub (`openshrimp device update` signs it).
- **Third-party sources are managed in the hub:** the owner adds a source (its public key); the
  hub checks each image's signature against it, the owner approves, and the hub re-signs with its
  own key. The shrimp never learns third-party keys.

**The policy** (`shrimp_core::update::decide`, a pure function with its table as a test):

| Signed by         | own hub, the owner asked (a command, a Yes on any own shrimp or in the app) | own hub, not yet approved | a hub it is a guest of (the reef, later) |
| ----------------- | --------------------------------------------------------------------------- | ------------------------- | ---------------------------------------- |
| a release key     | install                                                                     | ask on the panel          | ask on the panel (its own, separate Yes) |
| its own hub's key | install                                                                     | ask on the panel          | refuse (that hub's key is not its hub's) |
| anyone else, none | refuse                                                                      | refuse                    | refuse                                   |

- "Install" waits until the shrimp is idle and the power rule holds (section 6).
- Before the policy, for every image: the signature, the board, the chip, the layout, the floor,
  the size, a running image that is proven. A shrimp believes its own hub's word about who asked
  (`origin`); a guest hub's offer always counts as not approved.
- **Downgrades** (a lower order number): only by the owner's command (the CLI, or the explicit Yes
  of "Your hub is older", section 5), never by itself, never from a guest hub, **never below the
  floor**. No eFuse anti-rollback: the floor lives in NVS.

**Honest limits** (without Secure Boot, a standing decision): the signature protects the
over-the-air path only. **Someone with the cable** can flash anything and read NVS. **Someone
with the hub's machine** holds its firmware key and can install firmware on that hub's shrimps by
"command", as they can do much else there; they cannot reach a shrimp paired elsewhere.
**Someone with a release key** can sign firmware every shrimp accepts, but must still get it
offered through a hub (and approved); the answer is the revoked list in the next release, signed
by the spare. Signing in CI widens who can reach a release key: the guardrails are in section 6.

### 3. The manifest and the transfer (from the spike)

- **The manifest** (`crates/shrimp-manifest`, Apache-2.0 so other firmware and hubs can make and
  check one; test vectors in Rust and TypeScript): 256 bytes, context `openshrimp/fw-v1`, the
  firmware's name, the release it first shipped in, an **order number** (u32, for newer, older and
  downgrades), the **lowest order it may replace**, the **floor** (an order number: once this
  image proved itself, the shrimp refuses anything below it; it replaces the spike's epoch), the
  **protocol version** it speaks, the board, the layout, the chip, the size, the image's SHA-256,
  the key id, and Ed25519 over everything before the signature (`verify_strict`). Nothing has
  shipped, so the format stays `fw-v1` with these fields; the byte layout lives in the crate's
  README.
- **Transfer:** new messages `update` (hub → device: `id`, the manifest, `origin`), `update-state`
  (device → hub: `pull` with offset and credit, `verifying`, `done`, `refused`/`failed` with a
  reason, after the restart `proven` or `rolled-back`), `update-cancel`; the chunk is a binary
  frame `0x02` · `id` · `offset` · up to 4096 bytes. **The device pulls** 8 chunks and asks again
  after every 4 written (at most 32 KB in memory). After a dropped link the hub offers again with
  the same `id` and the device continues; after a restart it starts at 0.
- **Memory (added after the board run of #191):** the device reserves the buffers for its frames
  in flight before it accepts an offer and reuses them for every chunk; short of that memory it
  refuses the offer `memory`, and a frame it still finds no memory for ends the transfer `failed`
  `memory` (the hub offers again from 0). Running short never aborts the firmware: the board run
  saw two aborts on a fragmented heap when each chunk took a fresh, doubling buffer.
- **Checks:** the manifest before the first byte; the SHA-256 of every byte, which must be the
  manifest's **before** ESP-IDF's own image check and before `otadata` points at the slot.
- **The device keeps the manifest of the image it runs** (in NVS): that is how it knows its
  order, floor and identity, since the image itself carries no version (section 5). An image
  flashed by cable has none: it counts as order 0 and shows its hash.

### 4. Proving itself, and rolling back

- **The rule:** a new image boots once as pending and is marked valid when, within 2 minutes, it
  has drawn a frame, is safe mode's **healthy** (60 s up) **and** got `welcome` from its own hub
  over `NK`. Only a full `welcome` counts: a hub that would serve the image only on the lifeline
  (section 5) does not prove it, so an image its own hub cannot use goes back by itself.
- **Otherwise** it marks itself invalid at 120 s and restarts into the slot before (`timeout`); a
  crash, the watchdog or a power cut before the proof does the same in the bootloader (`reset`).
  The image before reports `rolled-back` to the hub. Safe mode never marks an image valid, and in
  safe mode the link stays up, so a fixing update can arrive.
- **Not covered by rollback:** an image that proves itself and breaks later (the way back is a
  downgrade above the floor, or USB), and an image whose update code is broken (USB).

### 5. Versions: one number, the hub leads, a lifeline that never changes

1. **One version number for firmware, hub and phone app** (semantic versioning). **The hub leads,
   the firmware follows:** each hub release carries its matching firmware for each board, and the
   hub never offers firmware newer than it understands.
2. **The update messages are a lifeline,** stable across all versions: a shrimp the hub refuses
   for everything else can still be updated or downgraded through them. The hub speaks the
   current protocol version and the one before (**N and N-1**) fully.
3. **Firmware newer than its hub:** within N and N-1 it just works. Beyond, the hub refuses normal
   use and keeps the lifeline, and the shrimp shows a full screen, "Your hub is older (0.2.0) than
   this shrimp (0.3.0)", with two ways out: update the hub (the normal one), or put the shrimp
   back on the hub's firmware (an explicit Yes, never below the floor). **The pre-release channel
   is per hub**: shrimps follow their hub, nothing mixes. _As built (#237): a system update gives a
   shrimp only its hub's channel and never replaces firmware the owner put on a shrimp sideways
   or a newer one; see "Built: the system update"._
4. **Firmware that did not change is not installed again.** Compared by the **output**, never by
   build inputs: CI builds and hashes the firmware on every release; the same SHA-256 as the
   previous release reuses the previous signed manifest, and the hub skips a shrimp that already
   runs that image. So the image must not contain the version, the commit or a timestamp (the app
   description today holds `<version>+<commit>`: it goes); the version lives only in the manifest.
   A build that is not reproducible only causes an unneeded update, never a missed one.
5. **How it is shown:** "OpenShrimp 0.3.0 · firmware 5c25cc2" (a short image hash). The order
   number is internal, for downgrades and the floor, never shown.

### 6. One system update, releases and the hub's own update

- **One approval** on any own shrimp or in the phone app covers the hub and every own shrimp.
  **The hub goes first;** a failed hub update goes back, and nothing else happens. **Then the
  shrimps, one after another;** a rollback stops the rollout. A shrimp that is off or low on
  battery updates when it next connects and meets the power rule, and works meanwhile thanks to
  N-1.
- **A guest shrimp approves separately.** If it does not update and the versions are no longer
  compatible, it cannot use that hub (the lifeline stays).
- **Automatic:** the hub checks once a day and **verifies the manifest before it downloads** the
  image. The question is a **forced full-screen moment, not a widget**, shown when the shrimp is
  idle (not during a talk or an ask). "Later" asks again the next day. An update starts only on
  **USB power or above 50 % battery**. "Check for updates now" is in the phone app and on the
  shrimp. _Amended 2026-12-14 (open point 13):_ the time of the daily check is a setting, and
  automatic updates are an opt-in per hub, off by default
  ([the amendment](#amended-2026-12-14-releases-the-keys-and-the-hubs-own-update), "One system
  update").
- **What the shrimp shows** while updating: the percentage and, clearly, the version (from → to),
  then "Restarting". The question, the progress and "Your hub is older" need a design round.
  _Since: design round 10
  ([round-10-update-moments.md](../design/rounds/round-10-update-moments.md)), decided
  2026-12-12/13; built in the next iteration._
- **A tap never says Yes on the questions that hand over the firmware** (the user's decision,
  2026-12-12/13, on the driver's choice in #194 and #197): on "Trust firmware key …?" (and its
  "new key" form) and on `Downgrade to <version>?` a tap may say No, never Yes. Yes is the whole
  hold of the right button; nothing begun before the question is visible counts; after a No the
  shrimp does not ask again until it restarts. A single tap is the gesture of every agent
  approval, and these questions decide what firmware the shrimp will run. The ordinary "Update?"
  may take a tap (round 10). One constant: `shrimp_core::control::QUESTION_YES_BY_TAP`.
- **Who holds the screen** (written once, `shrimp_core::screen::Layer::ORDER`): safe mode >
  an update under way ("Updating", "Checking", "Restarting") > an overlay approval > the trust
  question > "Your hub is older" / "Downgrade?" > the rest of the overlay > "Update?" (and "Plug
  me in") > the widgets. The shelf (ADR 0017) is not a layer of its own: the open shelf
  (`os:shelf`) and the hint at the left edge are the hub's scene, so they sit under every card of
  the shrimp's own, "Update?" included (a card covers the hint too). "Update?" never opens over
  the open shelf: someone is choosing on it (see "When it asks" below). These questions
  never expire, so an approval that arrives while one is up takes the screen: the question
  closes unanswered (never a No) and
  shows again once the overlay has closed, its guard counting from when it is seen again; the
  approval's guard counts from when it is seen. The question opens only while the overlay is
  closed (it never cuts into a conversation), and once up the rest of the overlay waits under
  it. While "Updating", "Restarting" or safe mode shows, the shrimp overlay is
  covered: a listen ends, none starts, nothing streams, no press reaches it, and an approval
  that cannot show is answered `unshown` at once so the phone app or the CLI can answer it.
  An `owner` offer is still refused `busy` mid-listen or mid-talk; an `auto` offer is held for
  "Update?" (it never asks mid-talk), and an Update given starts only once the shrimp is idle.
- **Releases:** a **pre-release on every merge to main** that changes what ships, and an opt-in
  pre-release channel in the hub. **Release signing runs in CI.** _Amended 2026-12-14:_ the
  version comes from the project's own script, not semantic-release; pre-releases are signed by
  a separate pre-release key with no approval, in an environment only `main` reaches; stable
  releases by the release keys in a protected environment; the tag is made by the workflow when
  the release is published (not a release made from a tag). CODEOWNERS covers the release
  workflow; the spare key stays offline, for revocation. Details and why:
  [the amendment](#amended-2026-12-14-releases-the-keys-and-the-hubs-own-update).
- **The hub updates itself** from the same releases, and the phone app (bundled with the hub)
  follows it: how, in [ADR 0016](0016-hub-releases-and-self-update.md).

### 7. How big the image is, and what grows

Measured on the desk build with the spike (secret-free, release, 2026-12-10): **5,406,464 B,
73.7 % of a 7 MB slot, 1.93 MB of headroom.** From the ELF's sections and symbols:

| What                                                                                    | Bytes     | Share      |
| --------------------------------------------------------------------------------------- | --------- | ---------- |
| Baked glyphs: 20 font sizes 1.88 MB; 30 icons at about 15 sizes 0.69 MB; tables 60 KB   | 2,622,000 | 48.5 %     |
| Rust std, core, alloc (panic backtraces alone about 72 KB)                              | 388,900   | 7.2 %      |
| ESP-IDF Wi-Fi, PHY, WPA supplicant                                                      | 386,000   | 7.1 %      |
| Our firmware (main loop, drivers, link, audio, setup, safe mode, OTA)                   | 369,700   | 6.8 %      |
| Our core's code (layout, raster, morph, overlay, protocol, splash)                      | 339,200   | 6.3 %      |
| ESP-IDF system (FreeRTOS, drivers, NVS, WebSocket client)                               | 304,900   | 5.6 %      |
| Unnamed constants and padding                                                           | 303,800   | 5.6 %      |
| Rust crypto (`sha2` and `curve25519-dalek` twice each, `snow`, `ed25519-dalek`, SPAKE2) | 248,200   | 4.6 %      |
| ESP-IDF mbedTLS (the transport layer's; the link uses Noise)                            | 144,000   | 2.7 %      |
| ESP-IDF lwIP                                                                            | 121,400   | 2.2 %      |
| `serde`, `serde_json`                                                                   | 66,800    | 1.2 %      |
| Our link and manifest crates, esp-idf-svc/hal/sys, the QR encoder, the C runtime, other | 111,900   | 2.1 %      |
| Bluetooth                                                                               | 0         | not linked |

The headroom holds about 120 more icons, or 150 more characters in all 20 sizes, or about 25
more text sizes, or more than five times the core's code: **two 7 MB slots do not limit the
growth in sight.** Cheap wins if ever needed: the two largest sizes as digits only (about
500 KB), run-length coded glyphs (about 1.2 MB), no panic backtraces (72 KB), one copy of each
crypto crate (60–80 KB), mbedTLS out of the transport (up to 144 KB).

## Amended 2026-12-14: releases, the keys and the hub's own update

The owner's decisions of 2026-12-14 for the releases work (epic
[#227](https://github.com/FreshlyBrewedCode/openshrimp/issues/227)), and what tasks B to J built
(#229 to #236). Section 6 and the open points above point here. How to run each part:
[docs/agents/releases.md](../agents/releases.md). The hub's release, its install and its going
back are [ADR 0016](0016-hub-releases-and-self-update.md).

### Versions: the project's own script, not semantic-release

Section 6 named semantic-release. It is replaced by a small script of the project's own,
[`scripts/release/version.ts`](../../scripts/release/version.ts), pure at its core and
table-tested:

- **The base version** is a file in the repo, `scripts/release/base-version` (`0.4.0` to
  start): the version the next stable release will have. A PR raises it when the next release
  is a bigger step. It is never below the last stable tag, nor below the pre-releases made
  since.
- **Pre-releases are `X.Y.Z-pre.N`**, the first `0.4.0-pre.1`. N counts up from the last stable
  tag and never resets inside that window, not even when the base is raised (after
  `0.4.0-pre.3` comes `0.5.0-pre.4`), so every release sorts above the one before. A release
  version is at most 24 characters.
- **The order number** (section 3: newer, older, downgrades; never shown) is the previous
  release's plus one, across both channels, read from the previous release's signed index.
- **No release when nothing that ships changed:** a merge that touches only docs, the website,
  the design rounds, CI or tests makes no release. What ships is listed in one place (`ships` in
  `version.ts`) and compared with the newest release tag, so a change whose release failed is
  released by the next merge.
- **Nothing is committed back:** a release's version lives in its tag and its own files; the
  versions in `package.json` and `Cargo.toml` mean nothing.

**Why:** semantic-release cannot start below 1.0.0 and expects Conventional Commits, which this
repo does not use; the order number and the rule for what ships are the project's own anyway.
A script of about one screen, tested with the tags as a table, says exactly what it does.

### Pre-releases and their key (open point 5)

- **A separate pre-release key signs every pre-release in CI, with no approval per merge.** It
  lives in the GitHub environment `prerelease`, which only `main` reaches and which has no
  approver. The release workflow (`.github/workflows/release.yml`) publishes only on a push to
  `main` of this repository, and only once the owner switches publishing on; until then every
  run is a dry run, signed with a throwaway key.
- **The pre-release key signs pre-releases and nothing else.** Each key a hub trusts carries
  its channels (`ReleaseKey {public, channels}`); a stable index signed by a pre-release key is
  refused.
- **The hub's pre-release channel is an opt-in per hub** (`openshrimp update channel
prerelease`, or the phone app). Such a hub verifies a pre-release's index and firmware
  manifests against the pre-release public key, then **signs the firmware again with its own
  firmware key** (section 2) before it offers it to a shrimp, as it does for a third-party
  source.
- **A shrimp never trusts, and never contains, the pre-release key.** Only the stable release
  keys are compiled into the firmware. Whatever reaches `main` runs on a pre-release hub,
  checked only to come from this repository's CI: that is the owner's choice when they switch to
  the channel, and the hub says so in one sentence.

### The keys and who holds them (open point 6, deferred)

- **This iteration, the release keys are made on the owner's development machine, with the
  owner present** (`scripts/release/keygen.ts`: a seed file outside any git tree, mode 0600; it
  prints only the key id and the public half). The seeds go into GitHub as **environment
  secrets**: `prerelease` (deployment branches `main` only, no approver) holds the pre-release
  key as `PRERELEASE_SIGNING_KEY`; `release` (protected: `main` only and the owner's approval for
  each run) holds the stable primary key as `STABLE_SIGNING_KEY`. **The owner keeps offline backups** of the seeds; the stable spare key stays
  offline, for revocation (section 2). The public halves are committed by a PR into the hub
  (`packages/hub/src/update/release-keys.ts`) and, for stable, the firmware. Until then both
  lists are empty and a hub trusts no release.
- **Said plainly:** agents work with the owner's GitHub account, which administers the
  repository. So the protection of the `release` environment is **a guard against accidents,
  not against a compromised development machine**: whoever acts with that account can change
  the environment, the variable that switches publishing on, or the workflow, and can approve
  the `release` deployment (its required reviewer is that account). What they cannot take from
  GitHub is a seed: it is in no file, and GitHub never shows a secret again.
- **Required before any key exists** (releases.md, "Key setup with the owner", step 1):
  immutable releases, and rulesets on the release tags (`v*`: no update, no deletion) and on
  `main` (a pull request and the checks required, no force push, no deletion). Without them
  anyone with write access can swap a published release's assets or move its tag; the
  signatures protect each release, the rulesets the history the order is counted from.
- **What would close it later:** a GitHub identity (or a token) for agents without the rights to
  change environments, secrets, variables or workflows, so the owner's approval is a person's.

### The hub's own update (open point 7)

As built in #236, written down in [ADR 0016](0016-hub-releases-and-self-update.md):

- **A signed hub manifest:** the release index (`release.json`, signed under
  `openshrimp/hub-v1`) names the hub's tarball, the runtime per target and the firmware per
  board, each by size and SHA-256; the hub verifies it before it downloads anything.
- **Side by side:** each release in its own folder of the install root; `current` and
  `previous` are links switched by a rename.
- **A launcher that puts each new release on trial:** the release must prove itself healthy
  within 5 minutes; when it crashes twice, is not healthy in time or cannot run, the launcher
  goes back to the release before by itself, and that hub says why.
- **Data must stay readable by the release before:** a release that writes something new ships
  its reader first and its writer in the next release. **The known gap:** going back restores
  the code, not the data, so data a newer release wrote that the older one cannot read is caught
  only by that rule today. A snapshot of the config, data and state dirs at the switch,
  restored on a going back, is
  [#274](https://github.com/FreshlyBrewedCode/openshrimp/issues/274).

### One system update (open point 13)

- **One system update under one version:** the hub first, then every shrimp, one after another
  (section 6). A hub that goes back touches no shrimp; a shrimp that rolls back stops the rest.
- **The settings** (the phone app's Updates and `openshrimp update settings`; in
  `<config dir>/updates.json`):
  - **pre-releases**, opt in (the channel, `stable` by default);
  - **the time of the daily check** (by default 04:00 plus a few minutes from the hub's id, so
    hubs do not all call at once; the check itself can be switched off, open point 12);
  - **automatic updates**, opt in and **off by default**: at the check's time, a newer release
    on the hub's channel is installed without a question, the hub first, then the shrimps.
    **Never a development or a third-party build** (anything the hub signs that is not a
    release's firmware), and **the power rule still applies** (USB or above 50 %), so a shrimp
    on a low battery waits.
- **A manual check and install at any time:** "Check for updates now" (the phone app, the
  shrimp, `openshrimp update check`), and an install the owner starts (`openshrimp update
install`, Update in the phone app; `openshrimp hub install` installs the hub alone, by hand).
- **Built:** the settings are stored and shown, and the daily check finds and verifies
  releases (#235); the system update itself
  ([#237](https://github.com/FreshlyBrewedCode/openshrimp/issues/237): the hub's own update from
  the check, staging and re-signing the firmware, the shrimps one by one, "Later", automatic
  updates, `openshrimp update install`), with its decisions in
  [Built: the system update](#built-the-system-update-237).

### Stable releases in this iteration

- **Stable releases are built in the same iteration**
  ([#277](https://github.com/FreshlyBrewedCode/openshrimp/issues/277)), keys included, to prove
  the whole chain: a stable release is made from a chosen pre-release (the same files, signed
  again by the stable key for the stable channel) behind the protected `release` environment,
  with a primary and a spare stable key. The hub's stable channel already reads GitHub's latest
  release. **Built (#277), switched off until the keys are made with the owner:**
  - `stable.yml`, started by hand on `main`: `promote` (a reusable `promote.yml`, no secret)
    downloads the chosen pre-release (or the newest), checks it with the hub's pre-release keys
    and makes the stable folder; `sign`, in the environment `release` and behind its own
    variable, **trusts nothing `promote` handed on**: it downloads the pre-release again, makes
    the folder again with main's scripts and keys and refuses unless it is the reviewed artifact
    byte for byte, then signs it with the stable primary key and hands on only the signatures;
    `publish` (no key, the only job with `contents: write`) puts them on and publishes it as
    GitHub's latest release. The same split holds for pre-releases: the key and the write token
    are never in one job, and the approval is never waited for inside the group every publish
    shares (GitHub does not document whether a waiting job holds its group).
  - **The bytes that were tested ship:** the firmware images are the pre-release's; the hub's
    tarball holds the same files, only its stamp (`RELEASE.json`: version, order, channel)
    written again; the firmware manifests are made at promotion and **signed there by the stable
    key** (a shrimp trusts only the release keys, never the pre-release key, and a manifest
    carries one signature). Not a second, stable build signed at build time: what hubs on the
    pre-release channel ran is the pre-release's bytes, and the stable key stays out of every
    job that builds.
  - **Refused:** a pre-release that is not a published one of `main`, whose files are not its
    index's, or that is older than the newest (asked for on purpose, the one just before the
    newest and no older one); a stable version that exists (a run again after publishing) or is
    not above every release. The stable release's order is the newest release's plus one.
  - **The order cap:** the hub and the release tools refuse an index whose order is more than
    10 000 (`RELEASE_ORDER_STEP_MAX`) above the order they count from: the hub, **its own
    installed order only** (orders it has only seen would let releases step the cap up check by
    check; a hub that runs no release counts from 0); the tools, the release before. **Said plainly, what a
    leaked release key can still do** until the release that revokes it arrives: sign releases
    and firmware that hubs and shrimps take; on a hub push the order by at most 10 000 per
    release installed; **on a shrimp, which has no cap yet**
    ([#281](https://github.com/FreshlyBrewedCode/openshrimp/issues/281)), sign a manifest whose
    order and floor sit near the counter's end, after which that shrimp takes no update over the
    air until it is flashed by cable. The tools read history only with the keys a hub trusts;
    retired keys for reading it are [#282](https://github.com/FreshlyBrewedCode/openshrimp/issues/282).
  - **Keys tied to channels, in the tools too:** a key is never in both of the hub's lists, and
    `sign --for` refuses a key listed for the other channel, so the pre-release key, which every
    merge to `main` reaches, never signs a stable release. The hub trusts the stable primary and
    spare alike; rotating to the spare is a secret replaced and, once a release signed by it is
    out, one PR ([releases.md](../agents/releases.md#rotating-a-stable-key)).
  - **Proven without a key:** every pull request on the release workflows makes a pre-release
    with a throwaway key, makes it stable with a second one and checks it as a hub on the stable
    channel would; tests take the chain to the hub's own check and downloads. The steps left for
    the owner: [releases.md, "Key setup with the owner"](../agents/releases.md#key-setup-with-the-owner).
- **Going public:** once the workflow is reviewed, every merge to `main` that ships publishes a
  public pre-release, `0.4.0-pre.N`; the stable `0.4.0` comes later. Publishing, the key and the
  environment are [#238](https://github.com/FreshlyBrewedCode/openshrimp/issues/238).
- **Open point 10** (third-party approval: the source once, or each image) stays deferred.

## Measured on the board (spike #155, 2026-12-10)

The desk board (C6, 16 MB), the user's hub on the LAN, the desk build plus the spike, images
signed with a throwaway test key.

| What                                 | Measured                                                                                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The one-time USB flash               | 38 s; the MD5 of 0x9000–0xFFFF (NVS, `phy_init`) identical before and after; the board came up paired, encrypted, settings identical, Wi-Fi from NVS, healthy at 60.5 s     |
| A full image over the encrypted link | 5.4 MB in 92–120 s (45–59 KB/s); the link and the flash together set the pace                                                                                               |
| Heap while receiving                 | lowest free 43.8 KB (8 chunks in flight); 100.7 KB after a 10-minute soak, no restart, no link loss                                                                         |
| Self-update, twice in a row          | `ota_0` → `ota_1` → `ota_0`, `esp_ota_end` verified in 635 ms, `welcome` 6.3 s after boot, proven at 60.1–60.8 s, the `proven` report at the hub; no USB write of `otadata` |
| A key the board does not trust       | refused `signature` 6 ms after the offer, nothing written                                                                                                                   |
| A reset at 40 %                      | back on the image it ran; the hub offered again 11 ms after `welcome`; the transfer from 0                                                                                  |
| The bootloader's rollback            | an image reset 7.6 s into its first boot: the slot before booted                                                                                                            |
| The 2-minute rule                    | an image that never reaches its hub: healthy at 60.2 s, rolled back at 120.09 s, `rolled-back` (`timeout`) reported at the hub                                              |
| The floor                            | raised by the signed images that proved themselves                                                                                                                          |

**The blocker, root-caused:** ESP-IDF v5.5.2's `esp_image_verify` maps a segment in chunks of the
free MMU pages (47 of 128 next to the running 5.4 MB image) and checked the app description on
**every** chunk of segment 0, reading the second chunk's bytes as one ("Image requires efuse blk
rev >= v294.77": exactly those bytes). A probe showed the mapping itself correct. Fixed upstream in
commit `4412b59933` (esp-idf PR 18495, in v5.5.5); the spike backports it. The bootloader is not
affected (50 pages, segment 0 fits). **Also found:** safe mode named an image by an all-zero ELF
hash, so a new image did not restart its fault count (fixed in the spike: the image's appended
SHA-256); `espflash read-flash` of 16 MB fails over the VM's USB passthrough (1 MB pieces work).

## Checked on the board (2026-12-13)

The board run of epic #174's firmware receiver (#191, carried to main by #197) on the desk board
(C6, 16 MB), with hub-signed images over the encrypted link; the numbers are in #191's
description ("After the board run").

- **A rollback as the first update after a cable flash:** the image that did not prove itself
  went back at the two-minute deadline (120 s), which the review of #191 had found could fail
  after a cable flash; the cable image now adopts itself at its first boot.
- **Two updates in a row,** each proven about a minute after its boot (about 61 s).
- **A reset mid-transfer:** the board came back on the image it ran, and the hub's retry carried
  the update through.
- **An out-of-memory abort at the start of a transfer** (twice in about ten updates, on a
  fragmented heap): found and fixed by reserving the receive buffers at the offer, with the new
  refusal `memory` (section 3, "Memory").
- **After the fix, four updates in a row after listens,** with no abort and no retry: each
  proven at about 63 s, 114 to 123 s a transfer, about 45 KB/s for images of about 5.5 MB.
- Not seen on the board: a refusal `memory`; it is covered by host tests.

## Consequences

- The protocol gains the update messages and the binary frame `0x02`, as the lifeline; the hub's
  rule "refuse another protocol version" becomes "N and N-1 fully, the lifeline always" (amends
  the protocol README's compatibility rule and ADR 0010's handling of old peers, going forward).
- Pairing gains a step: the hub's firmware key and the shrimp's "Trust firmware from …?" (design
  round 7's pairing moment grows a screen).
- New: the `shrimp-manifest` crate (Apache-2.0); the hub's `device update`, firmware sources and
  the system update; the core's `update.rs`; the firmware's `ota.rs` and its own app description
  without a version. The hub holds a second key of its own, in its secret store.
- The firmware build must be reproducible enough for the output hash to mean "unchanged"; a miss
  costs an unneeded update.
- The project needs the release keys and a release workflow with guardrails before its first
  release; the daily check is the hub's first regular call to the internet (GitHub, no account).
- Firmware from before this feature cannot be updated over the air; each existing board needs one
  USB flash (the layout, and the first firmware with the lifeline). After that, every USB flash
  of a two-slot build erases `otadata` (`flash.sh` and the firmware guide say so).
- No eFuse is burnt: the board stays recoverable over USB from anything, and unprotected against
  anyone with a cable.

## Open points, each with a recommendation, and the decisions

The recommendations are kept as they were put; the decision follows each. Decided on
2026-12-12/13: 1 to 4 as built, 8, 9, 11 and 12 as recommended. Deferred to the releases work
(not asked): 5, 6, 7, 10, the release keys, and the new point 13. **Decided on 2026-12-14** (the
owner, for epic #227): 5, 7 and 13, and the release keys; 6 and 10 stay deferred
([the amendment](#amended-2026-12-14-releases-the-keys-and-the-hubs-own-update)).

1. **Shrimps paired before the hub's firmware key exists** (the desk board today) never saw the
   question at pairing. _Recommendation: the same message and Yes over the existing pinned link,
   once; the pinned link is as authenticated as pairing. The desk board first takes the first
   lifeline firmware by cable (it already needs it), which then asks._
   **Decided (2026-12-12/13): as built in #194** (below): the owner starts the question with
   `openshrimp device trust-firmware <name>`, and the shrimp asks.
2. **A hub that loses or replaces its firmware key** (moved to another machine: a host-bound
   secret store does not travel, ADR 0013; a rotation; a suspected compromise). _Recommendation:
   the same Yes over the pinned link, worded so a surprise is visible ("Your hub has a new
   firmware key"); a suspected compromise means pairing again. Release updates keep working
   meanwhile._
   **Decided (2026-12-12/13): as built in #194**: a changed key asks again, worded "new key" and
   with its fingerprint, never silently; a No keeps the old key.
3. **The hub's firmware key when a shrimp moves to another hub.** _Recommendation: it belongs to
   the hub binding and goes with it: "Forget hub" or `not-paired` drops it, pairing with the new
   hub asks again. A build the old hub signed keeps running until the new hub replaces it._
   **Decided (2026-12-12/13): as built in #194**: "Forget hub" and `not-paired` drop the key;
   pairing with a hub asks again.
4. **How the lifeline stays authenticated across versions:** it rides inside `NK` and the
   sign-in, which a future protocol might change. _Recommendation: freeze the lifeline core (the
   `NK` handshake to the pinned key, the sign-in, `hello`'s version fields, the update messages,
   `fw-v1`); a new handshake is added beside it, and the hub keeps the old one for the lifeline
   indefinitely. The image's authenticity never depends on the link: the manifest's signature
   carries it; the link only says which hub offers._
   **Decided (2026-12-12/13): as built in #197**: the frozen set below (the link's and Noise's
   names, the sign-in, `hello`'s version fields, the update messages, `fw-v1`, `error` with codes
   that may grow, and `firmware-key` and `firmware-trust`), and the order of the full screens
   (section 6).
5. **Pre-releases on every merge vs an approval per signing.** A required approval for every
   merge's pre-release is a click per merge. _Recommendation: pre-releases signed in CI by a
   separate pre-release key without the approval; the hub's pre-release channel is a source like
   any third-party one (the hub checks, re-signs with its key); shrimps never trust the
   pre-release key. Stable releases keep the approval._
   **Deferred (2026-12-12/13)** to the releases work; not decided.
   **Decided (2026-12-14): as recommended.** A separate pre-release key in CI, no approval per
   merge; the hub's opt-in pre-release channel verifies against the pre-release public key and
   signs the firmware again with its own key; a shrimp never trusts or contains the pre-release
   key. Stable releases are signed in a protected environment. Built in #237 (`stage.ts`; "Built: the system update").
6. **Guardrails while agents act with the owner's GitHub account:** CODEOWNERS cannot require a
   review the author gives, and a token that can merge can often approve a deployment.
   _Recommendation: agents get their own GitHub identity (or a token without deployment rights)
   before the first release key exists; until then the environment's approval, given by hand, is
   the real gate._
   **Deferred (2026-12-12/13)** to the releases work, with the release keys; not decided.
   **Deferred again (2026-12-14), said plainly:** the keys are made this iteration all the same,
   and agents keep working with the owner's GitHub account. So the protection of the `release`
   environment guards against accidents, not against a compromised development machine. What
   would close it: a GitHub identity for agents without the rights to change environments,
   secrets, variables or workflows, and rulesets on `main` and on the release tags.
7. **How the hub checks its own update, and how it goes back** (not designed; "test later").
   _Recommendation: hub releases carry a manifest signed by the release keys under their own
   context (`openshrimp/hub-v1`); the hub installs side by side and a small launcher switches
   back when the new hub is not healthy within a few minutes; data migrations stay readable by
   the version before._
   **Deferred (2026-12-12/13)** to the releases work (the hub's own update); not decided.
   **Decided (2026-12-14): as built in #236**
   ([ADR 0016](0016-hub-releases-and-self-update.md)): the hub updates itself from a signed
   release index (`openshrimp/hub-v1`: one index for the whole release, not a manifest for the
   hub alone), installs side by side, and a launcher puts each new release on trial (5 minutes
   to prove itself) and goes back when it is not healthy; data stays readable by the release
   before. The known gap: data a newer release wrote that the release before cannot read
   ([#274](https://github.com/FreshlyBrewedCode/openshrimp/issues/274)).
8. **A hub run from a checkout or under Nix** cannot replace itself. _Recommendation: such a hub
   says "update available: 0.3.0, update it your way", and its shrimps follow once it runs the
   new version; self-update only for an install the hub owns._
   **Decided (2026-12-12/13): as recommended.**
9. **Order numbers for builds that are not releases** (a hub-signed development build).
   _Recommendation: the order of the release it is based on; a different image at the same order
   is a sideways install, by the owner's command only._
   **Decided (2026-12-12/13): as recommended.**
10. **Third-party approval:** the source once, or each image. _Recommendation: adding the source
    is one approval; each image still needs the system update's Yes._
    **Deferred (2026-12-12/13)** to the releases work; not decided. **Still deferred
    (2026-12-14).**
11. **The power rule for a direct command** (the spike allowed 30 % battery). _Recommendation: one
    rule for all (USB or above 50 %), with a CLI override for the owner at the desk._
    **Decided (2026-12-12/13): as recommended.**
12. **The daily check by default** (an outbound call). _Recommendation: on, said at setup, with one
    switch to turn it off (principle 5)._
    **Decided (2026-12-12/13): as recommended.** The time of the check becomes a setting in the
    phone app (round 10; open point 13).
13. **Automatic updates, and when the daily check runs** (new, the user's wish in round 10,
    2026-12-12/13): the phone app's Updates settings gain an option for automatic updates and a
    setting for the time of the daily check, so the two combine (the check at an hour the owner
    knows the shrimps are not in use, then the update without a question). It changes "one Yes
    per system update" (section 6) for whoever turns it on. _Proposal, not a decision: an opt-in
    per hub, off by default; release-signed images only; the power rule still applies; a
    hub-signed or third-party image is never installed automatically._ For the releases work.
    **Decided (2026-12-14):** one system update under one version, the hub first, then every
    shrimp. The settings: pre-releases (opt in), the time of the daily check, and automatic
    updates (opt in, off by default; never a development or third-party build; the power rule
    still applies). A manual check, and an install, stay possible at any time. Details in
    [the amendment](#amended-2026-12-14-releases-the-keys-and-the-hubs-own-update). Built in #237 ("Built: the system update").

### Built on the recommendations of 1 to 3 (confirmed 2026-12-12/13)

Epic #174's task 4 (trusting the hub's firmware key) builds open points 1 to 3 as recommended,
read the conservative way where they leave room (ask more, trust less), so a decision changes
one place (`shrimp_core::update::trust` on the device, `packages/hub/src/update/trust.ts` on the
hub):

- **1:** the same question and Yes over the pinned `NK` link (`firmware-key`), started by the
  owner only (`openshrimp device trust-firmware <name>`): the hub never asks by itself, not on
  connect and not when an update is refused.
- **2:** a key that differs from the one kept asks again, worded "Trust the new firmware key
  <fingerprint> from <hub>?"; the old key stays until that Yes, and a No keeps it. The question
  shows the key's short fingerprint, which the CLI prints too: the question rests on that, not
  on the name. A hub name with a character outside plain ASCII letters, digits, space and dash,
  or one that reads like the project's releases ("OpenShrimp", "release", …, also in look-alike
  digits such as "0penShrimp"), shows as "your hub". A suspected compromise still means pairing
  again. After a No to a new key the shrimp still trusts the earlier key, and the hub says so.
- **3:** "Forget hub" and `not-paired` drop the key and close an open question (the key goes
  first, and writing a pin drops any key left, so a power cut cannot keep it for the next
  pairing); pairing with a hub asks again.
- Everywhere: only the person on the device answers (no hub message says Yes), and only with a
  press or a touch that began on the question: it opens while no button is down and no finger
  is on the glass, and takes nothing that began before its frame was on a lit screen (after the
  fade up of a dark one) plus 500 ms; a second button during a hold ends that hold with no
  answer. Yes is the right button's whole hold; No is the left hold, a tap on No, or leaving on
  purpose (the middle hold, a flick up). Closed any other way (the screen going off, "Forget
  hub", an overlay approval taking the screen) it is not answered: it shows again on the next lit screen (the screen keeps its normal
  timers; the question's first showing wakes it like any ask). It does not time out on the
  device; one question is open at a time (another key is answered `busy`). The hub counts a late
  answer about the key it last offered that shrimp (after its 15 s or 10 minutes), once.
- **A tap never says Yes** (the driver's decision on #194, put to the user with design round 10
  and confirmed 2026-12-12/13, section 6; one constant, `shrimp_core::control::QUESTION_YES_BY_TAP`): a single tap is the gesture of
  every agent approval, and this is the one question that hands over the firmware.
- **A No holds for the boot** (after the review of #194): the device does not ask that hub again,
  whatever key it offers, until it restarts or pairs again (`declined-earlier`, nothing shown),
  so a hub cannot keep the shrimp on the question until it gets a Yes. Someone who said No by
  mistake restarts the shrimp and the owner asks again. A restart resets the No, and a hub can
  cause one: each install of release firmware it offers ends in a restart (once per install),
  after which it may ask again. That is one more question per install, not a loop.

### Built on the recommendation of 4 (confirmed 2026-12-12/13)

Epic #174's task 5 (versions and the lifeline) builds open point 4 as recommended. The frozen
set lives in one place, `LIFELINE_MESSAGES` in `packages/protocol/src/lifeline.ts`, and is
pinned in `packages/protocol/lifeline.frozen.json`. A test on each side fails when a frozen
field, a requirement or a constant changes. A decision changes that one place. Details:
[the protocol README, "Versions and the lifeline"](../../packages/protocol/README.md#versions-and-the-lifeline).

- **Frozen:**
  - the link's version (3), the sign-in payload and context, the chunk frame (`0x02`), and
    manifest `fw-v1`;
  - the `hub` message;
  - `hello`'s head (`t`, `v`, `device`, `firmware`, `key`, `sig`, and the new `image` and `order`);
  - `error`, `lifeline`, `update`, `update-state`, `update-cancel`, `update-request`.
- **`firmware-key` and `firmware-trust` are in the set.** A hub that moved, or made a new key,
  must still be able to ask a shrimp on the lifeline to trust its key. Without that, going back
  to the hub's own (hub-signed) firmware would need a release.
- **Frozen means additive only:** a reader ignores what it does not know (the readers are
  `looseObject`s), a writer never removes, renames or changes the meaning of a field. A frozen
  list of values may grow: `error`'s codes (pinned through the hub's own `ErrorMessage`) gained
  `update`, the hub's refusal of `update-request` in words; a reader shows a code it does not
  know as words.
- **Pinned byte for byte too** (after #197's review): the Noise protocol names and the prologue,
  one sign-in payload, the manifest's context and signed length. A message that disappears from
  the file fails the test, it is never skipped.
- **What going back gives away** (after #197's re-check): "newer than the hub" is the shrimp's
  own claim. Anyone holding a paired device's key, a paired simulator included, can make it and
  receive the whole image in `<data dir>/firmware/`. So that folder holds secret-free builds
  only, never an image built with `with-env.sh`. A simulator (`firmware` starting with `lab`)
  gets no image unless the hub runs with `--dev`.
- **One rule for what may go out** (after #197's re-check): whether a trust answer,
  `update-request`, `update-state` or `update-report` may go out in a link state is one pure
  function, `shrimp_core::update::outgoing::gate` (send, hold or drop). The firmware calls it.
  The lab mirrors it and checks every case against the core's shared vectors, so a gap like the
  trust answer the board kept back on the lifeline fails the gate.
- **Who may say Yes to going back** (after #197's review): "Downgrade to <version>?" is a
  question that matters, guarded like the trust question (`Page::matters`). A tap may say No but
  never Yes (`QUESTION_YES_BY_TAP`: the driver's choice, **confirmed by the user 2026-12-12/13**). The hub takes
  `update-request` only on the lifeline of a shrimp newer than it. It lists only images that
  shrimp will take, and turns any other request down in words that the shrimp shows.
- **The message version** (`PROTOCOL_VERSION`, in `hello.v`) moves on while the link's stays 3:
  the sign-in on the encrypted link signs version 3 whatever `hello.v` says.

### Built: "Update?" and the progress (#265, design round 10's moments 1 and 2)

- **No new message.** "Update?" is the shrimp's answer to an `update` whose `origin` is `auto`:
  the policy's "ask on the panel" (section 2), from its own hub only (the policy also asks about
  a guest hub's offers, but the firmware takes offers from its pinned hub only). Nothing goes to
  the hub while it asks. **Update** is the transfer's first `pull` (the shrimp starts it as the
  owner's Yes, `origin` `approved`, with every check again); **Later** is `refused` `approval`,
  at once. **Update below the power rule** is a `pull` of no chunks (`credit` 0, offset 0): the
  hub sends nothing, notes that the person said Update (`approved` in the CLI) and keeps waiting.
  The frozen set is unchanged, messages and fields (`shrimp_core::update::ask`).
- **Nothing is left waiting on either side.** When the hub gives an asked update up (no answer
  within the day, `no-answer`; away 10 minutes mid-transfer, `gone`; stalled; restarted too
  often) it sends `update-cancel`, or keeps it for the shrimp's return, and the question or the
  receiver goes. The day counts from the first offer, not from each reconnect, and an ask not
  answered yet is not `gone` while the shrimp is away (the question waits there, hidden). A `pull`
  for an update the hub does not run (it ended, or the hub restarted since it offered) is
  answered `update-cancel`. A question its hub does not offer again within 30 s of the link
  being back (`ask::AGAIN_MS`; a restarted hub never does) goes on the shrimp by itself, so a hub
  restart leaves no question behind, whether it waits, shows or waits for the cable.
- **A retry keeps the Yes.** The person's Update is kept with its offer's id and image for this
  boot: the hub's retry of the same offer (after `memory` or `gap`) is held approved, never asks
  again, and starts as an Update given does (below the power rule "Plug me in", never mid-listen
  or under an open screen); the same id with another image asks. While a transfer waits after a
  dropped link, another `auto` offer from the hub (which then gave the first up) asks "Update?"
  in its place rather than being refused. Only a `welcome` over `NK` from the pinned hub starts
  the 30 s wait for a hidden question's offer (`Question::welcomed`), and the `pull` of no chunks
  is said again at the next chance until it went out once (`Question::power_told`).
- **Who offers `auto`:** `openshrimp device update --ask`. The system update (#237) offers
  `owner`: its Yes was given before any shrimp is touched (see "Built: the system update").
  The hub waits up to a day for the answer (`ASK_MS`), but only for a shrimp whose `hello` says
  its image (firmware that knows updates: any of it answers an `auto` offer at least with
  `refused` `approval`) or the lab's simulator; older firmware keeps the 20 s of `ANSWER_MS`
  and ends `no-answer`, as before. Without `--ask` the command still offers `owner` and starts at
  once.
- **Compatibility:** firmware from before this answers `auto` with `refused` `approval` at once
  (its policy asked and could not), so the hub ends the update `refused` in words; this firmware
  with an older hub never sees `auto` (that hub offers `owner` only) and updates as before.
- **When it asks** (one rule, `ask::Around`; the lab's simulator uses the same function shape
  with what it has: no preview, hand-over, power-off or dark panel there): the link to its hub
  up, the hub's scene on screen, nothing of the device's own over it (the tiles, the overlay, a
  listen, a preview, the hand-over, the power-off), no ask in the hub's scene and the shelf
  closed (calm); then no button down (a hold of left towards the shelf), no finger on the glass
  (the edge swipe) and nothing pressed, touched or let go of for a minute, nor did it step back
  for as long (quiet). Its first showing wakes a dark screen; later showings wait for a lit one.
  Anything that takes the screen closes it unanswered (never a No), the shelf too when another
  device opens the shared shelf. On "Update?" a hold of left is Later, never the shelf's ladder,
  and the edge swipe does nothing.
- **Answering:** a hold of left (Later) or right (Update), the pill filling from the hold's mark
  (0.3 s) to its answer (0.8 s), or a tap on a pill (each from its half of the top band, Update
  by tap too: `ask::YES_BY_TAP`). Only a press or a touch begun 0.5 s after the card was seen on
  a lit panel counts (the trust question's guard); a press that wakes a dark panel never does.
  The chosen pill wears its check for 1 s.
- **Later** holds for that image until the next local day when the shrimp knows its clock and
  zone, else for 24 h; an offer of it meanwhile is answered `approval` at once. A restart forgets
  it: the hub's rhythm decides when it offers again.
- **Update below the power rule:** "Plug me in" (the level, "it starts above 50 %") for 5 s after
  the Yes and at every wake; any press or tap dismisses it (the Yes stays given). On the cable
  it starts by itself (`ask::Moment`): never mid-listen or mid-talk, and never under a screen
  the person has open (the tiles, a preview, the power-off): it waits until that closes. The
  transfer's memory is reserved only then, never for an offer the question only holds.
- **The CLI:** `--ask` says what the shrimp does ("asks once it is calm", "the person said Update;
  it starts once plugged in") and how it ended in words of its own ("nobody answered "Update?"
  within a day", "the person said Update, but it was not plugged in within a day"), never the
  "older firmware" words of a shrimp that did not answer at all. `openshrimp device update
--cancel <name>` withdraws an update under way (the 409 of a second update names it).
- **The lab's simulator** keeps the core's question case for case: the core exports its cases
  (`update/ask-vectors.json`) and the lab replays them. It has no power rule, no dark panel and
  no local day; once Update is due it answers `refused` `slot` (no firmware there).
- **While it runs:** the shrimp fills in eight parts (one per 12.5 %), "from → to" under the
  percentage, "Keep me plugged in" / "Leave me on", "Waiting for <hub>" while the link is down;
  a press or a tap says "Buttons pause for now" for 2 s and does nothing else (not even the
  tiles; nor a hold of left, which has no mark, no put-away and no shelf, `ask::left_hold`, nor
  the edge swipe; a hold begun on the scene just before the update started only says the same);
  the screen dims but never goes off. When every byte is in, "Checking" is drawn first, then the
  check runs (a second or two of flash reads), then "Restarting". (Drawn first means a main-loop
  round first: while the progress card still fades into "Checking", the check may come before
  the card is on the glass, and it shows a moment late.)
- **Not here yet:** the version page and Check (#268), the system update's scope and "Hub first" (#269:
  they need a message outside the frozen set, for the system update), the phone app's Updates
  (#270).

### Built: after the restart, "Updated", "Went back" and "Stopped" (#266, round 10's moments 3 and 4)

- **No new message.** Everything the shrimp says after an update it knows itself: the `Report`
  it keeps in NVS until its next `hello` (`Proven`, `RolledBack` with the reason) and the `Out`
  of a transfer that ended (`refused`, `failed`). The hub hears what it heard before, in the
  same words; the frozen set and the lifeline are unchanged (`shrimp_core::update::after`).
- **The splash** says "Connected · 0.3.0" on every boot that follows an update: the proven one
  and the one that went back (then it names the firmware it is still on), never a cable flash.
  Where the line would not fit (a long pre-release) it says "Connected" alone.
- **"Updated to 0.3.0"** (U1, the strip) once the image proved itself: at the bottom edge, where
  "Reconnecting" stands, over the hub's scene (the shelf included), for 6 s from when it is first
  seen on a lit panel, then never again. It waits for the tiles, a preview, a listen, the
  overlay, a dark panel, "Reconnecting" and a peek of the hub's own, and does not count while it
  waits; once seen, its 6 s run whatever covers it. "Back on 0.2.0" when the image that proved
  itself is older than the one it replaced (the way back from "Your hub is older"). When the way
  is not known (no kept manifest of the image it replaced, such as a cable image before the
  update, or the same order) it says "Now on 0.3.0": neither "Updated" nor "Back" would be
  honest (`after::way`). A version too long for the strip says "Now on <version>", then the
  version alone.
- **What the strip costs:** its frame is made again each round of the main loop while it shows
  (the hub's scene cloned with the strip as its peek and laid out, `splash::with_strip`, as
  "Reconnecting" already is): short-lived allocations for those 6 s, not a cached frame. The
  strip's widget itself is made once (`Locals::updated`) and the cards only when their key
  changes.
- **"Went back"** after a rollback, **"Stopped"** for an update the person saw that ended before
  the restart (its progress showed, or they said Update): the title card with the warning badge
  (round 10's table). `rolled-back` for any reason but `timeout` reads "<v> did not start" (the
  image never proved it reached the hub). `memory` is hidden too: the hub retries it. A line too
  long for the card (a long version) says "It lost the hub" / "It did not start".
- **Its place:** a layer of its own, `after`, between `talk` and `question` (`Layer::ORDER`):
  the tiles, the overlay and a listen, trust, "Older hub" and safe mode cover it; it comes before
  "Update?" and the hub's scene. It opens only on a lit panel (it never wakes a dark screen: the
  news is old by then), over the hub's scene or "Reconnecting" (the hub may be what went away),
  with nothing of the device's own over it, the shelf closed, no button down and no finger on
  the glass. An ask in the hub's scene does not hold it back: it is said once and goes with a
  press. Something higher up hides it unanswered; it shows again after, and its guard starts
  again.
- **Dismissing it:** any press or tap begun 0.5 s after it was seen on a lit panel (the trust
  question's guard; a waking press never counts) dismisses it and does nothing else; it is never
  shown again. A middle hold still opens the tiles (the card steps back and returns). No hold
  answers anything on it: it asks nothing.
- **What it remembers:** the `hello` that reports the rollback clears the report in NVS, so the
  "Went back" card is kept on its own until the press: the key `ota_unsaid` (`after::NVS_UNSAID`,
  under 160 B: the card's word and its three lines) in the namespace of the other update keys
  (`ota_try`, `ota_why`, `fw_floor`), written by the boot that found the rollback and removed by
  the press that dismisses it. A restart before the press shows it again; after the press no
  restart repeats it (the phone app and the CLI keep what happened). Nothing else in NVS is
  touched, the pairing keys included, and NVS is never erased for it; a blob that does not read
  back counts as none. "Stopped" is not kept: the hub knows of the transfer that stopped.
- **One card at a time:** a "Went back" not yet dismissed is never replaced by a later "Stopped"
  (the rollback is the bigger news, and the hub knows of the transfer); a "Stopped" is replaced by
  a newer one. "Stopped" after `gap` waits 5 s (`after::RETRY_MS`): the hub's retry of the same
  offer, or any transfer that starts, drops it unsaid.
- **The lab** keeps the core's rules case for case: the core exports them
  (`update/after-vectors.json`: the table and the moments' cases) and `packages/lab/src/device/after.ts`
  replays them; the splash page draws every card and the strip from the same words. The lab's
  simulator never restarts into an update (it has no firmware), so it shows these moments only
  on the splash page.
- **What only the board shows:** the real proof's 60 s before the strip, a real rollback's card at
  the next boot, and how the card and the strip meet a dark panel and the overlay on the glass.

### Built: "Older hub" and "Downgrade to <version>?" (#267, round 10's moment 5, H1)

- **No new message.** Drawing and input only: `update-request` and the hub's turn-down in words
  (`error` `update`) are exactly as before. `lifeline::Older` gains what the card says (`word`,
  `versions`, and `below`, the version the floor forbids), all from the `lifeline` message.
- **The card stands.** Black, the orange shrimp with the warning badge, "Older hub · Update your
  hub · hub 0.2.0 · shrimp 0.3.0" (`splash::Card::Older`, drawn in place of the control
  centre's `Page::Older`). No press dismisses it, so a press can no longer make it go
  unread. A middle hold opens the tiles over it, and it shows again once they close; it never
  opens over them. When the hub is updated the next link is welcomed and the card goes without
  a word.
- **Its pill.** "Go back", outlined, under the right button, only when there is a way back. A
  short right press or a tap on it (the right half of the top band, as on "Update?") opens the
  question in place; a hold of right on the card is a press on its release. Nothing else on the
  card does anything.
- **The question** keeps its ask form (orange, "ShrimpOS", the headline), now with Cancel and
  Go back (`control::go_back_widget`). Only the whole hold of right says Go back
  (`QUESTION_YES_BY_TAP`), begun 0.5 s after it was seen. Cancel is the left hold, a tap on
  Cancel, a short middle or leaving it (a middle hold, a flick up). Cancel and 20 s without a
  press (`control::GO_BACK_MS`, `Control::lapse`; counted from the last press, also one that
  does nothing, as the lab and the hub's test double do from `goBackMs` in
  `lifeline-exchange.json`) bring the card back, never an answer.
- **"After a No the shrimp does not ask again until it restarts"** holds by construction: the
  shrimp never opens the question by itself any more; only the person's own press on the pill
  does. Closed unanswered (the screen went off, something higher up took it), the screen comes
  back on the card, never on the question (`OlderState` keeps no step reached).
- **Holds on the card:** none answers. The firmware's hold set-up gives `Page::Older` no hold
  side of its own (a hold of right is a press on its release), so it never looks for a button in
  another page's widget.
- **Below the floor** no pill, and the dim line says "no way back to <version>": the hub's
  image for this board that the floor forbids. A shrimp older than its hub says "Older shrimp ·
  Your hub updates it", with no pill. An image flashed by cable has no release: "hub 0.2.0"
  alone. After the hub turned a Yes down, its words take the line ("Hub's key not trusted"),
  with no pill.
- **After the Yes** the shrimp asks for the image (`update-request`), the hub offers it as the
  owner's command, and the progress card runs from this firmware to the hub's ("0.3.0 → 0.2.0").
  Then "Restarting", and once the older image proved itself the strip says "Back on 0.2.0"
  (#266, by the orders of the two kept manifests).
- **Nothing `auto` may downgrade** (section 2): an `auto` offer of an older image, and the Yes on
  "Update?" (`approved`) for one, are refused `downgrade` before anything asks. Only the owner's
  command goes back, and the panel gives it only by the whole hold on the question
  (`update::tests::nothing_auto_may_downgrade_only_the_owners_whole_hold_goes_back`).
- **Not built:** the board's "got it" for a second after Go back. The question closes at once,
  and the progress card follows when the hub offers.
- **The lab** draws the card (`UpdateCardView` `older`) and the question in its lifeline flow,
  with the core's rules (`device/lifeline.ts`, the recorded `lifeline-exchange.json`, which the
  hub's test double plays too); `#/splash` has every case side by side with `shrimp-render`.

### Built: the system update (#237)

One version, one Yes: the hub first, then every shrimp, one after another
(`packages/hub/src/update/system.ts`, `stage.ts`, `channel.ts`). How to use it:
[hub.md](../agents/hub.md#updates-openshrimp-update); how it runs:
[releases.md](../agents/releases.md#the-system-update). The decisions the issue left open, and
those a review added (each with a test):

- **No new device message.** The hub offers each shrimp the image with the update messages
  that exist; the owner role gains `updates-start {version}`, `updates-later {version}`,
  `updates-cancel {}`, the `system` part of the `updates` topic (with `held` and `rest`, below)
  and an `update` event for each moment of #269 and #270 (`question`, `later`, `started`, `hub`,
  `hub-restarting`, `hub-updated`, `hub-went-back`, `shrimp`, `shrimp-waiting`, `shrimp-done`,
  `ended`). The moments themselves are #269 and #270.
- **The origin is `owner`, for an automatic run too.** The Yes was given before any shrimp is
  touched: the owner's (`openshrimp update install`, the phone's Update), or the owner's standing
  Yes (automatic updates, turned on by the owner or a trusted phone; open point 13: "without a
  question"). Section 2's policy installs an `owner` offer without asking, and the shrimp still
  waits until it is idle and within its power rule. No system run offers `auto`: an `auto` offer
  would ask "Update?" on every shrimp, a second Yes per shrimp, which the decision rules out.
- **Only up, never sideways.** A system update offers a shrimp the release's image only when the
  shrimp says (in its `hello`) that it runs firmware of a **lower order**. A shrimp on another
  image of the same order (a build the owner installed by hand: open point 9's sideways install)
  or on newer firmware is left as it is, in words, and the run goes on; that stays
  `openshrimp device update`, by hand. A shrimp whose firmware does not say its order is updated
  by the owner's Yes (the shrimp itself still refuses anything older than it runs), never by
  automatic updates. So a shrimp follows its hub's release unless it runs something the owner
  chose for it, and section 5's "nothing mixes" means: no hub gives a shrimp firmware of another
  channel than its own (below).
- **The channel rule** (`channel.ts`, one function, used at each use): a pre-release (its index
  and its firmware) only while the hub follows the pre-release channel **at that moment**. It is
  checked when the index is taken (from memory or a check), before the firmware is fetched, by
  the staging itself, and again before the install or the shrimps; switching the channel
  forgets what was found and a Later, and a check that finds nothing newer forgets the last
  find. **After the install too:** a run on a pre-release ends once the hub follows stable,
  checked before the restart, before its firmware is put in place, and before every offer to a
  shrimp (and at once when the channel is switched in the app or the CLI): its staged firmware
  is dropped, the shrimps not yet updated are marked "not started: the hub follows the stable
  channel now", and no Yes is shown for them (`rest`). Switched during the install itself, the
  release is already `current`: the hub restarts into it all the same (it is said), and only its
  firmware goes to no shrimp; the next stable release replaces it. **A pre-release's firmware
  already in place** in `<data dir>/firmware/` (the hub runs that pre-release) stays there: the
  hub that runs it keeps the firmware that goes with it, for a shrimp's own request from the
  lifeline (the owner's Yes on the shrimp) and for `openshrimp device update` by hand; no system
  run and no automatic update offers it to a further shrimp. A shrimp updated to a pre-release
  before a switch to stable keeps it until a newer stable release.
- **Who may say Yes:** the owner on the CLI (loopback with the local key) and a trusted phone.
  A phone set to not trusted cannot start an update (installing loosens, ADR 0014), nor turn
  automatic updates on; it may say Later and Cancel. A phone's Yes names the version it was
  shown: the question, the one Later holds, or exactly the hub's own version when the last run
  left shrimps behind on it (`rest`, below); another is a conflict.
- **Only a release install updates itself** (open point 8). A hub from a checkout, a Nix build or
  an install it cannot place (`unknown`), and a release not under its launcher, refuse the Yes
  in words ("update it your way"; then `openshrimp device update` updates a shrimp) and ask no
  question; **nothing runs for the shrimps either**, not even the firmware alone: such a hub has
  no release's firmware it could vouch for, and the owner who updates the hub their own way
  updates the shrimps the same way. Automatic updates there run nothing, said once in the log.
- **One run at a time.** A second Yes while the hub's step runs, the hub restarts or a shrimp is
  being updated is refused in words. A run in which only waiting shrimps are left (below) does
  not hold the hub: the same version's Yes is refused ("it waits for …"); a newer release's Yes
  is checked first (its index, the channel rule, never older) and only then ends the waiting
  run as `replaced`; a Yes that cannot run leaves it waiting.
- **The firmware is staged before the switch**, under `<data dir>/firmware/staged/<version>/`,
  from the verified index only, each manifest checked with the channel's keys (a stable index's
  firmware by a stable key, a pre-release's by a pre-release key, never a TEST key) and for
  exactly that image; a pre-release's is signed again with the hub's key, a stable one's is kept
  as it is. **It becomes the hub's own firmware only once the new hub proved itself** (its
  health mark), so a hub that goes back keeps the firmware that goes with it, and the staged
  folder is dropped. Putting it in place moves each board's image, then its manifest (the
  commit point: until then the old manifest matches no image, so nothing is offered for that
  board); a hub that starts finishes a move a crash cut short if it is for the release it runs,
  and undoes it for any other (the moved image and the board's old manifest, which no longer
  names it, are removed: nothing is offered for that board until its next update).
- **The hub first.** Staged, then installed beside the running release (the install of #236),
  `current` switched, exit 75; the new hub, on trial, finds the run and waits for its own health
  mark before it touches any shrimp, for 7 minutes at most (the launcher's trial is 5): a hub
  still running without its mark after that ends the run in words, no shrimp touched. A new
  release that is not under its launcher ends it at once. **A hub that goes back touches no
  shrimp**: the release before finds the run, says why (from the launcher's `launch.json`) and
  ends it `went-back`. A release whose folder is already in the install root (it went back
  here, or an install was cut short) is not fetched again: the installer never installs over it.
- **The shrimps, one after another**, in pairing order; simulators (firmware `lab…`) are skipped.
  No shrimp is offered firmware before the hub's firmware key was read at start (a hub-signed
  image cannot be checked without it). **A shrimp that rolls back stops the rest** (`stopped`;
  the hub keeps the new release). The "Stopped" sentence says the way on: `openshrimp update
install <the hub's version>` (or the phone's Update for it, `rest`) updates the shrimps left
  behind, firmware only; the shrimp that went back is not offered that release's firmware again
  by a system update (by hand, `openshrimp device update`). A shrimp that fails otherwise (it
  does not trust the hub's key, its image is refused) is said and the rest go on.
- **Waiting, without blocking the others for ever.** A shrimp that is away, below its power rule
  (USB power or above 50 %), or busy (mid-talk, another update, short of memory) goes to the back
  of the line and the others go on. It is offered again when it signs in, and while it is
  connected after 15 minutes, then 30, then 60, then hourly (`RETRY_STEPS_MS`); its wait is said
  (log, event) once, when it begins or its reason changes. When only such shrimps are left the
  run is `waiting`: it holds nothing, has no time limit (an away shrimp may be away for a week,
  and N-1 keeps it working), and ends when the last one updated, by Cancel, or when a newer
  release's Yes replaces it.
- **A release that went back or failed here is remembered** (in the stored part, the last 8):
  one the launcher went back from, one that did not prove itself in time, one whose files were
  refused or whose install failed (not a download that did not come: that is tried again), and
  one a shrimp went back from (its words say that `openshrimp update install <version>` tries
  again). A release cancelled while on trial and then gone back from by the launcher is
  remembered as gone back all the same. **A fault of this machine is not the release's:** a full
  disk, a read-only file system, an I/O error or a refused access (`ENOSPC`, `EDQUOT`, `EIO`,
  `EROFS`, `EACCES`, `EPERM`) in the install or the staging ends the run "a problem of this
  machine", and the release is asked about again. A remembered release is **not asked about
  again, and never installed by automatic updates, until a newer release appears** (the state's
  `held`: "`<version>` did not work here on `<date>`: why"); `openshrimp update install
<version>` may still try it once more, by the owner's hand, and the installer's own refusal of
  a folder that is there still holds. **A health mark that comes after the 7 minutes** (a slow
  machine) is not held against it: a hub that runs that release, proven, drops it from the
  memory (at start and whenever the state is read), and `rest` offers its firmware for the
  shrimps the run did not start.
- **Restarts.** The run is kept in `updates/state.json` (a `system` field with its own `v: 1`)
  before each step that can end the process, and a hub that starts resumes it or ends it in
  words: before the switch (the old release runs, phase `hub`) it ends `failed`, "nothing
  changed", and that run is not started again by itself (a later Yes, or the next daily check
  with automatic updates on, starts a new one); after the switch (the new release runs) it waits
  for the proof, as above; after the restart the old release again means the launcher went back;
  the shrimps' turn resumes, a shrimp whose update the restart cut off is offered again; another
  release altogether ends the run. What does not read there, or a format other than 1 (a newer
  release wrote it and the launcher went back), is no run, said once, and **left as it is**
  until an update is started or held, so the newer release still reads it after a later update.
  Started means by the owner or by automatic updates after the daily check: an automatic run
  writes over that file too (with its own format; the newer release then reads no run there,
  said once).
- **Later** holds the question until the next local midnight; automatic updates wait too. An
  install by hand stays possible meanwhile.
- **Cancel** stops the shrimps' turn (the shrimps not started stay as they are, the update under
  way is withdrawn), and once the new release runs on trial it ends the run before any shrimp;
  it is refused during the hub's own step before the restart, which is never stopped half-way.
- **Automatic updates** run after the daily check, at its time, when it found a newer release
  that is neither held by Later nor remembered as failed here. With the daily check off nothing
  runs by itself, and turning automatic updates on then says so.
- **Not built here:** the moments on the shrimp and in the phone app (#269, #270).
- **Superseded by the 2026-12-16 amendment below.** The original single-board implementation
  tried the next staged image on a `board` refusal.

## Amendment 2026-12-16: releases for the C6 and S3

The signed index already maps boards to images. Keep that format so a hub on the first
C6-only pre-release can verify and stage both. New releases require both boards. Compare
each image only to its own predecessor on the same channel, so adding a board does not
change the other board's order or force an update.

The hub now selects by the model in the authenticated hello before comparing orders.
Trying images in sequence could skip an upgrade when the first image belonged to a different
board with an older order. The model routes the offer. The receiver still verifies the
signature, board and chip. A refusal ends that device's turn. A rollback still stops the run.

## Verified, and to test later

- **Verified:** ESP-IDF v5.5.2's OTA, rollback and partition documentation for the C6; the source
  of `esp-idf-svc` 0.54.2's `ota` module and espflash 4.2.0; the manifest's vectors in Rust and
  TypeScript; the core's checks on the host (signature, revoked key, changed manifest, hash,
  truncated image, board, chip, layout, downgrade, floor, the policy table, the proof); on the
  board, everything in "Measured on the board". A hub going back from its own failed update
  (2026-12-14, on the development machine under a systemd user unit, with releases signed by a
  throwaway key: [releases.md](../agents/releases.md#on-nixos-the-trial-2026-12-14)). Reproducible firmware (#231): builds of the same
  commit from two checkout paths, cold and warm, and of a hub-only change give byte-identical
  images on a dev machine; CI's `repro` job checks the same on GitHub's runners weekly
  (docs/agents/firmware.md, "Reproducible images").
- **To test later:** ESP-IDF v5.5.5 instead of the patch, on the C6 and the S3; the panel questions, "Update?" and the filling shrimp on the board (the
  real transfer, its pace with the moments drawn, the restart); the S3.
- **Later:** completely wireless onboarding (Wi-Fi, pairing and the firmware key without USB). It
  moves "the cable is the proof of ownership" to the panel or a code on the screen.
