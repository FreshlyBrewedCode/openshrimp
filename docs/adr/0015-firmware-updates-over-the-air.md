# 0015: Firmware updates over the air

- Status: **proposed (2026-12-10), reworked the same evening (phase 1b).** The user decided one
  point: **signing is a must-have, designed in from the first version** ("once we have OTA updates,
  auto updates from GitHub releases are not far off"); the rest waits for the user. Each part ends
  in a recommendation; the open questions are at the end, each with one. From spike
  [#155](https://github.com/FreshlyBrewedCode/openshrimp/issues/155); the prototype is on
  `spike/155-ota-b` (on the desk build, never merged). Builds on
  [ADR 0005](0005-hardware-and-firmware-base.md) (the board, ESP-IDF under Rust),
  [ADR 0009](0009-device-identity-and-pairing.md) and
  [ADR 0010](0010-device-pairing-flow-and-link-encryption.md) (the device key, the pinned hub,
  the encrypted link, setup over USB), [ADR 0013](0013-the-secret-store.md) (the owner's key), and
  on the desk build's safe mode (#169: `healthy`) and setup over USB (#168: secret-free images).
  **Measured on the board on 2026-12-10:** see "Measured on the board". The second run found a
  bug in ESP-IDF v5.5.2's image check; the third root-caused it, backported the upstream fix, and
  the board updated itself twice in a row.

## In short

The hub sends a new firmware image to a shrimp **inside the encrypted link it already has**,
together with a **signed manifest** (256 bytes: what the image is, which board and partition
layout it is for, its SHA-256, an Ed25519 signature). The shrimp checks the manifest **before it
writes a byte** (who signed it, among the keys it trusts; the board; the version), pulls the image
in 4 KB pieces into **the second of two app slots**, checks that the bytes are the signed ones
**before the slot can boot**, and restarts into it. The new firmware must **prove itself** (safe
mode's "healthy": a frame drawn and 60 s up, **and** its own hub reached over the encrypted link)
within two minutes, or the shrimp **goes back** by itself. Releases are signed by an offline
project key; builds you make yourself by your own key, kept in your hub's secret store. The second
slot needs **one flash over USB**; the shrimp keeps its key, its hub, Wi-Fi and settings.

## What you will do, and what it protects you from

_For someone who has never heard of a partition table, OTA, rollback or code signing._

**Once, with the cable.** Your shrimp has room for one firmware today. To update without a cable it
needs room for two: the one it runs and the one it receives. That change is a one-time flash over
USB (a few minutes). The shrimp stays paired, on your Wi-Fi, with your settings.

**Updates from us.** When a new ShrimpOS is released, your hub notices (once a day), checks that it
really comes from the project, and your shrimp asks: "Update to 0.2.0? · Later / Update". You say
Update when it suits you; the screen shows "Updating 42 %", then "Restarting", and a minute or two
later it is back on the new version.

**Your own builds.** If you build ShrimpOS yourself, `openshrimp device update desk shrimp.bin`
signs it with **your** key (your hub keeps it safe) and sends it. The first time, you tell the
shrimp to trust your key: over the USB cable, once.

**When something goes wrong.** If the new firmware does not start, crashes, or cannot reach your hub
within two minutes, the shrimp restarts into the firmware it had before, and says so. If the power
or the Wi-Fi goes in the middle of a transfer, nothing changes: it keeps running its firmware, and
the update picks up where it stopped (or starts again).

**What this protects you from:**

- **A broken update** never leaves you with a dead shrimp.
- **A firmware nobody you trust signed** (a tampered download, a wrong file, someone on your Wi-Fi,
  a friend's hub your shrimp visits): your shrimp refuses it before writing anything.
- **Going back to an old firmware with a known hole:** a released firmware can raise a floor below
  which your shrimp never goes back, not even when asked.
- **Not covered:** someone holding your shrimp with a USB cable can always flash anything (the
  board has no Secure Boot, on purpose: it would burn the chip's one-time fuses). Someone who
  controls your hub's computer can use your key to sign firmware for your own shrimps (see
  "Honest limits").

## Context

The user asked for it on 2026-12-10: "over the air updates for the shrimp device so that we could
… get another firmware update on there, even if it's sitting on my desk, not connected via USB …
in general this would be a feature we would need." After phase 1 the user decided that signing is
designed in from the start, because automatic updates from GitHub releases are the next step.

What exists:

- **The board:** ESP32-C6, 16 MB flash, no Secure Boot, no flash encryption, and eFuses are never
  burnt (ADR 0005, the firmware guide's rules). The app image is 5.4 MB (measured below), almost
  half of it the core's baked glyph bitmaps.
- **The partition table** has one factory app of 8 MB at 0x10000, NVS (24 KB at 0x9000) and
  `phy_init` (4 KB at 0xF000). NVS holds the device key, the pinned hub (`h0_*`), the settings,
  the setup record (Wi-Fi and the hub's address, #168) and the Wi-Fi driver's own copy.
- **The link** (protocol version 3, ADR 0010): Noise `NK` to the hub key pinned at pairing, with
  two kinds inside, JSON and binary bytes.
- **Images are secret-free** since setup over USB (#168): Wi-Fi and the hub's address live in NVS;
  a "migration" build writes baked values once. An image can be shared, kept as a CI artifact or
  sent to someone else's board: the precondition for releases.
- **Safe mode** (#169): the boot in stages, a fault counter in RTC memory, `shrimp_core::boot::healthy`
  (a frame drawn and 60 s up) and `proven` (healthy and `welcome` over `NK` within 2 minutes),
  written with this ADR in mind.
- **The image's own description was wrong:** ESP-IDF's app description named the CMake project
  (`libespidf`) and a stale version. The spike's firmware defines its own: `shrimp-firmware`,
  `<version>+<commit>`, the string `hello` already sends.

### What ESP-IDF v5.5 offers (its documentation for the ESP32-C6, checked 2026-12-10)

| Fact                                                                                                                                                                                                                                                                                                                           | What it decides                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An app update needs two OTA slots (`ota_0`, `ota_1`) and an `otadata` partition (two sectors, 0x2000). The OTA functions write the slot that is not selected; `otadata` is switched only after the image is verified ([OTA](https://docs.espressif.com/projects/esp-idf/en/v5.5.2/esp32c6/api-reference/system/ota.html)).     | The "safe update mode": a power cut during the transfer leaves the running firmware as it was.                                                                                                                                                                             |
| `otadata` keeps two sectors written in turn with a counter; if they disagree, the newer valid one wins. Erased (all 0xFF), the bootloader boots `factory`, or `ota_0` when there is none.                                                                                                                                      | A torn write of `otadata` falls back to the slot before. A blank `otadata` boots `ota_0`.                                                                                                                                                                                  |
| `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`: a new image boots once as `PENDING_VERIFY`; the app confirms it (`esp_ota_mark_app_valid_cancel_rollback`) or the next reset marks it `ABORTED` and boots the slot before. A crash, the watchdog or a power cut before the confirmation all roll back. It is a **bootloader** option. | The "prove itself" rule is ESP-IDF's, the rule of what counts as proof is ours. The bootloader must be flashed with it: USB, once.                                                                                                                                         |
| `esp_ota_begin` with `OTA_WITH_SEQUENTIAL_WRITES` erases each sector as the write reaches it; with the image size it erases that much at once (long, the watchdog). It refuses while the running image is still `PENDING_VERIFY`.                                                                                              | Sequential erase, no long pause at the start. No update on top of an unproven one.                                                                                                                                                                                         |
| `esp_ota_resume` (new in 5.x) continues an interrupted write at an offset; `esp_https_ota` uses it with HTTP range requests and keeps the progress in NVS.                                                                                                                                                                     | Resuming after a restart is possible; the prototype resumes only within a boot (see 2).                                                                                                                                                                                    |
| Anti-rollback (`CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK`) keeps a security version in **eFuses** (16 steps at most).                                                                                                                                                                                                               | Ruled out: eFuses are never burnt. Version rules live in the firmware.                                                                                                                                                                                                     |
| The bootloader and the partition table can be updated too, but only in the "unsafe update mode": a power cut while the new one is copied in place can leave a board that does not boot. The recovery bootloader that guards against this needs an eFuse setting and newer chips.                                               | Changing the table over the air is possible and dangerous; see 1.                                                                                                                                                                                                          |
| Signed apps without Secure Boot (`CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT`, `…_ON_UPDATE_NO_SECURE_BOOT`) check an RSA-3072 or ECDSA signature block made by `espsecure` when an update is installed.                                                                                                                         | Considered for 3 and not taken: RSA-3072 or ECDSA in ESP-IDF's own block and tool, checked only at install time; our manifest (Ed25519, the same on the S3, checked before a byte is written) also carries the board, layout and epoch. `flash.sh` refuses the flag today. |
| `esp-idf-svc` 0.54's `ota` module wraps `esp_ota_begin` (size unknown or known), `write`, `complete`, `mark_running_slot_valid` and the slot states; not sequential writes or resume.                                                                                                                                          | The firmware calls `esp_ota_*` through `esp-idf-sys` directly (a few lines; `ota.rs`).                                                                                                                                                                                     |
| espflash 4.2 (the dev shell's) writes the app into `factory`, else the first app partition, and **erases nothing it does not write**, unless `--erase-parts`.                                                                                                                                                                  | Every USB flash after this must erase `otadata`, or the bootloader keeps booting the slot an update chose.                                                                                                                                                                 |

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
that is not atomic. (d) would make the app about half its size, but the assets then need their own
update and version, kept in step with the app, and today's 2.6 MB of glyphs do not fit next to two
slots unless the slots shrink. **(a)**: the image fills 74 % of a 7 MB slot and has 1.93 MB of
headroom (7), and 1.8 MB of the flash stay free.

**Migration.** (a) USB once; (b) over the air, rewriting the bootloader and the table from the
running firmware. (b) has a window where a power cut leaves a board only USB can bring back (not
bricked for good: the ROM's download mode always works, as no eFuse is burnt). **(a).**

**Transport.** (a) Inside the encrypted link, as the link's binary kind; (b) HTTPS from the hub;
(c) plain HTTP with a hash in the offer. (b) needs another trust anchor, mbedTLS's heap and a port;
(c) opens a port. (a) has nothing new to trust and works over Bluetooth later. **(a).**

**Where the signature lives.** (a) A detached manifest next to the image; (b) a trailer appended to
the app image; (c) ESP-IDF's own signature block (Secure Boot v2 format, "signed apps without
Secure Boot"). (b) is one file for a release, and the bootloader ignores bytes after an image, but
the device learns who signed it only at the end of the transfer, after writing 5 MB, and must strip
or keep a trailer that `espflash` does not know. (c) uses RSA-3072 or ECDSA and `espsecure`, is
checked only when the slot is installed, and carries no board, layout or floor. **(a)**: the
manifest comes with the offer, so the signature, the board and the versions are checked before the
first byte is written; a release hosts `shrimp-<version>-<board>.bin` and
`shrimp-<version>-<board>.manifest`; the image stays a plain ESP-IDF image `espflash` flashes as it
is.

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
  - `update` (hub → device): `id`, `manifest` (the image's signed manifest, 256 bytes, base64url;
    see 3), `chunk` (4096), `origin` (`owner`: the owner's command; `auto`: the hub by itself),
    `downgrade?`.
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
- **Checks on the device:** before the first byte is written, the manifest (3: who signed it,
  the board, the chip, the layout, the floor, the versions, the policy), the size against the
  slot, a running image that is proven, the battery; then the image's header (the magic, this
  chip, `shrimp-firmware`, the manifest's version). While writing, the SHA-256 of every byte; at
  the end it must be the manifest's, **then** ESP-IDF's own check of the image (`esp_ota_end`),
  then the slot for the next boot. A failed check aborts: `otadata` never points at a slot whose
  bytes are not the signed ones.
- **What the screen shows:** design round 7's title card (the shrimp, "ShrimpOS") with
  "Updating 42 %" and a bar of the dots' width in their place, then "Restarting". The next boot
  is the ordinary splash.
- **Estimated, to be measured:** the flash, not the link, sets the pace (erase and write about
  50 ms per 4 KB sector: about 80 KB/s, 5.4 MB in about 70 s); the link carried 130 KB/s for the
  panel preview with a smaller window. Heap: about 33 KB at most in flight, from 128 KB free at
  rest.

### 3. Signed images, from the first version

**The manifest** (`crates/shrimp-manifest`, Apache-2.0 like the protocol, so other firmware and
hubs can make and check one; test vectors checked by Rust and by TypeScript with node:crypto):

| Offset | Bytes | Field                                                                                            |
| ------ | ----- | ------------------------------------------------------------------------------------------------ |
| 0      | 16    | the context and format, ASCII `openshrimp/fw-v1`                                                 |
| 16     | 32    | the firmware's name, `shrimp-firmware` (UTF-8, NUL-padded)                                       |
| 48     | 32    | its version, `0.1.1+4792e6f`                                                                     |
| 80     | 32    | the oldest running version it may replace (empty: any), for an image that needs a step before it |
| 112    | 16    | the board, `c6-amoled-2.16`                                                                      |
| 128    | 16    | the partition layout it expects, `ota-7m-v1`                                                     |
| 144    | 2     | the chip (ESP-IDF's `esp_chip_id_t`: 13 the C6, 9 the S3)                                        |
| 146    | 2     | the security epoch: the device's floor rises to it once the image proved itself                  |
| 148    | 4     | the image's size                                                                                 |
| 152    | 32    | the image's SHA-256 (the whole ESP-IDF app image, as written to the slot)                        |
| 184    | 8     | the key id: the first 8 bytes of SHA-256(the public key); zeros: unsigned                        |
| 192    | 64    | Ed25519 over bytes 0 to 191 (zeros: unsigned)                                                    |

- **The signature covers bytes 0 to 191:** every field, the key id included, and through the
  SHA-256 every byte of the image. The context makes the signed bytes unlike anything else the
  project signs (the device's sign-in starts `openshrimp/device-`). Verification is strict
  (`verify_strict`).
- **On the device, in this order:** the manifest parses; its key id names a trusted key (not
  revoked) whose signature verifies, or it is unsigned; then the name, board, chip, layout; the
  running image is proven; the epoch is not below the floor; not the version it runs; the version
  it may replace; a downgrade only as the policy allows; the size fits; the battery; the policy.
  Only then the first byte. After the last: the SHA-256 against the manifest, before
  `esp_ota_end` and the boot slot.

**Keys: who signs, who is trusted.** Separate keys for separate purposes: the device's sign-in
key (Ed25519, ADR 0009), the hub's link key (X25519, ADR 0010) and the firmware keys below are
never the same key.

- **Release keys** sign published builds. Their public halves are **compiled into the firmware**
  (and listed in the hub); there are **two** (a primary and a spare kept apart), so losing one is
  not the end. The private halves never touch a hub or CI (see 6).
- **The owner's key** signs builds the owner makes. The hub makes it on request
  (`openshrimp firmware key --create`) and keeps it in its **secret store** (ADR 0013); `device
update` signs with it, `firmware sign` writes a manifest with it (or with an offline key file).
- **Trusted on the device:** the compiled release keys, minus a compiled list of revoked ids,
  plus **up to four owner keys in NVS** (`fw_keys`: a version byte, a count, the keys). An owner key
  is added **over USB** (`firmware-key add <public key>` on the serial console: the cable is the
  proof of ownership), later also **from the home hub with a Yes on the panel** ("Trust firmware
  from Home hub?"). `firmware-key remove <id>` takes one away.
- **Rotation:** a new release key ships inside a firmware signed by the old one; the old one is
  then revoked by a later firmware (its id compiled into the revoked list). An owner key is
  rotated by adding the new one, then removing the old.
- **A lost key:** a lost owner key costs nothing but adding a new one (USB, or the panel). Lost
  release keys (both) mean no more signed releases for boards in the field: they keep working,
  and take a new release key over USB only. That is why there are two, kept in different places.

**Developer mode.** Unsigned images are taken only in developer mode: an NVS flag (`fw_dev`) the
person at the device switches on, **over USB** (`dev-mode on`) or later in "This shrimp" with a
hold and a confirmation; never from the hub. Shown: "Developer mode" in "This shrimp" and a small
"Developer build" line under "ShrimpOS" on the title card while an unsigned image runs. Off by
default, off on every shrimp that is given away.

**The policy** (`shrimp_core::update::decide`, a pure function with its table as a test):

| Signed by, offered by   | the home hub, by the owner's command | the home hub, by itself (auto) | a hub it is a guest of (the reef) |
| ----------------------- | ------------------------------------ | ------------------------------ | --------------------------------- |
| a release key           | install (the card shows)             | ask on the panel               | ask on the panel                  |
| one of the owner's keys | install                              | ask on the panel               | ask on the panel                  |
| nobody (unsigned)       | developer mode: install; else refuse | refuse                         | refuse                            |

- **Downgrades** (an older version): only by the owner's command on the home hub, with
  `--allow-downgrade`; never by itself, never from a guest hub. **The floor** (the epoch) is
  checked before the policy, for every image: below it, never.
- "The home hub" is the hub the shrimp paired with (today its only one); a guest hub is the reef's
  later case. A home hub's `origin` is believed (it holds everything else already); a guest hub's
  offer is always treated as `auto` from a guest.

**Honest limits** (without Secure Boot, a standing decision):

- The signature protects **the over-the-air path only**: a running honest firmware refuses what is
  not signed by a key it trusts. It does not protect **the USB cable** (anyone holding the board
  flashes anything and reads NVS), nor **the flash at rest** (no flash encryption), nor anything
  **after** a malicious image runs (it decides about the next update).
- **Someone with the hub's machine** (the owner's key in its secret store, the link key): can sign
  and offer firmware that the owner's shrimps install by command, as they could do much else there.
  They cannot reach a shrimp that does not trust that owner key (a friend's, in the reef), and an
  automatic offer still asks on the panel.
- **Someone with a release key:** can sign firmware that every shrimp accepts, but still has to get
  it offered: through a hub (its owner's command, or a release the hub fetches, which every shrimp
  asks about on its panel). The answer is the revocation list in the next release; the spare key
  signs it.
- **Someone with the cable:** everything: flash, read the device key and Wi-Fi from NVS, add their
  own key to the trusted list, switch developer mode on.

### 4. Proving itself, and rolling back

- **The rule:** a new image boots once as pending. It is marked valid when
  `shrimp_core::boot::proven` holds: safe mode's **healthy** (a frame drawn and 60 s up, so a hang
  in the boot's watchdog time shows first) **and** `welcome` over `NK` from its pinned hub; the
  proof lands between 60 and 120 s after the boot. Then it tells the hub `proven`, and a signed
  image's epoch becomes the floor.
- **Otherwise,** at 120 s (`boot::PROOF_MS`), it marks itself invalid and restarts into the slot
  before (reason `timeout`); a crash, the watchdog, a reset or a power cut before the proof does the
  same in the bootloader (reason `reset`), at the **first** fault reset, long before safe mode's
  three. The firmware before then reports `rolled-back` (the version tried is kept in NVS until
  reported) and starts its safe-mode count from zero (another image).
- **Safe mode never marks an image valid.** In safe mode the link stays up, so a fixing update can
  arrive.
- **Power at every step:**

  | When                                     | What happens                                                                                   |
  | ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
  | during the transfer                      | the running firmware is untouched; the half-written slot is never booted; the hub offers again |
  | while `otadata` is written               | two sectors and a counter: the older valid one wins, the firmware before boots                 |
  | between `done` and the restart           | the next boot is the new image, pending: the rule applies                                      |
  | during the new image's first two minutes | the bootloader rolls back                                                                      |
  | after the proof                          | the new image stays                                                                            |

- **The battery:** on battery power an update starts only at 30 % or more (an automatic one only on
  USB power, see 6).
- **What rollback does not cover:** an image that proves itself and breaks later (the way back is an
  older signed image with `--allow-downgrade`, above the floor, or USB), and an image whose own
  update code is broken (the next update needs USB).

### 5. The owner's side

- `openshrimp device update <name> <image.bin> [--manifest <file>] [--key <hex>] [--unsigned]
[--allow-downgrade]` on the hub's machine (the local key over loopback, like `device pair`): it
  takes the manifest next to the image (`<image.bin>.manifest`), or signs one with the owner's key,
  checks it against the image and the keys the hub knows, offers it, and follows the update to
  "Done: desk runs 0.1.1+…" or the reason in words.
- `openshrimp firmware key [--create]`, `firmware sign <image.bin> [--key-file <file>] [--epoch
<n>] [--replaces <version>]`, `firmware verify <image.bin> [--manifest <file>] [--key <hex>]`.
- On the shrimp's serial console (USB): `firmware-key [list|add <hex>|remove <id>]`, `dev-mode
on|off`.
- **What the device shows:** design round 7's title card with "Updating 42 %" and a bar in the
  dots' place, then "Restarting"; the question "Update to 0.2.0?" (Later / Update) for an offer the
  policy says to ask about (not built in the spike: such an offer is refused `approval` for now).

### 6. Automatic updates from GitHub releases

- **The hub checks** the repository's latest release once a day (at a random minute, with
  `If-None-Match`; no account, no token), takes the manifest for each paired shrimp's board first,
  and **checks it itself** against the release keys before it downloads the image (about 5.4 MB),
  then checks the image's size and SHA-256 against the manifest. Only a version newer than the
  shrimp's, above its floor, for its board and layout, is offered, with `origin: "auto"`.
- **The shrimp asks** on its panel, the next time it is awake and idle (not during a talk, not with
  an ask on screen): "Update to 0.2.0? · Later / Update". Later asks again the next day. **Only on
  USB power** (or above 50 % on the battery). No quiet hours are needed: nothing installs without
  the Yes; a later setting "update by itself at night" can skip the question for release-signed
  images only. No staged rollout (one hub, a few shrimps).
- **The release pipeline:** a CI job (on a tag) builds the secret-free image in the Nix shell,
  `espflash save-image`, makes the unsigned manifest, and attaches the image, the manifest's
  signing input and the build's checksums to a **draft** release. The maintainer rebuilds the same
  tag locally, compares the SHA-256 (a reproducible build: the app description has no date, the
  paths are remapped; to be checked), signs on an **offline** machine or a hardware key
  (`openshrimp firmware sign --key-file` or a YubiKey with Ed25519), uploads the `.manifest`, and
  publishes. **Not a repository secret:** a key in GitHub's secrets can be used by any workflow a
  maintainer (or a compromised token) changes, which is exactly the attacker the signature is
  against; for a small project an offline key costs a few minutes per release, and releases are
  rare. The spare release key lives somewhere else, offline too.

### 7. How big the image is, and what grows

Measured on the desk build with the OTA spike (secret-free, release, 2026-12-10): the app image is
**5,406,464 B, 73.7 % of a 7 MB slot: 1.93 MB of headroom.** From the ELF's sections and symbols
(ESP-IDF's mapped to their archives, Rust's by crate), the glyphs from the baked files:

| What                                                                                                                               | Bytes     | Share      |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------- |
| Baked glyphs: 20 font sizes (Space Grotesk 500/600/700, 28–144 px) 1.88 MB; 30 icons at about 15 sizes 0.69 MB; their tables 60 KB | 2,622,000 | 48.5 %     |
| Rust std, core, alloc (formatting, panics; panic backtraces alone about 72 KB)                                                     | 388,900   | 7.2 %      |
| ESP-IDF Wi-Fi, PHY, WPA supplicant                                                                                                 | 386,000   | 7.1 %      |
| Our firmware (the main loop, drivers, link, audio, setup, safe mode, OTA)                                                          | 369,700   | 6.8 %      |
| Our core's code (layout, raster, morph, overlay, protocol, splash)                                                                 | 339,200   | 6.3 %      |
| ESP-IDF system (FreeRTOS, drivers, NVS, WebSocket client, esp_system)                                                              | 304,900   | 5.6 %      |
| Unnamed constants and padding (strings, tables, alignment)                                                                         | 303,800   | 5.6 %      |
| Rust crypto (`sha2` twice 113 KB, `curve25519-dalek` twice 84 KB + a 30 KB table, `snow`, `ed25519-dalek`, `spake2`)               | 248,200   | 4.6 %      |
| ESP-IDF mbedTLS (linked by the transport layer; the link uses Noise)                                                               | 144,000   | 2.7 %      |
| ESP-IDF lwIP                                                                                                                       | 121,400   | 2.2 %      |
| Rust `serde`, `serde_json`                                                                                                         | 66,800    | 1.2 %      |
| Our link and manifest crates; esp-idf-svc/hal/sys; the QR encoder; the C runtime; other                                            | 111,900   | 2.1 %      |
| Bluetooth                                                                                                                          | 0         | not linked |

**In plain units** (the details in the firmware guide): a character in one font size costs 130 B
(28 px) to 3.1 KB (144 px); one more character in all 20 sizes about 13 KB (the headroom: about
150 characters). A new icon at all its sizes costs 16 KB typically, 63 KB for a large filled one:
the headroom holds **about 120 more icons** (today 30). A new text size costs 60–110 KB (about 25
more sizes). A new element in code costs 5–15 KB: 1.93 MB is more than five times all of the core's
code. **Two 7 MB slots do not limit the growth in sight.**

**Cheap ways to win space back** (none needed now): the two largest font sizes to digits only
(about 500 KB); run-length coding of the 4-bit glyph bitmaps (about 1.2 MB, some cost per glyph
drawn); panic backtraces off (72 KB); one copy each of `sha2` and `curve25519-dalek` (60–80 KB);
mbedTLS out of the WebSocket transport (up to 144 KB); the glyphs in an assets partition of their
own (the app to about 2.8 MB, a second thing to update in step). Bluetooth is not linked: nothing to
win there.

## Measured on the board (2026-12-10, spike #155 phase 2)

The desk board (ESP32-C6, 16 MB), the user's hub on the LAN, the desk build plus the spike
(`spike/155-ota-b`), secret-free images signed with a throwaway test key.

| What                                 | Measured                                                                                                                                                                                                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The one-time USB flash               | bootloader, the new table, image A, `otadata` erased: 38 s; the MD5 of 0x9000–0xFFFF (NVS, `phy_init`) the same before and after, with the chip held in its ROM loader throughout; the board came up paired, encrypted, settings identical, its Wi-Fi from NVS, healthy at 60.5 s |
| A full image over the encrypted link | 5,406,464 B in 115–120 s (45–47 KB/s); 5,292,912 B in 94 s (56 KB/s). The estimate (65 s) was too hopeful: the link and the flash together, not the flash alone                                                                                                                   |
| Heap while receiving                 | free 78–115 KB; the lowest point 43.8 KB (8 chunks of 4 KB in flight); 38.5 KB free at `esp_ota_begin` on one run                                                                                                                                                                 |
| The signature checks                 | a manifest signed by a key the board does not trust: refused `signature` 6 ms after the offer, nothing written; an unsigned image with developer mode off: refused `unsigned`                                                                                                     |
| A reset at 40 %                      | the board came back on the image it ran (`ota_0`, not pending); the hub offered again 11 ms after `welcome` and the transfer started at 0                                                                                                                                         |
| Proving itself                       | `welcome` 10.8 s after boot (the first Wi-Fi join after a USB reset is dropped), healthy at 60.97 s, marked valid at 60.99 s                                                                                                                                                      |
| The bootloader's rollback            | a new image reset 7.6 s into its first boot: the next boot loaded the slot before (VALID)                                                                                                                                                                                         |
| The 2-minute rule                    | an image that never reaches its hub: healthy at 60.6 s, marked invalid at 120.09 s, the bootloader then loaded the slot before; back on the hub 6.5 s later                                                                                                                       |
| Writing the slot                     | the slot's bytes were the image's, every time (MD5 over the whole slot)                                                                                                                                                                                                           |

(In the second run the pending boots for the proof and the two rollbacks were set up by writing
`otadata` by hand over USB, because `esp_ota_end` failed; the third run, below, repeated them
through the firmware itself.)

**The blocker, root-caused and fixed (the third run).** In the second run `esp_ota_end` rejected
every image ("Image requires efuse blk rev >= v294.77", "v149.48" from the other slot) although
the slot's bytes were right. The cause is a bug in ESP-IDF v5.5.2's `esp_image_verify`:

- In an app, `bootloader_mmap` maps through `spi_flash_mmap`, and the verifier maps a segment in
  chunks of at most the free MMU pages. On the C6 the MMU manages a 128-page window of 64 KB
  (`0x42000000`–`0x42800000`); the running 5.4 MB image holds 81 pages (code to `0x4221fa22`,
  read-only data `0x42220020`–`0x42504afc`), so 47 are free, and 46 for a segment that starts
  unaligned (the image's first segment begins 32 bytes into the slot).
- The new image's first segment (read-only data, with the app description and the baked glyphs)
  is 3,033,500 bytes: it is mapped as a chunk of 3,014,656 bytes and a second of 18,844.
- v5.5.2 runs the app description's checks (the eFuse block revision; anti-rollback) for **every
  chunk of segment 0**, so the second chunk's first bytes were read as an app description. The
  values in the errors are exactly those bytes: at the second chunk's start + 176, image B holds
  `25 73` (29477, "v294.77") and image C `64 3a` (14948, "v149.48").
- Measured on the board with a probe: the free pages (47), the mapping the verifier makes
  (3,014,688 bytes at `0x42510000`, 47 pages), and every spot compared through the mapping against
  `esp_flash_read` of the same offsets: identical. The mapping was never wrong.
- ESP-IDF fixed it upstream: commit `4412b59933` ("Fix app verification when split across
  multiple mmaps", esp-idf PR 18495), in v5.5.5 (not in v5.5.2 to v5.5.4). The firmware's flake
  now applies that commit's source change to the pinned v5.5.2
  (`crates/shrimp-firmware/patches/`); the bootloader is not affected (it maps with 50 pages, so
  its segment 0 fits). **The real fix is ESP-IDF v5.5.5 or later**, then the patch goes.

**Then, with the patched firmware, on the board (no USB write of `otadata` anywhere):**

| What                                         | Measured                                                                                                                                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Self-update 1 (`ota_0` → `ota_1`)            | 5,407,248 B in 115 s; `esp_ota_end` verified in 635 ms; the restart; `welcome` 6.3 s after boot, healthy 60.8 s, proven 60.79 s; the `proven` report at the hub ("Done: … proven 65 s after the restart")                                  |
| Self-update 2 (`ota_1` → `ota_0`)            | 92 s (58.7 KB/s), verified in 635 ms, proven 60.07 s, the report at the hub; the lowest free heap during it 45.5 KB                                                                                                                        |
| A manifest by a key the board does not trust | refused `signature` 6 ms after the offer, nothing written                                                                                                                                                                                  |
| A reset at 40 %                              | the board came back on the image it ran; the hub offered again 11 ms after `welcome`; the transfer from 0 (5,294,032 B in 113 s)                                                                                                           |
| An image that never reaches its hub          | verified (622 ms), booted pending, healthy at 60.2 s, rolled back by itself at 120.09 s; the image before reported `rolled-back` (`timeout`) and the hub logged "desk rolled back from 0.2.9 … (it did not reach the hub within its time)" |
| Safe mode across the updates                 | each switch is a new image to its record (`start=NewImage`, its own id), counts from zero, `fails=0` throughout                                                                                                                            |
| The floor                                    | raised to epoch 1 by the signed images that proved themselves                                                                                                                                                                              |

**Also found:**

- Safe mode's boot record named an image by its ELF SHA-256, which is all zeros in our images, so
  "another image starts the count from zero" never fired. Fixed in the spike: the version and the
  image's appended SHA-256, read from flash without a mapping (measured above).
- A stale `ota_why` from an image that rolled back is now removed when a later image proves itself.
- Tooling: `espflash read-flash` of 16 MB hit "corrupt data" over the VM's USB passthrough every
  time (1 MB pieces with retries work); an `espflash reset` while another program holds the port
  put the chip into download mode.

## Consequences

- The protocol gains three messages and one binary frame, version 3 only, with the manifest in
  the offer from the first version; a new Apache-2.0 crate, `shrimp-manifest`; the hub gains
  `device update` and `firmware key|sign|verify`; the core `update.rs`; the firmware `ota.rs`, its
  own app description and the trust commands on the console.
- The desk board needs one USB flash with the new table and bootloader. After that, **every USB
  flash must erase `otadata`** (the firmware guide and `flash.sh` say so).
- Firmware from before this ADR cannot be updated over the air: the hub says "the device did not
  answer the offer".
- The project needs two release keys, offline, before its first release, and a short release
  checklist (build, compare, sign, publish).
- The hub holds a second secret of its own (the owner's firmware key), in its secret store.
- No eFuse is burnt: the board stays recoverable over USB from anything, and unprotected against
  anyone with a cable.

## Open questions (the user's), each with a recommendation

1. **The partition table** (two 7 MB slots, `coredump`, 1.8 MB free), kept for the S3 too?
   _Recommendation: yes; the size table shows the headroom._
2. **The one-time USB flash of the desk board** in a night window (plan on issue #155)?
   _Recommendation: yes, with a full flash backup first._
3. **The release keys:** two Ed25519 keys, offline (one on a hardware key, a spare elsewhere), and
   the signing step by hand per release, not a repository secret. _Recommendation: yes._
4. **Developer mode** switched on at the device only (USB now, "This shrimp" later), on for the
   desk board. _Recommendation: yes._
5. **The owner's key added from the hub with a Yes on the panel**, besides USB. _Recommendation:
   yes, with the task that builds the panel question._
6. **Automatic updates ask on the panel** and run on USB power only; "update by itself at night"
   is a later opt-in for release-signed images. _Recommendation: yes._
7. **Downgrades** with `--allow-downgrade` above the floor, and the floor raised by a release's
   epoch. _Recommendation: yes._

## What was verified and what was not

- **Verified (2026-12-10):** ESP-IDF v5.5.2's OTA, rollback and partition-table documentation for
  the C6; `esp-idf-svc` 0.54.2's `ota` module (source); espflash 4.2.0's app partition choice and
  erase flags (source); the stock firmware's backup at the new `otadata` offset (not blank); the
  spike on the desk build: the firmware builds in release with clippy clean, the new table and
  rollback on, secret-free images carry none of the three setup values; the manifest's vectors in
  Rust and TypeScript (node:crypto reproduces the signatures); the core's checks on the host
  (wrong signature, revoked key, changed manifest, wrong hash, truncated image, another board,
  chip or layout, a downgrade, the floor, the version it may replace, unsigned without developer
  mode, the policy table, the proof on safe mode's functions); the hub's side end to end over the
  real link with a fake board; the size breakdown from the ELF.
- **On the board (2026-12-10):** the layout flash with NVS proven untouched; the transfer; the
  refusals; a reset mid-transfer; the proof; the bootloader's rollback and the 2-minute rule; the
  root cause of ESP-IDF's failed check and the upstream fix; two self-updates in a row and both
  reports at the hub ("Measured on the board").
- **Not yet:** ESP-IDF v5.5.5 instead of the patch; a reproducible build compared across two
  machines; the panel questions; the hub's release check; the S3.

## The tasks to ship it (after the user's decisions)

0. ESP-IDF v5.5.5 or later (it carries the verify fix; the spike's patch goes), checked on the
   C6 and the S3; safe mode's image id as the spike has it.
1. Protocol, manifest crate and hub: the messages, `image.ts`, `signing.ts`, `updates.ts`, `device
update`, `firmware key|sign|verify` (from the spike, reviewed).
2. Firmware: `ota.rs`, the app description, the table and the bootloader, the trust commands; the
   desk board's USB flash; `flash.sh` erases `otadata`; the panel wakes for an update; the top button
   cancels.
3. The board's numbers into this ADR; accept it.
4. The panel's questions: "Update to …?" and "Trust firmware from …?"; developer mode in "This
   shrimp" and the "Developer build" line.
5. The release keys (offline, two), the release workflow (CI builds, a person signs), a
   reproducible-build check.
6. The hub's release check and the offer with `origin: "auto"`; the phone app's view.
