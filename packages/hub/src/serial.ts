import {
  closeSync,
  constants,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

/**
 * The shrimp's USB serial port from Bun, with no native module (`device setup`, ADR 0010
 * section 4). The port is a tty: `stty` (coreutils, on every Linux and macOS) puts it in raw
 * mode, and plain file I/O does the rest. The fd is opened non-blocking and read by a 15 ms poll,
 * so a quiet device never blocks the event loop.
 *
 * - **No reset:** opening asserts DTR and RTS together, which the ESP32's USB-Serial-JTAG does
 *   not read as a reset (the repo's `serial.py` does the same); `-hupcl` keeps the last close
 *   from dropping them (a drop can reset the chip). We open before `stty` runs, so its own
 *   open and close never hang the line up either.
 * - **Linux:** an unprivileged user needs the `dialout` group (the device node is
 *   `root:dialout 0660`). Candidates come from sysfs: `ttyACM*` / `ttyUSB*` with their USB
 *   vendor id; Espressif's is `303a`. "Busy" is another process with the port open (from
 *   `/proc/<pid>/fd`), or `EBUSY` from a tool that took it exclusively (espflash does).
 * - **macOS (not tested):** `stty -f`; the ports are `/dev/cu.usbmodem*`; no vendor ids
 *   without `ioreg`, so every candidate is listed and none is preferred; no busy check beyond
 *   `EBUSY`. Users need no group.
 */

export const ESPRESSIF_VID = "303a";

export interface PortCandidate {
  path: string;
  vendorId: string | null;
  productId: string | null;
  /** The USB product string (`USB JTAG/serial debug unit` for the C6). */
  product: string | null;
  espressif: boolean;
}

export type SerialErrorKind = "no-device" | "permission" | "busy" | "not-a-port" | "stty";

export class SerialError extends Error {
  constructor(
    readonly kind: SerialErrorKind,
    message: string,
  ) {
    super(message);
  }
}

const read = (p: string): string | null => {
  try {
    return readFileSync(p, "utf8").trim();
  } catch {
    return null;
  }
};

/** The serial ports that may be a shrimp, Espressif's first. */
export function findPorts(
  o: { sys?: string; dev?: string; platform?: NodeJS.Platform } = {},
): PortCandidate[] {
  const platform = o.platform ?? process.platform;
  const dev = o.dev ?? "/dev";
  if (platform === "darwin") {
    let names: string[] = [];
    try {
      names = readdirSync(dev).filter((n) => /^cu\.(usbmodem|usbserial)/.test(n));
    } catch {}
    return names.sort().map((n) => ({
      path: join(dev, n),
      vendorId: null,
      productId: null,
      product: null,
      espressif: false,
    }));
  }
  const sys = o.sys ?? "/sys/class/tty";
  let names: string[] = [];
  try {
    names = readdirSync(sys).filter((n) => /^tty(ACM|USB)\d+$/.test(n));
  } catch {
    return [];
  }
  const found = names.map((n): PortCandidate => {
    // The interface's directory is under the USB device's, which has the ids.
    let dir: string | null = null;
    try {
      dir = realpathSync(join(sys, n, "device"));
    } catch {}
    let vendorId: string | null = null;
    let productId: string | null = null;
    let product: string | null = null;
    for (let d = dir, i = 0; d && d !== "/" && i < 4; d = join(d, ".."), i++) {
      vendorId = read(join(d, "idVendor"));
      if (vendorId) {
        productId = read(join(d, "idProduct"));
        product = read(join(d, "product"));
        break;
      }
    }
    return {
      path: join(dev, n),
      vendorId,
      productId,
      product,
      espressif: vendorId?.toLowerCase() === ESPRESSIF_VID,
    };
  });
  return found.sort(
    (a, b) =>
      Number(b.espressif) - Number(a.espressif) ||
      a.path.localeCompare(b.path, undefined, { numeric: true }),
  );
}

/** The other processes that have `path` open (Linux, `/proc`; the ones we may look at). */
export function holders(path: string, proc = "/proc"): { pid: number; name: string }[] {
  let target: string;
  try {
    target = realpathSync(path);
  } catch {
    return [];
  }
  const out: { pid: number; name: string }[] = [];
  let pids: string[] = [];
  try {
    pids = readdirSync(proc).filter((p) => /^\d+$/.test(p));
  } catch {
    return [];
  }
  for (const pid of pids) {
    if (Number(pid) === process.pid) continue;
    let fds: string[];
    try {
      fds = readdirSync(join(proc, pid, "fd"));
    } catch {
      continue;
    }
    for (const fd of fds) {
      let link: string;
      try {
        link = readlinkSync(join(proc, pid, "fd", fd));
      } catch {
        continue;
      }
      if (link === target) {
        out.push({ pid: Number(pid), name: read(join(proc, pid, "comm")) ?? "?" });
        break;
      }
    }
  }
  return out;
}

/** What `device setup` needs from a port: lines out, lines in. */
export interface LinePort {
  /** Sends one line (a newline is added). */
  send(line: string): void;
  /** The next line that `match` accepts (earlier ones are dropped), or null after `ms`. */
  next(match: (line: string) => boolean, ms: number): Promise<string | null>;
  /** Drops what has arrived and not been read (before a command, so an old reply cannot answer it). */
  drain(): void;
  close(): void;
  /** Why the port went away (unplugged), if it did. */
  readonly gone: string | null;
}

const POLL_MS = 15;
/** A line longer than this is cut (the device's log lines are short; ours are under 600). */
const PARTIAL_MAX = 64 * 1024;

/** An open serial port, read by polling a non-blocking fd. */
export class SerialPort implements LinePort {
  private lines: string[] = [];
  private partial = "";
  private waiters: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval>;
  private buf = Buffer.alloc(4096);
  private closed = false;
  gone: string | null = null;

  constructor(private readonly fd: number) {
    this.timer = setInterval(() => this.poll(), POLL_MS);
  }

  private poll() {
    for (;;) {
      let n: number;
      try {
        n = readSync(this.fd, this.buf, 0, this.buf.length, null);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "EAGAIN" || code === "EWOULDBLOCK") break;
        this.gone = code ?? "read failed";
        this.stopPolling();
        break;
      }
      if (n === 0) break;
      this.partial += this.buf.subarray(0, n).toString("latin1");
      const parts = this.partial.split("\n");
      this.partial = parts.pop()!.slice(-PARTIAL_MAX);
      for (const p of parts)
        this.lines.push(Buffer.from(p.replace(/\r$/, ""), "latin1").toString("utf8"));
    }
    if (this.lines.length || this.gone) for (const w of this.waiters.splice(0)) w();
  }

  private stopPolling() {
    clearInterval(this.timer);
  }

  send(line: string) {
    const data = Buffer.from(`${line}\n`, "utf8");
    let off = 0;
    const until = Date.now() + 2000;
    while (off < data.length) {
      try {
        off += writeSync(this.fd, data, off, data.length - off);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if ((code === "EAGAIN" || code === "EWOULDBLOCK") && Date.now() < until) {
          Bun.sleepSync(2);
          continue;
        }
        throw new SerialError(
          "no-device",
          `the port stopped taking data (${code ?? "write failed"})`,
        );
      }
    }
  }

  async next(match: (line: string) => boolean, ms: number): Promise<string | null> {
    const until = Date.now() + ms;
    for (;;) {
      while (this.lines.length) {
        const l = this.lines.shift()!;
        if (match(l)) return l;
      }
      const left = until - Date.now();
      if (left <= 0 || this.gone || this.closed) return null;
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== wake);
          resolve();
        }, left);
        const wake = () => {
          clearTimeout(t);
          resolve();
        };
        this.waiters.push(wake);
      });
    }
  }

  drain() {
    this.poll();
    this.lines = [];
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.stopPolling();
    for (const w of this.waiters.splice(0)) w();
    try {
      closeSync(this.fd);
    } catch {}
  }
}

/**
 * Opens a serial port for line I/O: raw, no echo, 115200 (the USB-Serial-JTAG ignores the
 * speed), no hang-up on close. Throws a `SerialError` that says what to do.
 */
export function openSerial(
  path: string,
  o: { platform?: NodeJS.Platform; stty?: string; proc?: string } = {},
): SerialPort {
  const platform = o.platform ?? process.platform;
  if (!existsSync(path)) throw new SerialError("no-device", `nothing at ${path}`);
  if (platform === "linux") {
    const held = holders(path, o.proc);
    if (held.length)
      throw new SerialError(
        "busy",
        `${path} is in use by ${held.map((h) => `${h.name} (pid ${h.pid})`).join(", ")}`,
      );
  }
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENXIO" || code === "ENODEV")
      throw new SerialError("no-device", `nothing at ${path}`);
    if (code === "EACCES" || code === "EPERM")
      throw new SerialError("permission", `no permission to open ${path}`);
    if (code === "EBUSY") throw new SerialError("busy", `${path} is in use by another program`);
    throw e;
  }
  const r = Bun.spawnSync(
    [
      o.stty ?? "stty",
      platform === "darwin" ? "-f" : "-F",
      path,
      "raw",
      "-echo",
      "-hupcl",
      "clocal",
      "115200",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (r.exitCode !== 0) {
    closeSync(fd);
    const why = r.stderr.toString().trim();
    throw new SerialError(
      /not a tty|Inappropriate ioctl/i.test(why) ? "not-a-port" : "stty",
      `${path}: stty failed (${why || `exit ${r.exitCode}`})`,
    );
  }
  return new SerialPort(fd);
}
