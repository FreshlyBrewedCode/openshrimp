import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { networkInterfaces } from "node:os";
import { findPorts, openSerial, SerialError, type LinePort, type PortCandidate } from "./serial.ts";

/**
 * `openshrimp device setup` (ADR 0010 section 4): gives a shrimp on the USB cable its Wi-Fi and
 * the hub's address, waits until it has joined and reached the hub, then pairs it (`device
 * pair`). The firmware's side and the line format are `shrimp_core::setup`.
 *
 * The serial lines (one per line; the device answers `SETUP|…` on stdout, between its log):
 *
 *   setup-status                       → SETUP|status|state=…|ssid=<hex>|pass=set|open|none|hub=<url>|…
 *   wifi-scan                          → SETUP|ap|ssid=<hex>|rssi=-48|auth=password|open …, SETUP|scan|done|n=<k>
 *   setup ssid=<hex> pass=<hex> hub=<hex> crc=<crc32 of what comes before " crc=">
 *                                      → SETUP|accepted|trying, then SETUP|joined (kept) or
 *                                        SETUP|fail|wrong-password|no-network|timeout|reason=<n> and
 *                                        SETUP|kept|old|none; after a join SETUP|hub|reached once
 *                                        the hub answers
 *   setup hub=<hex> crc=…              → SETUP|saved|hub (the hub's address alone, kept at once)
 *   setup-clear                        → SETUP|cleared
 *   wifi-list                          → SETUP|net|ssid=<hex>|pass=set|open|current=yes|no …, SETUP|nets|n=<k>|max=<k>
 *   wifi-forget ssid=<hex> crc=…       → SETUP|forgot|left=<k>
 *   anything refused                   → SETUP|error|<code>
 *
 * **The password** goes from a hidden prompt (or `--wifi-password-file`) into one write to the
 * tty: never an argument, an environment variable, a log line or an error message. The device
 * neither echoes nor logs the line. The USB cable is physical access to the device: the owner
 * at the cable (ADR 0010), so nothing else protects it.
 */

type Out = (line: string) => void;

export interface Status {
  state: string;
  ssid: string;
  pass: string;
  hub: string;
  source: string;
  baked: string;
  wifi: string;
  link: string;
  paired: boolean;
  last: string;
  /** How many networks it keeps; null: firmware that keeps one only. */
  saved: number | null;
}

export interface Network {
  ssid: string;
  rssi: number;
  open: boolean;
}

export interface SetupOptions {
  /** The serial port (`--serial`, or `--port` with a path); else found on USB. */
  serial?: string;
  /** `--wifi-ssid`: skip the question. */
  ssid?: string;
  /** `--wifi-password-file`: the password from a file (its trailing newline dropped). */
  passwordFile?: string;
  /** `--hub <host:port>`: the address the shrimp connects to, else the running hub's `--lan`. */
  hub?: string;
  /** `--keep-wifi`: change the hub's address only. */
  keepWifi?: boolean;
  /** `--no-pair`: stop once the shrimp reached the hub. */
  noPair?: boolean;
  /** `--status`: print what the shrimp has, change nothing. */
  statusOnly?: boolean;
  /** The running hub's LAN listener (`ws://host:port/device`), or null (no hub, or no `--lan`). */
  hubLan: () => Promise<string | null>;
  ask: (question: string) => Promise<string | null>;
  /** A question whose answer is not shown (the password). */
  askSecret: (question: string) => Promise<string | null>;
  /** `device pair`, once the shrimp reached the hub. */
  pair: () => Promise<number>;
  out?: Out;
  err?: Out;
  /** For tests: the ports, the opener, this machine's LAN addresses, the waits (ms). */
  findPorts?: () => PortCandidate[];
  open?: (path: string) => LinePort;
  lanAddresses?: () => string[];
  waits?: Partial<typeof WAITS>;
}

const WAITS = {
  /** An answer to `setup-status` (sent twice before giving up). */
  status: 3000,
  /** A scan (the device's takes about 2.5 s; longer while it was busy joining). */
  scan: 15_000,
  /** `accepted` after `setup`. */
  accept: 5000,
  /** The trial (the device's own limit is 30 s; this waits a little longer). */
  join: 40_000,
  /** The hub reached after the join (Wi-Fi's DHCP, then the connect and its backoff). */
  hub: 25_000,
};

// ---------------------------------------------------------------------------------------------
// The line format

const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");
const unhex = (h: string) => Buffer.from(h, "hex").toString("utf8");

/** CRC-32 (IEEE, as zlib), as the firmware's `shrimp_core::preview::crc32`. */
export function crc32(data: Uint8Array): number {
  let c = ~0 >>> 0;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

/** The `setup` line: the network and its password, the hub's address, or both. */
export function setupLine(o: { wifi?: { ssid: string; pass: string }; hub?: string }): string {
  let body = "setup";
  if (o.wifi) body += ` ssid=${hex(o.wifi.ssid)} pass=${hex(o.wifi.pass)}`;
  if (o.hub !== undefined) body += ` hub=${hex(o.hub)}`;
  return withCrc(body);
}

/** The `wifi-forget` line. */
export const forgetLine = (ssid: string): string => withCrc(`wifi-forget ssid=${hex(ssid)}`);

const withCrc = (body: string): string =>
  `${body} crc=${crc32(Buffer.from(body, "utf8")).toString(16).padStart(8, "0")}`;

/** A device reply in a line (a log line may run into it): its fields after `SETUP`. */
export function reply(line: string): string[] | null {
  const m = /SETUP((?:\|[!-~]*)+)/.exec(line);
  return m ? m[1]!.slice(1).split("|") : null;
}

const fieldsOf = (parts: string[]): Record<string, string> =>
  Object.fromEntries(
    parts
      .filter((p) => p.includes("="))
      .map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]),
  );

export function parseStatus(parts: string[]): Status {
  const f = fieldsOf(parts);
  return {
    state: f.state ?? "?",
    ssid: f.ssid ? unhex(f.ssid) : "",
    pass: f.pass ?? "?",
    hub: f.hub ?? "",
    source: f.source ?? "?",
    baked: f.baked ?? "?",
    wifi: f.wifi ?? "?",
    link: f.link ?? "?",
    paired: f.paired === "yes",
    last: f.last ?? "none",
    saved: f.saved === undefined ? null : Number(f.saved),
  };
}

/** The values the firmware takes (`shrimp_core::setup::check_*`), checked before sending. */
export function checkSsid(s: string): string | null {
  const n = Buffer.byteLength(s, "utf8");
  if (n === 0) return "The Wi-Fi name is empty.";
  if (n > 32) return "A Wi-Fi name is at most 32 bytes.";
  if (s.includes("\0")) return "The Wi-Fi name has a NUL character.";
  return null;
}

export function checkPassword(p: string): string | null {
  if (p.length === 0) return null;
  if (p.length === 64)
    return /^[0-9a-fA-F]{64}$/.test(p)
      ? null
      : "64 characters must be hex digits (the key itself).";
  if (p.length < 8 || p.length > 63)
    return "A Wi-Fi password is 8 to 63 characters (or none for an open network).";
  if (!/^[\x20-\x7e]*$/.test(p))
    return "The password has characters Wi-Fi does not take (only printable ASCII).";
  return null;
}

/**
 * The address the shrimp connects to, from `host:port`, `[v6]:port` or a whole `ws://` URL;
 * null if it is not one. A wildcard host (the hub's `--lan 0.0.0.0:7979`) is replaced by the
 * first of `lan` (this machine's addresses).
 */
export function hubUrl(addr: string, lan: string[] = []): string | null {
  const a = addr.trim();
  let url: URL;
  try {
    url = new URL(a.includes("://") ? a : `ws://${a}`);
  } catch {
    return null;
  }
  if (url.protocol !== "ws:" || !url.hostname || url.username || url.password) return null;
  let host = url.hostname;
  if (host === "0.0.0.0" || host === "[::]") {
    if (!lan[0]) return null;
    host = lan[0];
  }
  const port = url.port ? `:${url.port}` : "";
  const path = url.pathname === "/" ? "/device" : url.pathname;
  const out = `ws://${host}${port}${path}${url.search}`;
  return /^ws:\/\/[!-~]+$/.test(out) && !out.includes("|") && out.length <= 128 ? out : null;
}

/** `host:port` for showing a `ws://host:port/device` URL. */
export const shortHub = (url: string): string =>
  url.replace(/^ws:\/\//, "").replace(/\/device$/, "");

/** This machine's IPv4 LAN addresses (not loopback). */
export function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i!.address);
}

/**
 * The running hub's LAN listener (`ws://host:port/device`), asked over loopback with the hub's
 * local key (as `device pair` does); else `OPENSHRIMP_LAN` (the same setting `serve` reads);
 * else null.
 */
export async function runningHubLan(
  port: number,
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): Promise<string | null> {
  const keyFile = join(dataDir, "brain", "say.key");
  if (existsSync(keyFile)) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/pair/hub`, {
        headers: { Authorization: `Bearer ${readFileSync(keyFile, "utf8").trim()}` },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const b = (await res.json()) as { lanUrl?: string | null };
        if (b.lanUrl) return b.lanUrl;
      }
    } catch {}
  }
  const lan = env.OPENSHRIMP_LAN?.trim();
  if (!lan) return null;
  const withPort = /:\d+$/.test(lan) ? lan : `${lan}:${port}`;
  return `ws://${withPort}/device`;
}

// ---------------------------------------------------------------------------------------------
// The command

type CableOptions = Pick<
  SetupOptions,
  "serial" | "ask" | "out" | "err" | "findPorts" | "open" | "waits"
>;

interface Cable {
  path: string;
  port: LinePort;
  command: (line: string) => void;
  /** A reply of one of these kinds (`SETUP|<kind>|…`), the parts after `SETUP`. */
  awaitReply: (kinds: string[], ms: number) => Promise<string[] | null>;
  /** What the shrimp has; null (said why) when nothing on the port answers. */
  status: () => Promise<Status | null>;
}

/** Finds and opens the shrimp's serial port; null (said why) without one. */
async function openCable(o: CableOptions): Promise<Cable | null> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const waits = { ...WAITS, ...o.waits };

  let path = o.serial;
  if (!path) {
    const all = (o.findPorts ?? (() => findPorts()))();
    const esp = all.filter((p) => p.espressif);
    const describe = (p: PortCandidate) =>
      `${p.path}${p.product ? `  (${p.product})` : p.vendorId ? `  (USB ${p.vendorId}:${p.productId ?? "?"})` : ""}`;
    if (esp.length === 1) path = esp[0]!.path;
    else if (esp.length > 1) {
      out("More than one Espressif board is on USB:");
      esp.forEach((p, i) => out(`  ${i + 1}  ${describe(p)}`));
      const a = await o.ask(`Which one is the shrimp? [1-${esp.length}]: `);
      const i = Number(a?.trim() || "1");
      if (!Number.isInteger(i) || i < 1 || i > esp.length) {
        err("No port chosen: name it with --serial <port>.");
        return null;
      }
      path = esp[i - 1]!.path;
    } else if (all.length) {
      err("No Espressif board on USB. Serial ports found:");
      for (const p of all) err(`  ${describe(p)}`);
      err("If one of them is the shrimp, name it: --serial <port>");
      return null;
    } else {
      err(
        "No shrimp found on USB. Plug it in with a data cable (some cables only charge), or name the port: --serial /dev/ttyACM0",
      );
      return null;
    }
  }

  let port: LinePort;
  try {
    port = (o.open ?? ((p: string) => openSerial(p)))(path);
  } catch (e) {
    if (!(e instanceof SerialError)) throw e;
    err(portMessage(e, path));
    return null;
  }

  const awaitReply: Cable["awaitReply"] = async (kinds, ms) => {
    const l = await port.next((line) => {
      const r = reply(line);
      return r !== null && kinds.includes(r[0]!);
    }, ms);
    return l === null ? null : reply(l);
  };
  const command = (line: string) => {
    port.drain();
    // A newline first: it ends whatever half a line was typed on the port before (that line is
    // then refused on its own, never run together with ours).
    port.send("");
    port.send(line);
  };
  const status = async (): Promise<Status | null> => {
    for (let i = 0; i < 2; i++) {
      command("setup-status");
      const r = await awaitReply(["status"], waits.status);
      if (r) return parseStatus(r);
    }
    err(
      port.gone
        ? `The device on ${path} went away (${port.gone}).`
        : `No answer from the device on ${path}. Is it a shrimp? Firmware from before device setup does not answer: flash a newer one (docs/agents/firmware.md).`,
    );
    return null;
  };
  return { path, port, command, awaitReply, status };
}

export interface WifiOptions extends CableOptions {
  /** Forget a network (its name, or null: asked from the list) instead of listing them. */
  forget?: string | null;
}

/** `openshrimp device wifi`: the networks a shrimp on the USB cable has saved, and forgetting one. */
export async function wifiCommand(o: WifiOptions): Promise<number> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const waits = { ...WAITS, ...o.waits };
  const cable = await openCable(o);
  if (!cable) return 1;
  const { port, command, awaitReply } = cable;
  try {
    const now = await cable.status();
    if (!now) return 1;
    if (now.saved === null) {
      err("This shrimp's firmware keeps one Wi-Fi network only: update it to save several.");
      return 1;
    }

    command("wifi-list");
    const nets: { ssid: string; open: boolean; current: boolean }[] = [];
    let max = "?";
    for (;;) {
      const r = await awaitReply(["net", "nets", "error"], waits.accept);
      if (!r) {
        err(`The shrimp did not list its networks (${port.gone ?? "no reply"}). Try again.`);
        return 1;
      }
      const f = fieldsOf(r);
      if (r[0] === "error") {
        err(refusal(r[1] ?? "?"));
        return 1;
      }
      if (r[0] === "nets") {
        if (Number(f.n) !== nets.length) {
          err("The list arrived incomplete. Try again.");
          return 1;
        }
        max = f.max ?? max;
        break;
      }
      nets.push({
        ssid: unhex(f.ssid ?? ""),
        open: f.pass === "open",
        current: f.current === "yes",
      });
    }
    const show = () => {
      out(`Saved Wi-Fi networks (${nets.length} of ${max}):`);
      nets.forEach((n, i) => {
        const notes = [
          n.open ? "open network" : "password set",
          ...(n.current ? [now.wifi === "up" ? "joined" : "joined last"] : []),
        ];
        out(`  ${i + 1}  ${n.ssid}  (${notes.join(", ")})`);
      });
    };
    if (!nets.length) {
      out("No saved Wi-Fi networks: openshrimp device setup");
      return o.forget === undefined ? 0 : 1;
    }
    if (o.forget === undefined) {
      show();
      return 0;
    }

    let name = o.forget;
    if (name === null) {
      show();
      const a = await o.ask(`Which one to forget? [1-${nets.length}]: `);
      name = /^\d+$/.test(a?.trim() ?? "") ? (nets[Number(a) - 1]?.ssid ?? null) : null;
      if (name === null) {
        err("No network chosen: nothing was forgotten.");
        return 1;
      }
    }
    if (!nets.some((n) => n.ssid === name)) {
      err(`The shrimp has no saved network ${quote(name)}.`);
      show();
      return 1;
    }
    command(forgetLine(name));
    const r = await awaitReply(["forgot", "error"], waits.accept);
    if (r?.[0] !== "forgot") {
      err(
        r
          ? refusal(r[1] ?? "?")
          : `The shrimp did not say whether it forgot ${quote(name)} (${port.gone ?? "no reply"}): look with openshrimp device wifi.`,
      );
      return 1;
    }
    out(`Forgot ${quote(name)}.`);
    if (fieldsOf(r).left === "0")
      out(
        "It was the last one: the shrimp waits to be set up again (openshrimp device setup). It stays paired.",
      );
    return 0;
  } finally {
    port.close();
  }
}

export async function setupCommand(o: SetupOptions): Promise<number> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const waits = { ...WAITS, ...o.waits };
  // The chosen network is open (the scan said so): no password to ask.
  let networkOpen = false;

  // 1. The port.
  const cable = await openCable(o);
  if (!cable) return 1;
  const { path, port, command, awaitReply, status } = cable;
  const ask = async (q: string, fallback = ""): Promise<string> => {
    const a = await o.ask(q);
    return a === null ? fallback : a.trim() || fallback;
  };

  try {
    // 2. Is it a shrimp that knows setup?
    const now = await status();
    if (!now) return 1;
    showStatus(now, path, out);
    if (o.statusOnly) return 0;

    // 3. The values.
    let wifi: { ssid: string; pass: string } | undefined;
    if (!o.keepWifi) {
      const ssid = o.ssid ?? (await chooseNetwork(now));
      if (ssid === null) return 1;
      const bad = checkSsid(ssid);
      if (bad) {
        err(bad);
        return 1;
      }
      wifi = { ssid, pass: "" };
    } else if (now.state === "not-set-up") {
      err("This shrimp has no Wi-Fi yet: run device setup without --keep-wifi.");
      return 1;
    }
    const hub = await chooseHub(now);
    if (hub === null) return 1;

    // 4. Send, try, and on a wrong password ask again (typed passwords only).
    const tries = o.passwordFile || !wifi ? 1 : 3;
    for (let t = 1; ; t++) {
      if (wifi) {
        const pass = await password(wifi.ssid);
        if (pass === null) return 1;
        wifi.pass = pass;
      }
      command(setupLine({ ...(wifi ? { wifi } : {}), hub }));
      const ok = await awaitReply(["accepted", "saved", "error"], waits.accept);
      if (!ok) {
        err(
          `The shrimp did not answer the setup (${port.gone ?? "no reply"}). Run device setup again.`,
        );
        return 1;
      }
      if (ok[0] === "error") {
        err(refusal(ok[1] ?? "?"));
        return 1;
      }
      if (!wifi) {
        out(`Hub address saved: ${shortHub(hub)}.`);
        break;
      }
      out(`Joining ${quote(wifi.ssid)}…`);
      const r = await awaitReply(["joined", "fail", "error"], waits.join);
      if (r?.[0] === "error") {
        err(refusal(r[1] ?? "?"));
        return 1;
      }
      if (r?.[0] === "joined") {
        out(`Joined ${quote(wifi.ssid)}.`);
        break;
      }
      const why = r?.[1] ?? "no-answer";
      const kept = await awaitReply(["kept"], 1000);
      const after =
        kept?.[1] === "old"
          ? "It keeps the Wi-Fi it had."
          : kept?.[1] === "none"
            ? "It is still waiting to be set up."
            : "";
      err(`${failure(why, wifi.ssid)} ${after}`.trim());
      if (why !== "wrong-password" || t >= tries) return 1;
    }

    // 5. The hub.
    out("Waiting for the shrimp to reach the hub…");
    const reached = await awaitReply(["hub"], waits.hub);
    if (!reached) {
      err(
        `The shrimp is on Wi-Fi but did not reach the hub at ${shortHub(hub)}. Is the hub running with --lan ${shortHub(hub)}, is that this machine's address on the shrimp's network, and does the firewall let the port in? The Wi-Fi is kept; fix the address with: openshrimp device setup --keep-wifi --hub <address>:<port>`,
      );
      return 1;
    }
    out("The shrimp reached the hub.");

    // 6. Pairing.
    const after = await status();
    if (after?.paired) {
      out(
        "It is paired with a hub already: done. (Pairing with another hub: Forget on the shrimp, then openshrimp device pair.)",
      );
      return 0;
    }
    if (o.noPair) {
      out("Next: openshrimp device pair");
      return 0;
    }
  } finally {
    port.close();
  }
  out("");
  return o.pair();

  // -------------------------------------------------------------------------------------------

  async function chooseNetwork(now: Status): Promise<string | null> {
    out("Looking for Wi-Fi networks (the shrimp's own scan)…");
    command("wifi-scan");
    const seen: Network[] = [];
    const until = Date.now() + waits.scan;
    for (;;) {
      const r = await awaitReply(["ap", "scan"], Math.max(0, until - Date.now()));
      if (!r || r[0] === "scan") break;
      const f = fieldsOf(r);
      if (f.ssid) seen.push({ ssid: unhex(f.ssid), rssi: Number(f.rssi), open: f.auth === "open" });
    }
    if (seen.length) {
      out("Networks the shrimp sees:");
      seen.forEach((n, i) =>
        out(`  ${String(i + 1).padStart(2)}  ${n.ssid}  (${n.rssi} dBm${n.open ? ", open" : ""})`),
      );
    } else out("The shrimp sees no networks (or could not scan now): type the name.");
    const current = now.ssid;
    for (let i = 0; i < 3; i++) {
      const hint = seen.length ? "a number from the list, or the name" : "the name";
      const a = await o.ask(`Wi-Fi name (${hint})${current ? ` [${current}]` : ""}: `);
      if (a === null) return current || null;
      const t = a.trim();
      if (!t && current) return current;
      const n = /^\d+$/.test(t) ? seen[Number(t) - 1] : undefined;
      const name = n ? n.ssid : a.replace(/\r?\n$/, "");
      const bad = checkSsid(name);
      if (!bad) {
        networkOpen = n?.open ?? seen.find((s) => s.ssid === name)?.open ?? false;
        return name;
      }
      out(bad);
    }
    return null;
  }

  async function password(ssid: string): Promise<string | null> {
    if (o.passwordFile) {
      let p: string;
      try {
        p = readFileSync(o.passwordFile, "utf8").replace(/\r?\n$/, "");
      } catch (e) {
        err(`--wifi-password-file: ${(e as NodeJS.ErrnoException).code ?? "not readable"}`);
        return null;
      }
      const bad = checkPassword(p);
      if (bad) {
        err(`--wifi-password-file: ${bad}`);
        return null;
      }
      return p;
    }
    if (networkOpen) {
      out(`${quote(ssid)} is an open network: no password.`);
      return "";
    }
    for (let i = 0; i < 3; i++) {
      const p = await o.askSecret(
        `Password for ${quote(ssid)} (not shown; empty for an open network): `,
      );
      if (p === null) return null;
      const bad = checkPassword(p);
      if (!bad) return p;
      out(bad);
    }
    return null;
  }

  async function chooseHub(now: Status): Promise<string | null> {
    const lan = (o.lanAddresses ?? lanAddresses)();
    if (o.hub !== undefined) {
      const u = hubUrl(o.hub, lan);
      if (!u) err(`--hub: "${o.hub}" is not <address>:<port>`);
      return u;
    }
    const running = await o.hubLan();
    const proposal = (running && hubUrl(running, lan)) || now.hub || null;
    if (!running)
      out(
        "No running hub with a LAN listener answered (openshrimp serve --lan <address>:<port>); the shrimp needs the address it will reach the hub at.",
      );
    for (let i = 0; i < 3; i++) {
      const a = await ask(
        `The hub's address for the shrimp${proposal ? ` [${shortHub(proposal)}]` : " (<address>:<port>)"}: `,
        proposal ? shortHub(proposal) : "",
      );
      if (!a) break;
      const u = hubUrl(a, lan);
      if (u) return u;
      out(`"${a}" is not <address>:<port> (for example 192.0.2.10:7979).`);
    }
    err(
      "No hub address: start the hub with --lan <address>:<port>, or pass --hub <address>:<port>.",
    );
    return null;
  }
}

const quote = (s: string) => `"${s}"`;

function showStatus(s: Status, path: string, out: Out) {
  out(`Shrimp on ${path}.`);
  if (s.state === "not-set-up") {
    out("  Wi-Fi  not set up");
    return;
  }
  const pass =
    s.pass === "open" ? "open network" : s.pass === "set" ? "password set" : "no password";
  const others = (s.saved ?? 1) - 1;
  out(
    `  Wi-Fi  ${quote(s.ssid)} (${pass}), ${s.wifi === "up" ? "joined" : "not joined now"}${others > 0 ? `, ${others} more saved` : ""}`,
  );
  out(
    `  hub    ${s.hub ? shortHub(s.hub) : "none"}${s.link === "open" ? ", connected" : ""}${s.paired ? ", paired" : ""}`,
  );
  if (s.source === "build")
    out("  (the Wi-Fi came from the firmware build; it is in the shrimp's memory now)");
}

function portMessage(e: SerialError, path: string): string {
  switch (e.kind) {
    case "no-device":
      return `Nothing at ${path}: is the shrimp plugged in (with a data cable)? Without --serial, openshrimp looks for it.`;
    case "permission":
      return `No permission to open ${path}. On Linux, join the dialout group (sudo usermod -aG dialout $USER, then log in again; NixOS: users.users.<you>.extraGroups = [ "dialout" ]).`;
    case "busy":
      return `${e.message}: close it (a serial monitor, espflash, flash.sh) and try again.`;
    case "not-a-port":
      return `${path} is not a serial port.`;
    default:
      return e.message;
  }
}

function refusal(code: string): string {
  switch (code) {
    case "bad-password":
      return "The shrimp refused the password: 8 to 63 characters, 64 hex digits, or none.";
    case "bad-ssid":
      return "The shrimp refused the Wi-Fi name (1 to 32 bytes).";
    case "bad-hub":
      return "The shrimp refused the hub's address.";
    case "no-hub":
      return "The shrimp has no hub address: give one (--hub <address>:<port>).";
    case "no-wifi":
      return "The shrimp has no Wi-Fi yet: run device setup without --keep-wifi.";
    case "bad-crc":
    case "bad-hex":
    case "bad-line":
    case "too-long":
      return `The setup line arrived damaged (${code}): run device setup again.`;
    case "not-saved":
      return "The shrimp could not save the values (its memory refused the write).";
    case "full":
      return "The shrimp keeps no more networks. Forget one first: openshrimp device wifi forget";
    case "busy":
      return "The shrimp is trying a new network: wait half a minute, then try again.";
    case "unknown-network":
      return "The shrimp has no saved network of that name.";
    case "list-unreadable":
      return "The shrimp cannot read its saved networks (newer firmware wrote them, or its memory is off this start).";
    default:
      return `The shrimp refused the setup (${code}).`;
  }
}

function failure(why: string, ssid: string): string {
  switch (why) {
    case "wrong-password":
      return `The shrimp could not join ${quote(ssid)}: the password is wrong (or the signal is too weak).`;
    case "no-network":
      return `The shrimp does not see ${quote(ssid)}: is the name right, and is it a 2.4 GHz network in reach? (The shrimp has no 5 GHz.)`;
    case "timeout":
      return `The shrimp did not join ${quote(ssid)} within 30 s.`;
    default:
      return `The shrimp did not say whether it joined ${quote(ssid)}.`;
  }
}
