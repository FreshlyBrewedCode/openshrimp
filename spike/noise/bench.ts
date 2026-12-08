// Spike #83: the snow handshakes as WebAssembly under Bun. bun spike/noise/bench.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import init, * as noise from "./pkg/noise_spike_wasm.js";

const wasm = readFileSync(join(import.meta.dir, "pkg/noise_spike_wasm_bg.wasm"));
let t = performance.now();
await init({ module_or_path: wasm });
console.log(`init_ms=${(performance.now() - t).toFixed(2)} wasm_bytes=${wasm.length}`);
noise.bench(3); // warm-up
console.log(noise.bench(50));

// The pairing exchange from ADR 0010 in one process: NX, commit, nonces, the code on both sides.
const name = "Noise_NX_25519_ChaChaPoly_SHA256";
const kp = noise.keypair(name);
const hub = noise.Peer.responder(name, kp.slice(0, 32));
const dev = noise.Peer.initiator(name, new Uint8Array());
t = performance.now();
hub.read(dev.write(new Uint8Array()));
dev.read(hub.write(new TextEncoder().encode('{"hub":"spike"}')));
console.log(`nx_both_roles_ms=${(performance.now() - t).toFixed(2)}`);
const nh = crypto.getRandomValues(new Uint8Array(16));
const nd = crypto.getRandomValues(new Uint8Array(16));
const c = dev.read(hub.write(noise.commit(hub.hash(), nh)));
hub.read(dev.write(nd));
const nhSeen = dev.read(hub.write(nh));
const okCommit = Buffer.from(noise.commit(dev.hash(), nhSeen)).equals(Buffer.from(c));
const codes = [noise.code(dev.hash(), nd, nhSeen), noise.code(hub.hash(), nd, nh)];
console.log(
  `commit_ok=${okCommit} code_device=${codes[0]} code_hub=${codes[1]} agree=${codes[0] === codes[1]}`,
);
