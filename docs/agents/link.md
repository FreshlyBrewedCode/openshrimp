# The link crate (`shrimp-link`)

The device link of protocol version 3 ([ADR 0010](../adr/0010-device-pairing-flow-and-link-encryption.md);
wire format and vectors: [packages/protocol/README.md, "Link" and "Pairing"](../../packages/protocol/README.md#link-version-3)).
One Rust implementation for the three places that speak it: the board (natively), the hub (Bun)
and the lab's simulator (the browser), both as WebAssembly. Apache-2.0, like the protocol.

| Where                               | What                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `crates/shrimp-link`                | the crate: `no_std` + `alloc`, state machines over bytes, no I/O                                       |
| `crates/shrimp-link-wasm`           | wasm-bindgen classes over it (`HubHandshake`, `DeviceHandshake`, `Link`, `HubPake`, `DevicePake`, …)   |
| `packages/link`                     | `@openshrimp/link`: the checked-in build (`generated/`), `loadLink()` (browser), `linkSync()` (`/bun`) |
| `packages/hub/src/secure-link.ts`   | the hub's side of a version 3 connection                                                               |
| `packages/lab/src/device/client.ts` | the simulator's side (`secure` option), `secure.ts` its key and the hub's                              |

## What is in the crate

- `frame`: frame 1's two clear bytes (version `0x03`, mode), the 21-byte prologue, the kind byte
  of transport frames (`0x01` JSON text, `0x02` binary; others are passed up as `Other`).
- `handshake`: `DeviceHandshake::connect(hub_key)` (NK) / `pair()` (NX) → frame 1;
  `Accepted::read(hub_private, frame1)` → `respond(payload)` → frame 2; both end in
  `Established { link, hash, hub_key }`. `HubKeyPair` makes and derives the hub's X25519 key.
- `transport`: `Link::seal` / `open` (into a `Vec` the caller keeps) and `seal_into` /
  `open_into` (into the caller's slices). Any failure closes the link for good.
- `sign`: the 110-byte payload over `h` and the Ed25519 signature (the same `ed25519-dalek` 2.2 as
  `shrimp-core`).
- `pake`: **the PAKE seam.** `HubPake::start` → `finish(device_message, device_mac)` → the hub's
  mac; `DevicePake::reply` → `confirm(hub_mac)`; `draw_code`. Three passwords: `code:` · six
  digits, `qr:` · the QR secret, `join:` · a phone's enrolment secret (ADR 0014, #156; the
  WebAssembly takes the kind `"join"`). Today SPAKE2 (`spake2 =0.4.0`) with
  an HKDF/HMAC confirmation bound to `h`, as ADR 0010 proposes, **waiting for spike #110's
  verdict** on the board; CPace would replace the inside of this module only.
- `address` (#147): the pairing address the QR code carries, `openshrimp:pair?v=1&k=…&s=…`
  (the device key and a 16-byte QR secret, 90 characters), `parse`, `draw_secret`; a vector in
  its tests, in the WebAssembly build's (`pairingAddress`, `drawQrSecret`) and in the protocol
  README.
- `rng`: `getrandom` as `rand_core` wants it (`esp_fill_random` on the board,
  `crypto.getRandomValues` in WebAssembly).
- `vectors` (feature `test-vectors`): the fixed-key vectors.

**No cryptography of our own:** `snow` (`=0.10.3`) does Noise, `spake2` the PAKE, `hkdf`/`hmac`
the confirmation, `ed25519-dalek` the signature; every security dependency is pinned exactly.
`snow` brings `curve25519-dalek` 5 and `sha2` 0.11 next to the 4 / 0.10 the device's Ed25519
uses: two copies in the firmware image, accepted (ADR 0010, "Dependencies").

## Build and test

```sh
nix develop -c cargo test -p shrimp-link                 # unit tests and the vectors
nix develop -c bun test packages/link                    # the WebAssembly build: vectors, round trips, failures
nix develop -c bun run link:build                        # rebuild packages/link/generated (commit it)
```

- **The WebAssembly build is checked in** (`packages/link/generated/`: the glue, the `.d.ts`,
  `shrimp_link_bg.wasm`, `stamp.json`). CI does not build it; a test compares `stamp.json`'s
  hash of the crates' sources with the tree and fails with "bun run link:build" when they moved
  on. `link:build` runs `cargo build --profile wasm` (opt-level z, fat LTO), `wasm-bindgen`
  0.2.130 (the dev shell's; the crate pins the same) and `wasm-opt -Oz` (binaryen, in the dev
  shell). Sizes in `stamp.json`: 178,744 B, 72,361 B gzipped (2026-12-10, with `join:`).
- **The test vectors** live in `crates/shrimp-link/tests/vectors.json`: the crate must reproduce
  every value (`tests/vectors.rs`), the WebAssembly build too (`packages/link`), and the
  protocol package checks the signed payloads. After a deliberate change of the wire format:
  `SHRIMP_LINK_WRITE_VECTORS=1 cargo test -p shrimp-link --test vectors`, update the README's
  copy, and run the independent check below.
- **Interop** (by hand, not in the gate; the dev shell has no Python): Python `noiseprotocol`
  and `python-spake2` reproduce the frames, `h`, the PAKE's messages, `K` and both macs.

  ```sh
  nix shell --impure --expr 'with import (builtins.getFlake "nixpkgs") {}; python3.withPackages (ps: [ ps.noiseprotocol ps.spake2 ])' \
    -c python3 -I crates/shrimp-link/tests/interop.py
  ```

- **The board's target:** `cargo check` for `riscv32imac-esp-espidf` with the firmware's own
  shell (it has the nightly and `rust-src`), outside the root gate:

  ```sh
  nix develop ./crates/shrimp-firmware --command sh -c \
    'CARGO_TARGET_DIR=/tmp/link-esp cargo check -p shrimp-link --target riscv32imac-esp-espidf -Zbuild-std=std,panic_abort'
  ```

## The firmware (#132)

Built as this section's plan said; the details are in [firmware.md](firmware.md#the-encrypted-link-and-pairing-132).

- The firmware links `shrimp-link` through `shrimp-core`'s feature `link` (one copy:
  `shrimp_core::link::shrimp_link`). `shrimp_core::link` holds what can run on the host: the
  **plan** (which connection next, the migration from version 2, the fallback rules), the
  **sessions** (`Connect`: `NK` then the `hello` signed over `h`; `Pair`: frame 2, the code,
  `pake-reply`, the check of `pake-confirm`, `pair`, `paired`) and the **NVS layout** of the pin
  (`h0_id`, `h0_key`, `h0_name`) behind a trait.
- Host tests: the plan's rules (`plan.rs`), the sessions against a hub made of the crate's hub
  side (`session.rs`), the NVS layout against the desk board's keys (`store.rs`), and
  `crates/shrimp-core/tests/pair_with_hub.rs`: the same sessions against **the hub's real pairing
  core** (`packages/hub/src/device-peer.ts`: `HubLinkSession`, `Pairing`, `Hub` behind a pipe).
- The board runs the handshakes on a 12 KB link thread (`crates/shrimp-firmware/src/link.rs`);
  the main loop sends the sealed `hello`, then seals and opens in buffers it keeps, under one
  lock with the audio task (the nonces' order is the order on the wire).
- **The desk board's migration:** with no pin it keeps version 2 until the hub's `pairing`
  notice (README, "Pairing"), then asks to pair; pinned, it never falls back to clear text
  ("Can't verify the hub", "Hub too old"); `forget-hub` or KEY at boot is the way back.
- Still open: mDNS browse (the configured address stays), setup over USB for a factory-new
  board, the hub's side of the QR code (the phone app, ADR 0014; the device shows it and answers
  `via: "qr"` since #147), refusing version 2 on the hub. "Forget" in the control centre is
  built (#147). One snow resolver over `curve25519-dalek` 4 would drop the second copy of dalek and
  `sha2` from the image (not done: it changes `shrimp-link` and its WebAssembly build).

## Pairing on the hub (#125)

- `packages/hub/src/pairing.ts` is the core (the window, one session, the limits), with a flow
  seam (`PairingFlow`: the CLI's typed code now, `pair-api.ts`) and a transport seam
  (`PairingChannel`: `secure-link.ts` runs `NX` and hands the encrypted channel over). The PAKE
  is `HubPake` from this crate; the code never leaves the core's one attempt.
- `serve --dev` keeps the development path: `GET /link-key` (the key, for the lab's dev flow)
  and unpaired keys on loopback. Without it the simulator pairs.
