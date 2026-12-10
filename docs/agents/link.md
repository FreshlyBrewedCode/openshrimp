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
  mac; `DevicePake::reply` → `confirm(hub_mac)`; `draw_code`. Today SPAKE2 (`spake2 =0.4.0`) with
  an HKDF/HMAC confirmation bound to `h`, as ADR 0010 proposes, **waiting for spike #110's
  verdict** on the board; CPace would replace the inside of this module only.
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
  shell). Sizes in `stamp.json`: 177,053 B, 71,625 B gzipped (2026-12-09).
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

## For the firmware task (next)

- Depend on `shrimp-link` by path. It is `no_std` + `alloc`; on ESP-IDF `getrandom` uses
  `esp_fill_random` (keep the radio on for real entropy, as the ADR says for the code).
- **Run the handshake on a short-lived link thread with a 12 KB stack**, not on the main task
  or the WebSocket client's event task (#83 measured 7.3 KB, 10.5 KB with the benchmark). Hand
  the `Link` to the main loop; seal and open there with `seal_into` / `open_into` into buffers
  the firmware keeps (no allocation per message: 0.11 ms per 200 B, 1.6 ms per 4 KB on the C6).
- The device opens `/device?v=3`, sends frame 1 at once, reads frame 2, parses the `hub` message,
  checks `hubId` against the pinned id (connect), signs with `sign::sign(seed, Mode::Connect,
hub_id, &hash)` and sends `hello` (v 3) as the first transport message. A text frame on `?v=3`
  means a hub too old: show "Hub too old".
- Any `Err` from `open` closes the link: reconnect with the backoff.
- **Pairing, the device's side** (the simulator's `client.ts` `pair()` is the reference, the
  same steps): no pinned hub → open `/device?v=3` with `DeviceHandshake::pair()` (`NX`). No
  frame 2 (the hub closed): no window, show "Looking for a hub", ask again in 2 s (calmer after
  a minute). Frame 2: keep `Established.hub_key` and the `hub` message, `draw_code()` from the
  radio-on RNG, show it (`ddd ddd`, the hub's name small). On `pake-start`:
  `DevicePake::reply(code, h, m)` → `pake-reply {m, mac}`, show "Checking…". On `pake-confirm`:
  `confirm(mac)` (an error: a fake hub; close, count a failure, never send the identity), then
  `pair {v, device, profile, firmware, key, sig}` with `sign::sign(seed, Mode::Pair, hub_id, &h)`.
  On `pake-fail`: "Pairing failed", count it, wait 10 s, new connection, new code; after three
  in a row stop and wait for a press. On `paired {name}`: store `h0_id`, `h0_key`, `h0_name` in
  NVS, close, reconnect with `NK`. An `NK` connect that gets no frame 2 after the socket opened:
  "Can't verify the hub" (keep retrying, never unpin). `not-paired` over a verified `NK` link:
  forget the hub and look again. Spike #110 measured the PAKE at 87 ms and 8.8 KB of stack for
  the whole session on the link thread.

## Pairing on the hub (#125)

- `packages/hub/src/pairing.ts` is the core (the window, one session, the limits), with a flow
  seam (`PairingFlow`: the CLI's typed code now, `pair-api.ts`) and a transport seam
  (`PairingChannel`: `secure-link.ts` runs `NX` and hands the encrypted channel over). The PAKE
  is `HubPake` from this crate; the code never leaves the core's one attempt.
- `serve --dev` keeps the development path: `GET /link-key` (the key, for the lab's dev flow)
  and unpaired keys on loopback. Without it the simulator pairs.
