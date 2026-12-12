# shrimp-manifest

The signed manifest of a ShrimpOS firmware image ([ADR 0015](../../docs/adr/0015-firmware-updates-over-the-air.md),
section 3). Apache-2.0 (its own [LICENSE](LICENSE)), so other firmware and other hubs can make
and check one. `no_std`, no I/O.

A manifest is **256 bytes**, detached from the image: a release hosts the image and its manifest,
and the hub's `update` offer carries it. A device checks it **before it writes a byte** of the
image, and checks the image's SHA-256 against it **before the slot can boot**.

## The bytes (`openshrimp/fw-v1`)

All numbers are little-endian. Text fields are UTF-8, padded with NUL bytes, with at least one
NUL at the end (so a 32-byte field holds at most 31 bytes of text). A field with no NUL, or
anything but NULs after its first NUL, is not a manifest (`text`): readers refuse it before any
signature is checked, so every reader agrees on what a manifest says.

| Offset | Bytes | Field                                                                          |
| ------ | ----- | ------------------------------------------------------------------------------ |
| 0      | 16    | the context, ASCII `openshrimp/fw-v1` (the format's version too)               |
| 16     | 32    | the firmware's name, text: `shrimp-firmware`                                   |
| 48     | 32    | the release the image first shipped in, text: `0.3.0` (shown, never compared)  |
| 80     | 4     | the **order number**, u32: newer, older and downgrades are decided by it       |
| 84     | 4     | the **lowest order** of a running image it may replace, u32 (0: any)           |
| 88     | 4     | the **floor**, u32: once this image proved itself, nothing below this order    |
| 92     | 2     | the **protocol version** the firmware speaks, u16                              |
| 94     | 2     | the chip, ESP-IDF's `esp_chip_id_t`, u16: 13 the ESP32-C6, 9 the ESP32-S3      |
| 96     | 16    | the board, text: `c6-amoled-2.16`                                              |
| 112    | 16    | the partition layout the image expects, text: `ota-7m-v1`                      |
| 128    | 4     | the image's size in bytes, u32                                                 |
| 132    | 32    | the image's SHA-256 (the whole app image as written to the slot)               |
| 164    | 20    | reserved: zeros (a manifest with anything else here is not a `fw-v1` manifest) |
| 184    | 8     | the key id: the first 8 bytes of SHA-256(the signer's Ed25519 public key)      |
| 192    | 64    | the Ed25519 signature over bytes 0 to 191                                      |

- **The signature covers bytes 0 to 191**, the key id included, and through the SHA-256 every
  byte of the image. It is checked with `verify_strict` (no small-order keys, canonical
  signatures only).
- **There is no unsigned manifest.** Zeros for the key id and the signature make a draft (the
  bytes a signer signs); a draft never verifies, and a device takes nothing that does not.
- **The order number, not the version, orders images.** An image is newer when its order is
  higher; a lower order is a downgrade (the owner's command only, never below the floor); the
  same order with another SHA-256 is a sideways install (the owner's command only). An image
  flashed by cable has no manifest and counts as order 0.
- **Only a release raises the floor.** The floor is the releases' anti-rollback: a device raises
  its floor only from an image a release key signed. A hub-signed build carries floor 0 (its
  floor field is ignored), so a build can never lock a shrimp out of the releases.
- **The context** makes these signed bytes unlike anything else the project signs (the device's
  sign-in payload starts `openshrimp/device-`), so a key cannot be tricked across purposes. The
  keys are separate anyway: the release keys, and each hub's own firmware key.

## Test vectors

[`tests/vectors.json`](tests/vectors.json): two made-up keys (a "release" key and a "hub" key)
and a small-order key, two signed manifests, a draft, bytes that are not a manifest (with the
reason, a text field with no NUL among them), and manifests that must not verify (a changed
byte, another key, a draft, a non-canonical signature, a small-order key, a valid signature
under another key id). This crate reproduces every byte (`cargo test -p shrimp-manifest`);
`packages/protocol` (the TypeScript encoding) and `packages/hub` (signing and checking with
`node:crypto`) check the same file. After a deliberate change of the format:
`SHRIMP_MANIFEST_WRITE_VECTORS=1 cargo test -p shrimp-manifest --test vectors`.
