import { CString, dlopen, FFIType } from "bun:ffi";
import { closeSync, readSync, writeSync } from "node:fs";
import { crc32 } from "./device-setup.ts";

/**
 * A fake shrimp on a pseudo-terminal, for testing `device setup` end to end (tests only): the
 * CLI opens the pty's other end as it would `/dev/ttyACM0`, with `stty` and plain file I/O; this
 * side answers like the firmware (`shrimp_core::setup`): `setup-status`, `wifi-scan`, `setup`,
 * `wifi-list`, `wifi-forget`
 * (the CRC and the hex checked), its log lines in between. Linux only (`posix_openpt` from libc
 * through `bun:ffi`).
 */

const O_RDWR = 0o2;
const O_NOCTTY = 0o400;
const O_NONBLOCK = 0o4000;
const F_SETFL = 4;

let libc: ReturnType<typeof open> | null = null;
function open() {
  return dlopen("libc.so.6", {
    posix_openpt: { args: [FFIType.i32], returns: FFIType.i32 },
    grantpt: { args: [FFIType.i32], returns: FFIType.i32 },
    unlockpt: { args: [FFIType.i32], returns: FFIType.i32 },
    ptsname: { args: [FFIType.i32], returns: FFIType.ptr },
    fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  });
}

/** A pty pair: the master's fd (ours) and the slave's path (the CLI's "serial port"). */
export function openPty(): { master: number; path: string } {
  libc ??= open();
  const s = libc.symbols;
  const master = s.posix_openpt(O_RDWR | O_NOCTTY);
  if (master < 0 || s.grantpt(master) !== 0 || s.unlockpt(master) !== 0)
    throw new Error("no pseudo-terminal");
  const path = new CString(s.ptsname(master)!).toString();
  s.fcntl(master, F_SETFL, O_RDWR | O_NONBLOCK);
  return { master, path };
}

export interface FakeNetwork {
  pass: string;
  rssi: number;
}

export interface Kept {
  ssid: string;
  pass: string;
  hub: string;
}

const unhex = (h: string): string | null =>
  /^([0-9a-fA-F]{2})*$/.test(h) ? Buffer.from(h, "hex").toString("utf8") : null;
const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");

export class FakeShrimp {
  readonly path: string;
  private master: number;
  private timer: ReturnType<typeof setInterval>;
  private partial = "";
  /** Every line the device received (the tests look for what crossed the cable). */
  readonly received: string[] = [];
  kept: Kept | null;
  /** The saved networks besides the kept one; null: firmware from before them. */
  others: Omit<Kept, "hub">[] | null = [];
  /** Its memory refuses writes. */
  readOnly = false;
  paired = false;
  /** Whether the hub at the kept address answers. */
  hubReachable = true;
  /** Answer nothing at all (an old firmware, or not a shrimp). */
  silent = false;

  constructor(
    readonly networks: Record<string, FakeNetwork>,
    kept: Kept | null = null,
  ) {
    const { master, path } = openPty();
    this.master = master;
    this.path = path;
    this.kept = kept;
    this.timer = setInterval(() => this.poll(), 5);
  }

  private write(s: string) {
    writeSync(this.master, Buffer.from(s, "utf8"));
  }

  /** A line the way the board prints it, with a log line in front (colour codes and all). */
  private say(line: string) {
    this.write(`\x1b[0;32mI (1234) shrimp: NUM|heap|steady|free=123456\x1b[0m\r\n${line}\r\n`);
  }

  private poll() {
    const buf = Buffer.alloc(4096);
    for (;;) {
      let n: number;
      try {
        n = readSync(this.master, buf, 0, buf.length, null);
      } catch {
        break;
      }
      if (n <= 0) break;
      this.partial += buf.subarray(0, n).toString("utf8");
      const parts = this.partial.split("\n");
      this.partial = parts.pop()!;
      for (const p of parts) this.line(p.replace(/\r$/, "").trim());
    }
  }

  private status(): string {
    const k = this.kept;
    return [
      "SETUP|status",
      `state=${k ? "joined" : "not-set-up"}`,
      `ssid=${k ? hex(k.ssid) : ""}`,
      `pass=${!k ? "none" : k.pass ? "set" : "open"}`,
      `hub=${k?.hub ?? ""}`,
      `source=${k ? "nvs" : "none"}`,
      "baked=no",
      `wifi=${k ? "up" : "down"}`,
      `link=${k && this.hubReachable ? "open" : "down"}`,
      `paired=${this.paired ? "yes" : "no"}`,
      "last=none",
      ...(this.others ? [`saved=${this.nets().length}`] : []),
    ].join("|");
  }

  private nets(): Omit<Kept, "hub">[] {
    return [...(this.others ?? []), ...(this.kept ? [this.kept] : [])];
  }

  private forget(l: string) {
    const m = /^(wifi-forget ssid=([0-9a-f]+)) crc=([0-9a-f]{8})$/.exec(l);
    if (!m || crc32(Buffer.from(m[1]!)) !== parseInt(m[3]!, 16))
      return this.say("SETUP|error|bad-crc");
    if (this.readOnly) return this.say("SETUP|error|not-saved");
    const left = this.nets().filter((n) => n.ssid !== unhex(m[2]!));
    const last = left.at(-1);
    this.kept = last ? { ...last, hub: this.kept!.hub } : null;
    this.others = left.slice(0, -1);
    this.say(`SETUP|forgot|left=${left.length}`);
  }

  private line(l: string) {
    if (!l) return;
    this.received.push(l);
    if (this.silent) return;
    if (l === "setup-status") return this.say(this.status());
    if (l === "wifi-scan") {
      setTimeout(() => {
        for (const [ssid, n] of Object.entries(this.networks))
          this.say(
            `SETUP|ap|ssid=${hex(ssid)}|rssi=${n.rssi}|auth=${n.pass ? "password" : "open"}`,
          );
        this.say(`SETUP|scan|done|n=${Object.keys(this.networks).length}`);
      }, 20);
      return;
    }
    if (this.others && l === "wifi-list") {
      const nets = this.nets();
      for (const n of nets)
        this.say(
          `SETUP|net|ssid=${hex(n.ssid)}|pass=${n.pass ? "set" : "open"}|current=${n.ssid === this.kept?.ssid ? "yes" : "no"}`,
        );
      return this.say(`SETUP|nets|n=${nets.length}|max=8`);
    }
    if (this.others && l.startsWith("wifi-forget ")) return this.forget(l);
    if (!l.startsWith("setup ")) return;
    const at = l.lastIndexOf(" crc=");
    const body = l.slice(0, at);
    const crc = l.slice(at + 5);
    if (at < 0 || crc32(Buffer.from(body, "utf8")).toString(16).padStart(8, "0") !== crc)
      return this.say("SETUP|error|bad-crc");
    const f: Record<string, string> = {};
    for (const w of body.split(" ").slice(1)) {
      const [k, v] = w.split("=");
      const d = unhex(v ?? "");
      if (d === null) return this.say("SETUP|error|bad-hex");
      f[k!] = d;
    }
    if (f.ssid === undefined) {
      if (!this.kept) return this.say("SETUP|error|no-wifi");
      this.kept = { ...this.kept, hub: f.hub! };
      this.say("SETUP|saved|hub");
      if (this.hubReachable) setTimeout(() => this.say("SETUP|hub|reached"), 20);
      return;
    }
    const hub = f.hub ?? this.kept?.hub;
    if (!hub) return this.say("SETUP|error|no-hub");
    if (this.nets().length >= 8 && !this.nets().some((n) => n.ssid === f.ssid))
      return this.say("SETUP|error|full");
    this.say("SETUP|accepted|trying");
    const net = this.networks[f.ssid];
    setTimeout(() => {
      if (!net) {
        this.say("SETUP|fail|no-network|reason=201");
        return this.say(`SETUP|kept|${this.kept ? "old" : "none"}`);
      }
      if (net.pass !== f.pass) {
        this.say("SETUP|fail|wrong-password|reason=15");
        return this.say(`SETUP|kept|${this.kept ? "old" : "none"}`);
      }
      if (this.others) this.others = this.nets().filter((n) => n.ssid !== f.ssid);
      this.kept = { ssid: f.ssid!, pass: f.pass!, hub };
      if (this.readOnly) this.say("SETUP|error|not-saved");
      this.say("SETUP|joined");
      if (this.hubReachable) setTimeout(() => this.say("SETUP|hub|reached"), 30);
    }, 40);
  }

  close() {
    clearInterval(this.timer);
    try {
      closeSync(this.master);
    } catch {}
  }
}
