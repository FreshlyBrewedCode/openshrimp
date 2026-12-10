# 0015: Firmware updates over the air

- Status: **proposed (2026-12-10).** Nothing here is decided by the user yet. Each part ends in a
  recommendation; the questions that are the user's call are listed at the end, each with one.
  From spike [#155](https://github.com/FreshlyBrewedCode/openshrimp/issues/155), whose prototype
  is on the branch `spike/155-ota` (never merged). Builds on
  [ADR 0005](0005-hardware-and-firmware-base.md) (the board, ESP-IDF under Rust),
  [ADR 0009](0009-device-identity-and-pairing.md) and
  [ADR 0010](0010-device-pairing-flow-and-link-encryption.md) (the device key, the pinned hub,
  the encrypted link). The numbers from the board are still to come (the spike's night run);
  where this ADR says "estimated", it means so.

## In short

The hub sends a new firmware image to a shrimp **inside the encrypted link it already has**, in
4 KB pieces the shrimp asks for. The shrimp writes them into **the second of two app slots**,
checks the whole image, and restarts into it. The new firmware must **prove itself** (draw on the
screen and reach its own hub over the encrypted link) within two minutes, or the shrimp **goes
back to the firmware before** by itself. Getting the second slot needs **one flash over USB** with
a new partition table; the shrimp keeps its key, its hub, Wi-Fi and settings through it.

## What you will do, and what it protects you from

_For someone who has never heard of a partition table, OTA or rollback._

**Once, with the cable.** Your shrimp has room for one firmware today. To update without a cable
it needs room for two: the one it runs and the one it receives. That change is a one-time flash
over USB (a few minutes, done by whoever set the shrimp up). The shrimp stays paired, on your
Wi-Fi, with your settings.

**Every update after that.** On the computer that runs your hub you type
`openshrimp device update desk shrimp-0.2.0.bin`. The shrimp's screen shows the title card with
"Updating 42 %" and a small bar, then "Restarting". About a minute or two later it is back, and the
command says "Done: desk runs 0.2.0". You keep using your shrimp meanwhile from the phone or the
computer; the shrimp itself shows the update until it restarts.

**When something goes wrong.** If the new firmware does not start, crashes, or cannot reach your
hub within two minutes, the shrimp restarts into the firmware it had before, and the command says
"desk rolled back". If the power goes or the Wi-Fi drops in the middle of the transfer, nothing
changes: the shrimp keeps running its firmware, and the update picks up where it stopped (or
starts again, after a restart). An older firmware than the one it runs needs
`--allow-downgrade`.

**What this protects you from:**

- **A broken update** never leaves you with a dead shrimp: it runs the new firmware only after
  the new firmware showed that it draws and reaches your hub.
- **Someone on your Wi-Fi** cannot send your shrimp firmware, or read the image: it travels inside
  the same encrypted link as everything else, from the one hub your shrimp paired with.
- **A wrong file** (the build's ELF, firmware for another chip, a damaged download, something
  that is not ShrimpOS) is refused by the hub before it is sent, and again by the shrimp.
- **Not covered (yet):** someone who controls your hub's computer can install any firmware on
  your shrimp, as they can do anything else there (see 3: signed images close this before
  anyone else's hub or a downloaded release is involved). Someone holding your shrimp with a USB
  cable can always flash it: the board has no Secure Boot, on purpose.

## Context

The user asked for it on 2026-12-10: "over the air updates for the shrimp device so that we could
… get another firmware update on there, even if it's sitting on my desk, not connected via USB …
in general this would be a feature we would need."

What exists:

- **The board:** ESP32-C6, 16 MB flash, no Secure Boot, no flash encryption, and eFuses are never
  burnt (ADR 0005, the firmware guide's rules). The app image is about 5.2 MB, most of it the
  core's baked glyph bitmaps.
- **The partition table** has one factory app of 8 MB at 0x10000, NVS (24 KB at 0x9000) and
  `phy_init` (4 KB at 0xF000). NVS holds the device key, the pinned hub (`h0_id`, `h0_key`,
  `h0_name`), the settings and the Wi-Fi driver's own copy of the network.
- **The link** (protocol version 3, ADR 0010): Noise `NK` to the hub key pinned at pairing, with
  two kinds inside, JSON and binary bytes. The binary kind carries audio (device → hub) today;
  the hub sends no binary frames yet.
- **Images contain secrets:** the Wi-Fi name and password and the hub's LAN address are baked in
  at build time (ADR 0009, "Consequences"; `device setup` over USB, ADR 0010 section 4, is
  designed and not built).
- **The image's own description was wrong:** ESP-IDF's app description (`esp_app_desc_t`) in
  today's images names the build's CMake project (`libespidf`) and a version that was stale by
  one commit. Nothing read it until now. The spike's firmware defines its own: `shrimp-firmware`,
  `<version>+<commit>`, the string `hello` already sends.

### What ESP-IDF v5.5 offers (its documentation for the ESP32-C6, checked 2026-12-10)

| Fact                                                                                                                                                                                                                                                                                                                           | What it decides                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| An app update needs two OTA slots (`ota_0`, `ota_1`) and an `otadata` partition (two sectors, 0x2000). The OTA functions write the slot that is not selected; `otadata` is switched only after the image is verified ([OTA](https://docs.espressif.com/projects/esp-idf/en/v5.5.2/esp32c6/api-reference/system/ota.html)).     | The "safe update mode": a power cut during the transfer leaves the running firmware as it was.                                     |
| `otadata` keeps two sectors written in turn with a counter; if they disagree, the newer valid one wins. Erased (all 0xFF), the bootloader boots `factory`, or `ota_0` when there is none.                                                                                                                                      | A torn write of `otadata` falls back to the slot before. A blank `otadata` boots `ota_0`.                                          |
| `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`: a new image boots once as `PENDING_VERIFY`; the app confirms it (`esp_ota_mark_app_valid_cancel_rollback`) or the next reset marks it `ABORTED` and boots the slot before. A crash, the watchdog or a power cut before the confirmation all roll back. It is a **bootloader** option. | The "prove itself" rule is ESP-IDF's, the rule of what counts as proof is ours. The bootloader must be flashed with it: USB, once. |
| `esp_ota_begin` with `OTA_WITH_SEQUENTIAL_WRITES` erases each sector as the write reaches it; with the image size it erases that much at once (long, the watchdog). It refuses while the running image is still `PENDING_VERIFY`.                                                                                              | Sequential erase, no long pause at the start. No update on top of an unproven one.                                                 |
| `esp_ota_resume` (new in 5.x) continues an interrupted write at an offset; `esp_https_ota` uses it with HTTP range requests and keeps the progress in NVS.                                                                                                                                                                     | Resuming after a restart is possible; the prototype resumes only within a boot (see 2).                                            |
| Anti-rollback (`CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK`) keeps a security version in **eFuses** (16 steps at most).                                                                                                                                                                                                               | Ruled out: eFuses are never burnt. Version rules live in the firmware.                                                             |
| The bootloader and the partition table can be updated too, but only in the "unsafe update mode": a power cut while the new one is copied in place can leave a board that does not boot. The recovery bootloader that guards against this needs an eFuse setting and newer chips.                                               | Changing the table over the air is possible and dangerous; see 1.                                                                  |
| Signed apps without Secure Boot (`CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT`, `…_ON_UPDATE_NO_SECURE_BOOT`) check an RSA-3072 or ECDSA signature block made by `espsecure` when an update is installed.                                                                                                                         | An option for 3; our own Ed25519 check is simpler and the same on the S3 (and `flash.sh` refuses the flag today).                  |
| `esp-idf-svc` 0.54's `ota` module wraps `esp_ota_begin` (size unknown or known), `write`, `complete`, `mark_running_slot_valid` and the slot states; not sequential writes or resume.                                                                                                                                          | The firmware calls `esp_ota_*` through `esp-idf-sys` directly (a few lines; `ota.rs`).                                             |
| espflash 4.2 (the dev shell's) writes the app into `factory`, else the first app partition, and **erases nothing it does not write**, unless `--erase-parts`.                                                                                                                                                                  | Every USB flash after this must erase `otadata`, or the bootloader keeps booting the slot an update chose.                         |

### How others do it

- **ESPHome:** native OTA over its API with a password, two slots, rollback through ESP-IDF's.
  Changing the partition table over the air exists (`allow_partition_access: true`, then
  `esphome upload --partition-table`), with a warning that a power cut or reset during it bricks
  the device until it is flashed over serial; migrations from Tasmota's newer layout went wrong
  for people and needed serial ([ESPHome OTA](https://esphome.io/components/ota/esphome/),
  [migrating from Tasmota](https://esphome.io/guides/migrate_sonoff_tasmota/)).
- **Tasmota:** moved ESP32 boards from two equal slots to a small "safeboot" recovery slot and one
  big app (v12), with a "Partition Wizard" that rewrites the table on a running device. Boards
  whose flash was too small for the new layout could not take the next version over the air
  ([Safeboot](https://tasmota.github.io/docs/Safeboot/),
  [discussion #18983](https://github.com/arendst/Tasmota/discussions/18983)).
- **WLED:** boards with an old table and grown images needed a community "repartition" firmware
  (resize the slots over the air, "can brick your device and require a USB reinstall")
  ([esp32repartition](https://github.com/softplus/esp32repartition)).

What they learned: **pick the table once, with room to grow**, because every later change is
either a cable or the dangerous window. And keep NVS where it is.

## Options

**Partitions.** (a) Two app slots of 7 MB, the rest small; (b) two slots of about 7.9 MB, nothing
left; (c) a small recovery app plus one big app (Tasmota's safeboot); (d) the glyphs out of the
app into an assets partition, small slots. (c) needs a second firmware to maintain and an update
that is not atomic. (d) would make an image about a quarter of today's size, but the assets then
need their own update and version, kept in step with the app; and assets of 4 MB do not fit next
to two slots unless the slots shrink below today's image. **(a)**: today's image fills 71 % of a
7 MB slot, and 1.8 MB stay free for later.

**Migration.** (a) USB once; (b) over the air, rewriting the bootloader and the table from the
running firmware. (b) has a window where a power cut leaves a board only USB can bring back (not
bricked for good: the ROM's download mode always works, as no eFuse is burnt). With one board on
a desk next to its cable, (b) buys nothing and risks the night. **(a).**

**Transport.** (a) Inside the encrypted link, as the link's binary kind; (b) HTTPS from the hub;
(c) plain HTTP from the hub with a hash in the offer. (b) needs a certificate the device trusts
(another pin, a CA, or a self-signed key per hub), mbedTLS's heap on a board with 128 KB free,
and a second port; (c) needs the hash to come over the link anyway and opens a port. (a) has
nothing new to trust and works over Bluetooth later. **(a).**

**Trust.** (a) The pinned hub is enough; (b) images signed by a release key the firmware pins;
(c) both: the pinned hub now, signatures required before images come from anyone but the owner.
**(c).**

## Decision (proposed)

### 1. The partition table, and getting there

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

- **`nvs` and `phy_init` keep their offset, size, type, subtype and name.** The one-time USB
  flash writes the bootloader (0x0 to about 0x5900, below the table at 0x8000), the table (the
  sector at 0x8000), the app (from 0x10000) and erases `otadata`; nothing touches 0x9000 to
  0xFFFF. So the device key, the pinned hub, the settings and Wi-Fi stay, and the board comes back
  paired and encrypted.
- **`ota_0` starts where `factory` did,** so the first flash is an ordinary app flash at 0x10000.
- **`otadata` must be erased in that flash** (`--erase-parts otadata`): on the desk board the
  flash at 0xE10000 still holds the stock firmware's old data (checked against the stock backup),
  and espflash erases nothing it does not write. Every later USB flash needs the same flag.
- **The bootloader is rebuilt with rollback** (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`;
  anti-rollback stays off: eFuses). 22,736 bytes, 144 more than today's.
- **The S3 board** (the main target, also 16 MB) starts with this table, unless its port shows
  the image grows past about 6 MB.
- **No migration over the air.** Revisit only when boards are with people who have no cable, and
  then as its own tested release.

### 2. The transfer

- **Inside the encrypted link,** version 3 only. New messages, additive (a hub or device that
  does not know them is unaffected):
  - `update` (hub → device): `id`, `firmware` (the image's version), `size`, `sha256`, `chunk`
    (4096), `downgrade?`.
  - `update-state` (device → hub): `pull` (`offset`: the first byte it does not have; `credit`:
    how many chunks may come), `verifying`, `done`, `refused` or `failed` (`reason`), and after
    the restart `proven` or `rolled-back` (`firmware`, `reason`).
  - `update-cancel` (hub → device).
  - The chunk is a binary frame inside the link's binary kind: `0x02` · `id` (u32 LE) · `offset`
    (u32 LE) · up to 4096 bytes (`0x01` stays audio, device → hub).
- **The device pulls.** It asks for 8 chunks and asks again after every 4 it has written, so at
  most 32 KB wait in its memory, and the hub never floods a device that writes flash slowly. The
  hub sends each chunk once per connection.
- **Resume:** after a dropped link (the same boot) the hub offers again with the same `id` and the
  device pulls from what it has. After a restart the device has nothing and starts at 0; the hub
  allows three starts. Resuming across a restart (`esp_ota_resume`, the progress in NVS) is not
  built: a whole image is estimated at one to two minutes.
- **Checks on the device:** before the first byte is written, the offer (the version rule below,
  the size against the slot, a running image that is proven, the battery) and the image's header
  (the magic, this chip, the app description's magic, `shrimp-firmware`, the offer's version).
  While writing, the SHA-256 of every byte; at the end it must be the offer's, then ESP-IDF's own
  check of the image (`esp_ota_end`), then the slot for the next boot. A failed check aborts:
  `otadata` never points at a slot that did not pass.
- **What the screen shows:** design round 7's title card (the shrimp, "ShrimpOS") with
  "Updating 42 %" and a bar of the dots' width in their place, then "Restarting". The next boot
  is the ordinary splash.
- **Estimated, to be measured:** the flash, not the link, sets the pace (erase and write about
  50 ms per 4 KB sector: about 80 KB/s, 5.2 MB in about 65 s); the link carried 130 KB/s for the
  panel preview with a smaller window. Heap: about 33 KB at most in flight, from 128 KB free at
  rest.

### 3. Who may offer an image (trust)

- **Now: the pinned hub, and the image's own checks.** Only the hub the device paired with
  can reach it at all (Noise `NK` to the pinned key), and only a paired device on the encrypted
  link is offered anything. That hub is the owner's, holds everything the device could leak
  already (the brain, the secrets, the audio it is sent), and today is where the owner builds the
  image. The hub checks the file first (`image.ts`), the device checks again.
- **What a hub-only trust does not cover:** someone who owns the hub's machine can put any
  firmware on the device: persistence, and a microphone that listens without a press. That is
  more than the device link protects against today (ADR 0010's threat model leaves "a compromised
  hub machine" out of scope), and it becomes a real gap the moment the hub is not the owner's.
- **Signed images, required before either of these:** (1) images the hub did not build (release
  artifacts it downloads), (2) **the reef**: a friend's shrimp on someone else's hub. There the
  hub's owner is not the person with the shrimp, and must not be able to install code on it. The
  design: an Ed25519 signature (the same `ed25519-dalek` the device signs in with) over the
  image's SHA-256, its version and its project, carried in the offer; the public keys the device
  accepts are compiled into the firmware (the project's release key) plus keys the owner adds over
  USB (the cable is the proof of ownership). An unsigned image is taken only in **developer mode**,
  switched on at the device by the person holding it, on for the desk board, off for a shrimp
  that is given away.
- **What a signature checked by the running firmware does without Secure Boot:** it protects the
  update path. A hub, a file or a man in the middle cannot install code over the air on a device
  that runs honest firmware. It does **not** protect against USB (anyone holding the board can
  flash anything and read NVS), and once any malicious image runs, it decides about the next
  update. Secure Boot would close that, and is ruled out: it burns eFuses.
- **Version rules:** the semver core orders (`0.1.0+99cd132`: the build after `+` is a commit and
  orders nothing). The same version is refused; an older core needs `--allow-downgrade`, and the
  offer then says `downgrade: true` (the device checks too). Without eFuse anti-rollback, an old
  version is kept out only by honest firmware.

### 4. Proving itself, and rolling back

- **The rule:** a new image boots once as pending. It is marked valid when it has **drawn a frame
  while its hub is there** and **received `welcome` over `NK` from its pinned hub**, within
  **2 minutes of its boot** (the device's own "No hub" time). The clear-text link proves nothing.
  Then it tells the hub `proven`.
- **Otherwise** it marks itself invalid and restarts into the slot before (reason `timeout`); a
  crash, the watchdog, a reset or a power cut before the proof does the same in the bootloader
  (reason `reset`). The firmware before tells the hub `rolled-back` after its next `welcome`
  (the version tried is kept in NVS, `ota_try`, until it is reported).
- **Power at every step:**

  | When                                                | What happens                                                                                            |
  | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
  | during the transfer                                 | the running firmware is untouched; the half-written slot is never booted; the hub offers again (from 0) |
  | while `otadata` is written                          | two sectors and a counter: the older valid one wins, the firmware before boots                          |
  | between `done` and the restart                      | the next boot is the new image, pending: the rule applies                                               |
  | during the new image's first boot, before the proof | the bootloader rolls back                                                                               |
  | after the proof                                     | the new image stays                                                                                     |

- **The battery:** on battery power an update starts only at 30 % or more; on USB always. A
  battery that dies during the proof is a rollback, not a broken shrimp.
- **What rollback does not cover:** an image that proves itself and breaks later (it is valid by
  then: the way back is `device update` with the older image and `--allow-downgrade`, or USB), and
  an image whose own update code is broken (the next update needs USB). The proof could later
  include "takes an update", at the cost of a transfer per update.
- **The hub away during the proof** (a hub restart takes 2 s; a hub down for minutes) means a
  rollback after 2 minutes. Acceptable: the owner runs the command again.

### 5. The owner's side

- **Now:** `openshrimp device update <name> <image.bin> [--allow-downgrade] [--no-wait]` on the
  hub's machine (the hub's local key over loopback, like `device pair`). It checks the file,
  offers it, prints the progress and ends with "Done: desk runs 0.1.1+…" or why not, with the
  reason in words. `<image.bin>` is the app image `espflash save-image` makes from the build.
- **No question on the panel for the owner's own command:** the owner typed it, and the card shows
  for the whole transfer (never silent, principle 5). The top button during "Updating" should
  cancel before the restart (not in the prototype).
- **Later:** the hub offers a newer release by itself (in the phone app: "desk can update to
  0.2.0"), and then the shrimp **asks on its panel** ("Update to 0.2.0? · Later / Update"), as it
  will for any update on a hub that is not its owner's.

### 6. Where images come from, and the baked-in Wi-Fi

- **Today they are built on the hub's machine** from the owner's checkout, with the owner's Wi-Fi
  and hub address baked in. Sending such an image to the owner's own shrimp over the encrypted
  link exposes nothing new: the shrimp's NVS holds the same (the Wi-Fi driver keeps its own copy).
  The hub keeps the image in memory and writes it nowhere.
- **Before an image is shared or kept anywhere else** (a release artifact, a CI build, a reef
  hub, an image cache on the hub), Wi-Fi and the hub address must live in NVS only: ADR 0010's
  `openshrimp device setup` over USB, and builds without secrets. So `device setup` is the task
  after this one, before any release.
- An image built without the hub's address would not reach the hub, and roll back by itself: the
  rule catches that mistake too.

## Consequences

- The protocol gains three messages and one binary frame, version 3 only; the hub gains
  `device update`; the core gains `update.rs`; the firmware `ota.rs` and its own app description.
- The desk board needs one USB flash with the new table and bootloader. After that, **every USB
  flash must erase `otadata`** (the firmware guide and `flash.sh` say so), or the board keeps
  booting the slot an update chose.
- A firmware from before this ADR cannot be updated over the air (no second slot, no
  `update-state`): the hub says "the device did not answer the offer".
- Images name themselves `shrimp-firmware` and carry the version `hello` sends.
- No eFuse is burnt, so the board stays recoverable over USB from anything, and unprotected
  against anyone with a cable.
- Signed images and developer mode become a precondition for release artifacts and the reef.

## Open questions (the user's), each with a recommendation

1. **The partition table above** (two 7 MB slots, `coredump`, 1.8 MB free), kept for the S3 too?
   _Recommendation: yes._
2. **The one-time USB flash of the desk board** in a night window (plan on issue #155)?
   _Recommendation: yes, with a full flash backup first._
3. **Signing:** not now; required before release artifacts or the reef, with developer mode for
   unsigned builds. _Recommendation: yes, as stated in 3._
4. **The proof:** a frame drawn and `welcome` over `NK` from the pinned hub, within 2 minutes.
   _Recommendation: yes; 2 minutes matches "No hub"._
5. **A question on the panel:** not for the owner's own command; yes for updates the hub starts
   by itself or a hub that is not the owner's. _Recommendation: yes._
6. **Downgrades** with `--allow-downgrade` and no eFuse anti-rollback. _Recommendation: yes._

## What was verified and what was not

- **Verified (2026-12-10):** ESP-IDF v5.5.2's OTA, rollback and partition-table documentation for
  the C6; `esp-idf-svc` 0.54.2's `ota` module (source); espflash 4.2.0's choice of the app
  partition and its erase flags (source); the stock firmware's backup at the new `otadata` offset
  (not blank); the spike's firmware builds in release with clippy clean, with the new table and
  rollback on, and its images carry the new app description (read back by the hub's checker);
  the hub's side end to end over the real link with a fake board (a dropped link and a resume
  included).
- **Not yet:** anything on the board. The transfer time, the heap, a reset in the middle, a
  rollback by the rule and by the bootloader, and the way back are measured in the spike's night
  run and added here.

## The tasks to ship it (after the user's decisions)

1. Protocol and hub: the messages, `image.ts`, `updates.ts`, `device update` (from the spike,
   reviewed).
2. Firmware: `ota.rs`, the app description, the table and the bootloader; the desk board's USB
   flash; `flash.sh` erases `otadata`; the panel wakes for an update; the top button cancels.
3. The numbers from the board into this ADR; accept it.
4. `device setup` (Wi-Fi and the hub address in NVS), builds without secrets.
5. Signed images: the manifest, the pinned keys, developer mode.
6. The hub offers releases; the question on the panel; the phone app's view.
