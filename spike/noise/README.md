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
