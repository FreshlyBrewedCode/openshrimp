// Try the phone app by hand on a real hub (docs/agents/app.md, "Try it on a real hub"): a hub in
// this process with a simulator paired as the shrimp, a scripted brain (no model) and two
// connections, the app served under /app/, and the enrolment window open with its QR code.
//
//   export OPENSHRIMP_CONFIG_DIR=$(mktemp -d) OPENSHRIMP_DATA_DIR=$(mktemp -d) OPENSHRIMP_STATE_DIR=$(mktemp -d)
//   nix develop -c bun run app:build
//   nix develop -c bun packages/app/scripts/try-hub.ts [--port 7976] [--shrimp paired|waiting|none]
//                                                       [--allow-host <name> --public-url https://<name>]
//
// Then type a command and Enter: `ask` (the brain asks to run a tool), `phone` (a new enrolment
// window), `pair` (a simulator that asks to pair: its six digits and its QR code), `drop` (the
// phone's link drops; it reconnects), `remove <name>` (as `openshrimp device remove`), `quit`.
// The dirs: the three OPENSHRIMP_* variables when set (they must be throwaway), else new temp
// folders removed at the end. Never the real ones.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { terminalQr } from "@openshrimp/hub";
import { startKit } from "./hub-kit.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "7976" },
    shrimp: { type: "string", default: "paired" },
    "allow-host": { type: "string", multiple: true },
    "public-url": { type: "string" },
  },
});
const shrimp = values.shrimp as "paired" | "waiting" | "none";
const appDir = join(import.meta.dir, "..", "dist");
if (!existsSync(join(appDir, "index.html"))) {
  console.error("The app is not built: nix develop -c bun run app:build");
  process.exit(1);
}
const env = process.env;
const dirs =
  env.OPENSHRIMP_CONFIG_DIR && env.OPENSHRIMP_DATA_DIR && env.OPENSHRIMP_STATE_DIR
    ? {
        config: env.OPENSHRIMP_CONFIG_DIR,
        data: env.OPENSHRIMP_DATA_DIR,
        state: env.OPENSHRIMP_STATE_DIR,
      }
    : undefined;

const quiet = new Set([
  "pairing:",
  "Pairing is open",
  "  A shrimp",
  "A shrimp is asking",
  "Checking",
]);
const kit = await startKit({
  port: Number(values.port),
  shrimp,
  appDir,
  ...(values["allow-host"] ? { allowHosts: values["allow-host"] } : {}),
  ...(values["public-url"] ? { publicUrl: values["public-url"] } : {}),
  ...(dirs ? { dirs } : {}),
  log: (l) => {
    if (![...quiet].some((q) => l.startsWith(q))) console.log(`  hub: ${l}`);
  },
});

const enrol = async () => {
  const w = await kit.phone({
    qr: true,
    name: `phone-${Date.now().toString(36).slice(-3)}`,
    out: (l) => console.log(l),
  });
  void w.done.then((code) =>
    console.log(code === 0 ? "The phone is added." : "The enrolment window closed."),
  );
};

console.log(`
OpenShrimp hub for trying the app (${kit.origin}, dirs: ${dirs ? "from OPENSHRIMP_*" : "temp, removed at quit"})
  The app:  ${kit.origin}/app/   (a browser on this computer: loopback counts as secure)
  The shrimp: ${kit.sim ? (shrimp === "paired" ? "a simulator paired as desk" : "a simulator that asks to pair") : "none (the app opens on its first run)"}
  Connections: mail (signs in at a fake provider on this computer), calendar (four tools)
`);
await enrol();
console.log(`
Commands: ask | phone | pair | drop | remove <name> | quit`);

for await (const line of console) {
  const [cmd, arg] = line.trim().split(/\s+/);
  if (cmd === "ask") {
    kit.ask();
    console.log(
      "The brain asks to run calendar_create_event (an orange ask on the phone and the shrimp).",
    );
  } else if (cmd === "phone") await enrol();
  else if (cmd === "pair") {
    const sim = kit.waitingShrimp();
    for (let i = 0; i < 200 && sim.getState().pairing?.step !== "code"; i++) await Bun.sleep(50);
    console.log("A simulator asks to pair. In the app: Shrimps, Pair. It shows:");
    let last = "";
    const show = () => {
      const p = sim.getState().pairing;
      if (p?.step !== "code" || p.code === last) return;
      last = p.code;
      for (const l of terminalQr(p.address)) console.log(`  ${l}`);
      console.log(`  six digits: ${p.code}`);
    };
    show();
    const t = setInterval(show, 300);
    setTimeout(() => clearInterval(t), 5 * 60_000);
  } else if (cmd === "drop") {
    kit.serving.owner.disconnectAll();
    console.log("Dropped the phone's link; it comes back by itself.");
  } else if (cmd === "remove" && arg) {
    console.log(kit.store.remove(arg) ? `Removed ${arg}.` : `No device named ${arg}.`);
  } else if (cmd === "quit" || cmd === "exit") break;
  else if (cmd) console.log("Commands: ask | phone | pair | drop | remove <name> | quit");
}
await kit.stop();
process.exit(0);
