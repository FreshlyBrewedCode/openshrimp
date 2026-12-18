import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fromBase64url, HUB_ID_BYTES, KEY_BYTES, toBase64url } from "@openshrimp/protocol";
import { z } from "zod";
import { fingerprint, isSmallOrderKey, type DeviceDirectory, type Paired } from "./device-auth.ts";
import { withLockSync } from "./secrets/document.ts";

/**
 * Paired devices (ADR 0009, step 1: pairing by hand) and phones (ADR 0014). Only public keys, no
 * secrets, in `<config dir>/devices.json` (mode 0600, written atomically next to `tokens.json`).
 * The CLI writes it (`openshrimp device add|pair|remove`, `openshrimp device invite`), and since the phone
 * pairs and forgets shrimps (ADR 0014) the hub does too; both read, change and replace it under
 * its lock file (`devices.json.lock`), so neither puts back what the other just removed. A running
 * hub reads it on every sign-in and watches it, so a removed device is closed at once and an
 * added one can sign in without a restart.
 *
 * "Last seen" times are the hub's alone, in `devices-seen.json` (written atomically, only by the
 * hub; missing, corrupt or naming unknown devices is fine). `device list` merges the two files.
 *
 * The hub's id lives next to it in `hub.json`: 16 random bytes, created once, that every
 * signature binds to (so a signature made for this hub is worth nothing to another one).
 */

const DeviceRecord = z.object({
  name: z.string(),
  /** Ed25519 public key, unpadded base64url (as in `hello.key`). */
  key: z.string(),
  fingerprint: z.string(),
  added: z.string(),
  /** Only older files have it (the hub used to write it here); new ones leave it out. */
  lastSeen: z.string().nullable().optional(),
  // Since pairing (#125, ADR 0010): optional fields an earlier hub skips (its schema strips
  // unknown keys), so `devices.json` stays readable by it (a rollback works). Absent: paired by
  // hand (`device add`).
  /** How it was paired: `code` (the typed six digits), `qr` (later, the PWA). */
  via: z.enum(["code", "qr"]).optional(),
  /** When it was last paired by a flow (a re-pairing keeps `added` and the name). */
  pairedAt: z.string().optional(),
  /** What the device said about itself when it paired (its `pair` message), for `device list`. */
  device: z.string().optional(),
  profile: z.string().optional(),
  firmware: z.string().optional(),
  /**
   * Whether its Yes counts where the hub needs "a Yes on a shrimp" (loosening a connection's
   * tool from asks to runs). Absent: the default by what it is (`defaultTrust`). Set only by
   * `openshrimp device trust <name> on|off`; an earlier hub skips it.
   */
  trusted: z.boolean().optional(),
  /**
   * What the key is (ADR 0014): `phone` for a phone enrolled by `openshrimp device invite`, which signs
   * in with the owner role only (and never as a device); absent: a device (a shrimp or the
   * simulator). Set by the enrolment window, never claimed by the key. An earlier hub skips it
   * (its schema strips unknown keys), so the file stays readable on a rollback.
   */
  kind: z.string().optional(),
});
/** A device as `list` shows it: `lastSeen` merged from `devices-seen.json`. */
export type DeviceRecord = Omit<z.infer<typeof DeviceRecord>, "lastSeen"> & {
  lastSeen: string | null;
};
const DeviceFile = z.object({ version: z.literal(1), devices: z.array(DeviceRecord) });
/** `devices-seen.json`: public key to the ISO time it was last connected. */
const SeenFile = z.object({ version: z.literal(1), seen: z.record(z.string(), z.string()) });
const HubFile = z.object({ version: z.literal(1), id: z.string() });

/**
 * A simulator (the lab's client pairs with a firmware starting with `lab`, as `device list`
 * shows it): a browser page, not a board on the desk.
 */
export function isSimulator(d: { firmware?: string }): boolean {
  return d.firmware?.startsWith("lab") ?? false;
}

/** A phone (ADR 0014): enrolled by `openshrimp device invite`, the owner role only. */
export function isPhone(d: { kind?: string }): boolean {
  return d.kind === "phone";
}

/** What a record is, for `device list`: `phone`, `simulator` or `shrimp`. */
export function kindOf(d: { kind?: string; firmware?: string }): "phone" | "simulator" | "shrimp" {
  return isPhone(d) ? "phone" : isSimulator(d) ? "simulator" : "shrimp";
}

/**
 * Whether a device's Yes counts as "a Yes on a shrimp" when its record says nothing: **every
 * paired device does**, a board, the simulator and (later) the phone (the user's decision of
 * 2026-12-10 on epic #104: a paired phone or browser is a trusted device; the guard is against
 * the agent loosening its own rules, which stays an ordinary ask answerable on any paired
 * device). `device trust <name> off` is the owner's way to take it back for one device.
 */
export function defaultTrust(_d: { firmware?: string }): boolean {
  return true;
}

/** What `trusted` is in effect: the record's, else the default. */
export function trustOf(d: { firmware?: string; trusted?: boolean }): boolean {
  return d.trusted ?? defaultTrust(d);
}

const NAME = /^[A-Za-z0-9._-]{1,40}$/;

/** A public key as the CLI takes it: 32 bytes, unpadded base64url. Throws a readable error. */
export function parseDeviceKey(text: string): string {
  const key = text.trim();
  if (!fromBase64url(key, KEY_BYTES))
    throw new Error(
      "a device key is the Ed25519 public key, 32 bytes as unpadded base64url (43 characters of A-Z a-z 0-9 - _)",
    );
  if (isSmallOrderKey(fromBase64url(key)!))
    throw new Error(
      "this is not a real device key (a small-order point: anyone could sign with it); check how the firmware prints its key",
    );
  return key;
}

function writeAtomically(dir: string, file: string, body: unknown) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(body, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

export class DeviceStore implements DeviceDirectory {
  readonly file: string;
  /** The hub's own file of last-seen times. */
  readonly seenFile: string;
  private cachedHubId: Uint8Array | null = null;

  constructor(readonly dir: string) {
    this.file = join(dir, "devices.json");
    this.seenFile = join(dir, "devices-seen.json");
  }

  /** The paired devices' names. */
  names(): string[] {
    return this.readDevices().map((d) => d.name);
  }

  /** The paired devices, with last-seen times merged in. */
  list(): DeviceRecord[] {
    const seen = this.readSeen();
    return this.readDevices().map((d) => {
      // A time from before the device was (re-)added belongs to an earlier pairing.
      const fresh = (t: string | undefined | null) =>
        t && Date.parse(t) >= Date.parse(d.added) ? t : null;
      const times = [fresh(seen[d.key]), fresh(d.lastSeen)].filter((t) => t !== null);
      return { ...d, lastSeen: times.sort().at(-1) ?? null };
    });
  }

  /** `devices.json` as it is, for the CLI to change and write back. Throws if it is broken. */
  private readDevices() {
    if (!existsSync(this.file)) return [];
    return DeviceFile.parse(JSON.parse(readFileSync(this.file, "utf8"))).devices;
  }

  /** The hub's last-seen times; missing or corrupt means none. */
  private readSeen(): Record<string, string> {
    try {
      return SeenFile.parse(JSON.parse(readFileSync(this.seenFile, "utf8"))).seen;
    } catch {
      return {};
    }
  }

  /** Pair a device by hand. Names and keys are unique. */
  add(name: string, key: string, now = new Date()): DeviceRecord {
    return this.locked(() => this.addLocked(name, key, now));
  }

  private addLocked(name: string, key: string, now: Date): DeviceRecord {
    const n = name.trim();
    if (!NAME.test(n))
      throw new Error("a device name is 1 to 40 letters, digits, dots, dashes or _");
    const k = parseDeviceKey(key);
    const all = this.readDevices();
    if (all.some((d) => d.name === n))
      throw new Error(`a device named "${n}" exists; remove it first`);
    const same = all.find((d) => d.key === k);
    if (same) throw new Error(`this key is already paired as "${same.name}"`);
    const record = {
      name: n,
      key: k,
      fingerprint: fingerprint(k),
      added: now.toISOString(),
    };
    this.write([...all, record]);
    return { ...record, lastSeen: null };
  }

  /**
   * Store a device that paired by a flow (the CLI's typed code). A key that is paired already
   * keeps its name and gets a new `pairedAt` (ADR 0010: "pairing again"); `name` is then not
   * used. Returns the record and whether it was paired before.
   */
  pair(
    name: string,
    key: string,
    info: { via: "code" | "qr"; device: string; profile: string; firmware: string },
    now = new Date(),
  ): { record: DeviceRecord; again: boolean } {
    return this.locked(() => this.pairLocked(name, key, info, now));
  }

  private pairLocked(
    name: string,
    key: string,
    info: { via: "code" | "qr"; device: string; profile: string; firmware: string },
    now: Date,
  ): { record: DeviceRecord; again: boolean } {
    const k = parseDeviceKey(key);
    const all = this.readDevices();
    const at = now.toISOString();
    const same = all.find((d) => d.key === k);
    if (same && isPhone(same)) throw new Error(`this key is paired as the phone "${same.name}"`);
    if (same) {
      const record = { ...same, ...info, pairedAt: at };
      this.write(all.map((d) => (d === same ? record : d)));
      return { record: { ...record, lastSeen: null }, again: true };
    }
    const n = name.trim();
    if (!NAME.test(n))
      throw new Error("a device name is 1 to 40 letters, digits, dots, dashes or _");
    if (all.some((d) => d.name === n))
      throw new Error(`a device named "${n}" exists; choose another name`);
    const record = {
      name: n,
      key: k,
      fingerprint: fingerprint(k),
      added: at,
      pairedAt: at,
      ...info,
    };
    this.write([...all, record]);
    return { record: { ...record, lastSeen: null }, again: false };
  }

  /**
   * Store a phone that enrolled (`openshrimp device invite`, ADR 0014): kind `phone`, set here by the
   * enrolment, never claimed by the key. No `via` (an earlier hub's schema knows only `code` and
   * `qr` there, and must still read the file). A key paired already (as anything) is refused: a
   * phone makes a new key for every enrolment.
   */
  enrol(
    name: string,
    key: string,
    info: { device: string; profile: string; firmware: string },
    now = new Date(),
  ): DeviceRecord {
    return this.locked(() => {
      const k = parseDeviceKey(key);
      const all = this.readDevices();
      const same = all.find((d) => d.key === k);
      if (same) throw new Error(`this key is already paired as "${same.name}"`);
      const n = name.trim();
      if (!NAME.test(n))
        throw new Error("a device name is 1 to 40 letters, digits, dots, dashes or _");
      if (all.some((d) => d.name === n))
        throw new Error(`a device named "${n}" exists; choose another name`);
      const at = now.toISOString();
      const record = {
        name: n,
        key: k,
        fingerprint: fingerprint(k),
        added: at,
        pairedAt: at,
        kind: "phone",
        ...info,
      };
      this.write([...all, record]);
      return { ...record, lastSeen: null };
    });
  }

  /** A free name for a new device: `base`, else `base-2`, `base-3`, … */
  freeName(base: string): string {
    const taken = new Set(this.readDevices().map((d) => d.name));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  }

  /** The paired name of a key, if any (the CLI's re-pairing check). */
  nameOf(key: string): string | null {
    return this.readDevices().find((d) => d.key === key)?.name ?? null;
  }

  /** Unpair a device by name. A running hub closes its connection. */
  remove(name: string): DeviceRecord | null {
    return this.locked(() => {
      const all = this.readDevices();
      const gone = all.find((d) => d.name === name) ?? null;
      if (gone) this.write(all.filter((d) => d !== gone));
      return gone && { ...gone, lastSeen: null };
    });
  }

  /**
   * Whether this device's Yes counts as "a Yes on a shrimp" (`device trust <name> on|off`).
   * Returns the record, or null when no device has that name.
   */
  trust(name: string, on: boolean): DeviceRecord | null {
    return this.locked(() => {
      const all = this.readDevices();
      const it = all.find((d) => d.name === name);
      if (!it) return null;
      const record = { ...it, trusted: on };
      this.write(all.map((d) => (d === it ? record : d)));
      return { ...record, lastSeen: null };
    });
  }

  /** Read, change and replace `devices.json` under its lock (the CLI and the hub both write it). */
  private locked<T>(fn: () => T): T {
    return withLockSync(this.file, fn);
  }

  // ---------- DeviceDirectory (what the hub uses) ----------

  get hubId(): Uint8Array {
    this.cachedHubId ??= loadHubId(this.dir);
    return this.cachedHubId;
  }

  /** The paired device with this key, or null. Fails closed: an unreadable file pairs nobody. */
  lookup(key: string): Paired | null {
    try {
      const d = this.readDevices().find((x) => x.key === key);
      return d
        ? {
            name: d.name,
            key: d.key,
            fingerprint: d.fingerprint,
            pairedAt: d.pairedAt ?? d.added,
            trusted: trustOf(d),
            ...(isPhone(d) ? { phone: true } : {}),
            // Paired by code: no clear-text sign-in for this key (device-auth.ts).
            ...(d.via ? { encryptedOnly: true } : {}),
          }
        : null;
    } catch {
      return null;
    }
  }

  /**
   * Note when a device was last connected (best effort). Writes only `devices-seen.json`, never
   * `devices.json`, so it can't undo a `device add` or `remove`; entries of devices that are not
   * paired are dropped.
   */
  seen(key: string, at: number) {
    try {
      const keys = new Set(this.readDevices().map((d) => d.key));
      if (!keys.has(key)) return;
      const seen = Object.fromEntries(Object.entries(this.readSeen()).filter(([k]) => keys.has(k)));
      seen[key] = new Date(at).toISOString();
      writeAtomically(this.dir, this.seenFile, { version: 1, seen });
    } catch {
      // Nothing is lost that matters; `device list` reports a broken devices.json.
    }
  }

  /** Call `fn` when the file changes (polled: a stat per interval). Returns a stop function. */
  watch(fn: () => void, intervalMs = 1000): () => void {
    const stamp = () => {
      try {
        const s = statSync(this.file);
        return `${s.mtimeMs}:${s.size}:${s.ino}`;
      } catch {
        return "none";
      }
    };
    let last = stamp();
    const timer = setInterval(() => {
      const now = stamp();
      if (now === last) return;
      last = now;
      fn();
    }, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  private write(devices: z.infer<typeof DeviceRecord>[]) {
    writeAtomically(this.dir, this.file, { version: 1, devices });
  }
}

/** This hub's id from `<dir>/hub.json`, created (16 random bytes) the first time. */
export function loadHubId(dir: string): Uint8Array {
  const file = join(dir, "hub.json");
  if (existsSync(file)) {
    const id = fromBase64url(
      HubFile.parse(JSON.parse(readFileSync(file, "utf8"))).id,
      HUB_ID_BYTES,
    );
    if (!id) throw new Error(`${file}: the hub id is not ${HUB_ID_BYTES} bytes of base64url`);
    return id;
  }
  const id = new Uint8Array(randomBytes(HUB_ID_BYTES));
  writeAtomically(dir, file, { version: 1, id: toBase64url(id) });
  return id;
}
