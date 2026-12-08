// Spike #83: writes out/browser.html, one self-contained page (wasm inlined) that runs the same
// benchmark in a browser and logs it to the console. bun spike/noise/browser.ts, then
// env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium -c chromium --headless --enable-logging=stderr file://…/out/browser.html
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = import.meta.dir;
const glue = readFileSync(join(dir, "pkg/noise_spike_wasm.js"), "utf8");
const wasm = readFileSync(join(dir, "pkg/noise_spike_wasm_bg.wasm")).toString("base64");
const page = `<!doctype html><meta charset="utf-8"><title>noise spike</title><pre id="out">running</pre>
<script type="module">
const glue = ${JSON.stringify(glue)};
const url = URL.createObjectURL(new Blob([glue], { type: "text/javascript" }));
const noise = await import(url);
const bytes = Uint8Array.from(atob("${wasm}"), (c) => c.charCodeAt(0));
let t = performance.now();
await noise.default({ module_or_path: bytes });
const lines = ["NOISE|init_ms=" + (performance.now() - t).toFixed(2) + "|ua=" + navigator.userAgent];
noise.bench(3);
for (const l of noise.bench(50).split("\\n")) lines.push("NOISE|" + l);
const name = "Noise_NX_25519_ChaChaPoly_SHA256";
const kp = noise.keypair(name);
const hub = noise.Peer.responder(name, kp.slice(0, 32));
const dev = noise.Peer.initiator(name, new Uint8Array());
hub.read(dev.write(new Uint8Array()));
dev.read(hub.write(new Uint8Array()));
const nd = crypto.getRandomValues(new Uint8Array(16)), nh = crypto.getRandomValues(new Uint8Array(16));
lines.push("NOISE|code_device=" + noise.code(dev.hash(), nd, nh) + "|code_hub=" + noise.code(hub.hash(), nd, nh));
for (const l of lines) console.log(l);
document.getElementById("out").textContent = lines.join("\\n");
console.log("NOISE|done");
</script>`;
mkdirSync(join(dir, "out"), { recursive: true });
writeFileSync(join(dir, "out/browser.html"), page);
console.log(join(dir, "out/browser.html"));
