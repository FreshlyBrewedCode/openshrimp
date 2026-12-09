# Spike #83: Noise on the C6, measured against TLS

Never merges. The verdict and every number are on issue #83.

- `link/`: the shared Rust crate on `snow` 0.10.3 (the handshakes, ADR 0010's code and commitment, a
  benchmark), used by the firmware (path dependency) and by `wasm/`.
- `wasm/`: the same as WebAssembly (wasm-bindgen 0.2.130) for Bun and the browser.
- `crates/shrimp-firmware/src/spike.rs`: the serial commands `noise-bench [n]` and
  `noise-listen <port> [count]` (feature `tls` adds the esp-tls client run; `bench`, on by
  default, the benchmarks and BLAKE2s).
- `bench.ts` (Bun), `browser.ts` (writes a self-contained page for headless Chromium), `peer.ts`
  (the hub's side over the LAN, WebAssembly in Bun), `tls_peer.py` (the TLS server side),
  `py_peer.py` (interop with the independent `noiseprotocol` package).

The firewall in front of the hub's machine admits the board only on the hub's port, so the
peers connect to the board (`noise-listen`); the Noise roles are unchanged (the board initiates).

```sh
# repo root, root dev shell
(cd spike/noise && cargo build --release -p noise-spike-wasm --target wasm32-unknown-unknown \
  && wasm-bindgen --target web --out-dir pkg target/wasm32-unknown-unknown/release/noise_spike_wasm.wasm)
bun spike/noise/bench.ts
bun spike/noise/browser.ts   # then chromium --headless --enable-logging=stderr file://…/out/browser.html
# firmware (its own shell): SPIKE_TLS_CA=<self-signed P-256 cert.pem> for --features tls
./with-env.sh cargo build --release --features tls && ./with-env.sh ./flash.sh $PORT 25
./with-env.sh ./flash.sh --send "noise-bench 20" $PORT 150
./with-env.sh ./flash.sh --send "noise-listen 7971 43" $PORT 150 &
bun spike/noise/peer.ts <board> 7971 3 20 && python3 spike/noise/tls_peer.py <board> 7971 20 cert.pem key.pem
```

## Spike #110: the typed code (SPAKE2 or CPace inside NX)

The verdict and the numbers are on issue #110. ADR 0010 section 3's exchange: NX, then the PAKE
inside the channel with identities and macs bound to `h`, the device's identity only after the
hub's mac.

- `link/src/pair.rs`: both sides, sans-IO (`Hub`, `device_reply`, `Device::check`,
  `pair_message`, `verify_pair`), the device's whole session over a stream (`device_session`,
  used by the board and by `link/examples/device.rs`, the board's stand-in on the host), and a
  benchmark. SPAKE2 is `spake2 =0.4.0`, CPace `pake-cpace =0.1.7`.
- `link/tests/pair.rs`: the right code pairs, a wrong code fails before the identity, a rogue
  hub's confirmation is refused, two hashes (a man in the middle) do not match, the SPAKE2
  vector (`vectors.json`, `VECTORS_WRITE=1` rewrites it).
- `py_pair.py`: python-spake2 + noiseprotocol as the hub (`vectors` checks the vector byte for
  byte; `hub` pairs with the device over TCP).
- `pair_peer.ts`: the hub as WebAssembly under Bun (`local`: in-process; else over TCP).
- `crates/shrimp-firmware/src/spike.rs`: `pake-bench [n] [stack KB]` and
  `pake-listen <port> <count> <code>` (features `pake-spake2`, `pake-cpace`).

```sh
(cd spike/noise && cargo test --release -p noise-spike-link)
bun spike/noise/pair_peer.ts local
python3 spike/noise/py_pair.py vectors spike/noise/vectors.json    # with spake2, noiseprotocol, cryptography
# the board (firmware shell): pake-bench, then pake-listen; the peers connect to it
./with-env.sh ./flash.sh --send "pake-bench 20" $PORT 60
./with-env.sh ./flash.sh --send "pake-listen 7971 12 <code>" $PORT 120 &
bun spike/noise/pair_peer.ts <board> 7971 <code> 3 3 1 && python3 spike/noise/py_pair.py hub <board> 7971 <code> 2
```
