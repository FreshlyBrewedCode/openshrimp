// Spike #110: the hub's side of ADR 0010's pairing (NX, then SPAKE2 or CPace inside the channel,
// both confirmations, `pair`, `paired`) as WebAssembly under Bun. The device listens (the TCP
// direction is reversed, as in spike #83); the first byte picks the PAKE (`S` SPAKE2, `K` CPace).
//   bun spike/noise/pair_peer.ts local                                 in-process pairing + bench
//   bun spike/noise/pair_peer.ts <device> <port> <code> <spake2 n> <cpace n> [wrong n]
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import init, * as w from "./pkg/noise_spike_wasm.js";

await init({ module_or_path: readFileSync(join(import.meta.dir, "pkg/noise_spike_wasm_bg.wasm")) });
const NX = "Noise_NX_25519_ChaChaPoly_SHA256";
const kp = w.keypair(NX);
const priv = kp.slice(0, 32);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const med = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;

if (process.argv[2] === "local") {
  // The whole flow in one process: a wasm hub and a wasm device over real NX transports.
  for (const pake of ["spake2", "cpace"]) {
    for (const [shown, typed] of [
      ["481516", "481516"],
      ["481516", "481517"],
    ]) {
      const dev = w.Peer.initiator(NX, new Uint8Array());
      const hub = w.Peer.responder(NX, priv);
      hub.read(dev.write(new Uint8Array()));
      dev.read(hub.write(new TextEncoder().encode('{"hub":"bun"}')));
      const h = hub.hash();
      if (hex(h) !== hex(dev.hash())) throw new Error("h differs");
      const hp = new w.HubPair(pake, typed, h);
      const dp = new w.DevicePair(pake, shown, dev.hash(), dev.read(hub.write(hp.start())));
      const reply = hub.read(dev.write(dp.reply()));
      let confirm: Uint8Array;
      try {
        confirm = hp.finish(reply);
      } catch (e) {
        confirm = new Uint8Array([0x78]); // 'x'
      }
      let identity = "not sent";
      try {
        dp.check(dev.read(hub.write(confirm)));
        const pm = hub.read(dev.write(w.pair_message(new Uint8Array(32).fill(7), dev.hash())));
        identity = `sent, verified ${hex(w.verify_pair(pm, h)).slice(0, 8)}…`;
      } catch (e) {
        identity += ` (${(e as Error).message})`;
      }
      console.log(`local ${pake}: shown ${shown} typed ${typed}: identity ${identity}`);
    }
  }
  console.log(w.pake_bench(20));
  process.exit(0);
}

const [host, port, code, nS, nK, nWrong] = [
  process.argv[2],
  +process.argv[3],
  process.argv[4],
  +(process.argv[5] ?? 1),
  +(process.argv[6] ?? 1),
  +(process.argv[7] ?? 1),
];

async function open(mode: string) {
  const sock = connect({ host, port, noDelay: true });
  await new Promise<void>((ok, bad) => (sock.once("connect", ok), sock.once("error", bad)));
  let buf = Buffer.alloc(0);
  let closed = false;
  const waiters: ((b: Buffer | null) => void)[] = [];
  const frames: Buffer[] = [];
  sock.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2 && buf.length >= 2 + buf.readUInt16BE(0)) {
      const f = buf.subarray(2, 2 + buf.readUInt16BE(0));
      buf = buf.subarray(2 + f.length);
      const wt = waiters.shift();
      if (wt) wt(f);
      else frames.push(f);
    }
  });
  sock.on("close", () => {
    closed = true;
    for (const wt of waiters.splice(0)) wt(null);
  });
  sock.write(mode);
  return {
    recv: () =>
      new Promise<Buffer | null>((ok) =>
        frames.length ? ok(frames.shift()!) : closed ? ok(null) : waiters.push(ok),
      ),
    send: (p: Uint8Array) => {
      const h = Buffer.alloc(2);
      h.writeUInt16BE(p.length);
      sock.write(Buffer.concat([h, p]));
    },
    close: () => sock.end(),
  };
}

const hubWork: Record<string, number[]> = { spake2: [], cpace: [] };
async function pairOnce(pake: string, typed: string) {
  const c = await open(pake === "spake2" ? "S" : "K");
  const hub = w.Peer.responder(NX, priv);
  hub.read((await c.recv())!);
  c.send(hub.write(new TextEncoder().encode('{"hub":"bun"}')));
  const h = hub.hash();
  let t = performance.now();
  const hp = new w.HubPair(pake, typed, h);
  const start = hp.start();
  let work = performance.now() - t;
  c.send(hub.write(start));
  const reply = hub.read((await c.recv())!);
  t = performance.now();
  let confirm: Uint8Array;
  let ok = true;
  try {
    confirm = hp.finish(reply);
  } catch {
    confirm = new Uint8Array([0x78]);
    ok = false;
  }
  work += performance.now() - t;
  hubWork[pake].push(work);
  c.send(hub.write(confirm));
  const next = await c.recv();
  if (!ok) {
    console.log(
      `${pake} typed ${typed}: device mac wrong -> fail sent; device then sent ${next ? "a frame (WRONG)" : "nothing and closed"}`,
    );
    c.close();
    return;
  }
  const key = w.verify_pair(hub.read(next!), h);
  c.send(hub.write(new Uint8Array([0x64, ...new TextEncoder().encode("bun-desk")])));
  c.close();
  console.log(`${pake} typed ${typed}: macs match; pair signature over h verified, device key ${hex(key).slice(0, 8)}…; hub work ${work.toFixed(2)} ms`);
}

const wrong = String((+code + 1) % 1_000_000).padStart(6, "0");
for (let i = 0; i < nS; i++) await pairOnce("spake2", code), await Bun.sleep(100);
for (let i = 0; i < nK; i++) await pairOnce("cpace", code), await Bun.sleep(100);
for (let i = 0; i < nWrong; i++) {
  await pairOnce("spake2", wrong), await Bun.sleep(100);
  await pairOnce("cpace", wrong), await Bun.sleep(100);
}
console.log(
  `hub work ms (wasm in Bun), median: spake2 ${med(hubWork.spake2).toFixed(2)} (n=${hubWork.spake2.length}), cpace ${med(hubWork.cpace).toFixed(2)} (n=${hubWork.cpace.length}); hub key ${hex(kp.slice(32)).slice(0, 8)}…`,
);
