// Spike #83: the hub's side over the LAN, as WebAssembly under Bun. The firewall in front of the
// hub's machine admits the board only on the hub's own port, so this peer connects to the
// board's `noise-listen` (TCP direction reversed; the Noise roles are not: the board initiates).
//   bun spike/noise/peer.ts <board address> <port> <pairs> <connects>
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import init, * as noise from "./pkg/noise_spike_wasm.js";

await init({ module_or_path: readFileSync(join(import.meta.dir, "pkg/noise_spike_wasm_bg.wasm")) });
const [host, port, pairs, connects] = [
  process.argv[2],
  +process.argv[3],
  +(process.argv[4] ?? 1),
  +(process.argv[5] ?? 20),
];
const NX = "Noise_NX_25519_ChaChaPoly_SHA256";
const NK = "Noise_NK_25519_ChaChaPoly_SHA256";
const kp = noise.keypair(NX); // the hub's static key (X25519)
const priv = kp.slice(0, 32);

/** A TCP connection with u16-length frames. */
async function open(mode: string) {
  const sock = connect({ host, port, noDelay: true });
  await new Promise<void>((ok, bad) => (sock.once("connect", ok), sock.once("error", bad)));
  let buf = Buffer.alloc(0);
  const waiters: ((b: Buffer) => void)[] = [];
  const frames: Buffer[] = [];
  sock.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2 && buf.length >= 2 + buf.readUInt16BE(0)) {
      const f = buf.subarray(2, 2 + buf.readUInt16BE(0));
      buf = buf.subarray(2 + f.length);
      const w = waiters.shift();
      if (w) w(f);
      else frames.push(f);
    }
  });
  sock.write(mode);
  return {
    recv: () =>
      new Promise<Buffer>((ok) => (frames.length ? ok(frames.shift()!) : waiters.push(ok))),
    send: (p: Uint8Array) => {
      const h = Buffer.alloc(2);
      h.writeUInt16BE(p.length);
      sock.write(Buffer.concat([h, p]));
    },
    close: () => sock.end(),
  };
}

const hubWork: Record<string, number[]> = { NX: [], NK: [] };
async function shake(c: Awaited<ReturnType<typeof open>>, name: string, tag: string) {
  const hub = noise.Peer.responder(name, priv);
  const m1 = await c.recv();
  const t = performance.now();
  hub.read(m1);
  const m2 = hub.write(new TextEncoder().encode('{"hub":"spike"}'));
  hubWork[tag].push(performance.now() - t);
  c.send(m2);
  return hub;
}
async function echo(c: Awaited<ReturnType<typeof open>>, hub: noise.Peer) {
  for (let i = 0; i < 2; i++) c.send(hub.write(hub.read(await c.recv())));
}

let agree = 0;
for (let i = 0; i < pairs; i++) {
  const c = await open("P");
  const hub = await shake(c, NX, "NX");
  hub.read(await c.recv()); // pair {key, sig} stand-in
  const nh = crypto.getRandomValues(new Uint8Array(16));
  c.send(hub.write(noise.commit(hub.hash(), nh)));
  const nd = hub.read(await c.recv());
  c.send(hub.write(nh));
  const mine = String(noise.code(hub.hash(), nd, nh)).padStart(6, "0");
  const theirs = new TextDecoder().decode(hub.read(await c.recv()));
  console.log(`pair ${i}: code hub=${mine} device=${theirs} agree=${mine === theirs}`);
  if (mine === theirs) agree++;
  await echo(c, hub);
  c.close();
  await Bun.sleep(100);
}
const boardKey = Buffer.from(kp.slice(32)).toString("hex").slice(0, 8);
for (let i = 0; i < connects; i++) {
  const c = await open("C");
  const hub = await shake(c, NK, "NK");
  await echo(c, hub);
  c.close();
  await Bun.sleep(100);
}
const med = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;
console.log(`codes agree ${agree}/${pairs}; hub key ${boardKey}…`);
console.log(
  `hub-side work ms (wasm in Bun): NX median ${med(hubWork.NX).toFixed(3)} n=${hubWork.NX.length}, NK median ${med(hubWork.NK).toFixed(3)} n=${hubWork.NK.length}`,
);
