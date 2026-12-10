import { createInterface } from "node:readline";
import { fromBase64url, toBase64url } from "@openshrimp/protocol";
import { fingerprint, type DeviceDirectory } from "./device-auth.ts";
import { Hub, systemClock } from "./hub.ts";
import { memoryLinkKey } from "./link-key.ts";
import { Pairing, type NewDevice, type PairingFlow, type PairingSecret } from "./pairing.ts";
import { HubLinkSession } from "./secure-link.ts";

/**
 * The hub's real link and pairing core behind stdin and stdout, for a device written elsewhere:
 * the firmware core's cross test (`crates/shrimp-core/tests/pair_with_hub.rs`) runs its Rust
 * sessions against it. The transport is in memory (lines of JSON over a pipe, binary frames as
 * base64url); everything behind it is the hub's own: `HubLinkSession` (secure-link.ts),
 * `Pairing` (pairing.ts) and `Hub` (hub.ts).
 *
 * In (one JSON object per line):
 *   {"open": true}                 a device opened `/device?v=3`
 *   {"frame": b64}                 a binary frame from the device
 *   {"close": true}                the device closed the socket
 *   {"add": {name, key}}           a device paired by hand (`device add`), as before pairing
 *   {"window": true}               open a pairing window (`device pair`)
 *   {"code": "123456"}             the person types the code
 * Out:
 *   {"ready": {hubId, hubKey}}     at start
 *   {"frame": b64}                 a binary frame from the hub
 *   {"closed": true}               the hub closed the socket
 *   {"event": kind, ...}           what the CLI would show (the flow's reports)
 *   {"log": line}                  the hub's log
 */

const out = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);

const paired = new Map<string, string>();
const hubId = new Uint8Array(16).map((_, i) => i + 1);
const directory: DeviceDirectory = {
  hubId,
  lookup: (key) => {
    const name = paired.get(key);
    return name ? { name, key, fingerprint: fingerprint(key) } : null;
  },
};
const log = (line: string) => out({ log: line });
const hub = new Hub({ devices: directory, log, signInFailDelayMs: 10 });
const key = memoryLinkKey();
const pairing = new Pairing({ hubId, lookup: directory.lookup, clock: systemClock, log });

/** The CLI flow's stand-in: the code comes from stdin; the name is kept for a known key. */
class PipeFlow implements PairingFlow {
  code: ((s: PairingSecret) => void) | null = null;
  secret(): Promise<PairingSecret> {
    return new Promise((r) => (this.code = r));
  }
  name(d: NewDevice): Promise<string> {
    const name = paired.get(d.key) ?? "shrimp";
    paired.set(d.key, name);
    return Promise.resolve(name);
  }
  report(e: { kind: string }) {
    out({ event: e.kind, ...e });
  }
}
const flow = new PipeFlow();

let session = null as HubLinkSession | null;
const open = () => {
  session?.closed();
  const s: HubLinkSession = new HubLinkSession({
    hub,
    key,
    hubId,
    name: "Test hub",
    clock: systemClock,
    refusal: log,
    pairing,
    socket: {
      sendBinary: (bytes) => out({ frame: toBase64url(bytes) }),
      close: () => {
        if (session === s) session = null;
        s.closed();
        out({ closed: true });
      },
      remote: "127.0.0.1",
      lan: true,
    },
  });
  session = s;
};

out({ ready: { hubId: toBase64url(hubId), hubKey: toBase64url(key.public) } });

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line) as {
    open?: boolean;
    frame?: string;
    close?: boolean;
    add?: { name: string; key: string };
    window?: boolean;
    code?: string;
  };
  if (m.open) open();
  else if (m.frame !== undefined) session?.receive(fromBase64url(m.frame)!);
  else if (m.close) {
    session?.closed();
    session = null;
  } else if (m.add) paired.set(m.add.key, m.add.name);
  else if (m.window) pairing.open(flow);
  else if (m.code !== undefined) flow.code?.({ via: "code", digits: m.code });
}
