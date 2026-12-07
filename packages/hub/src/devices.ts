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

/**
 * Paired devices (ADR 0009, step 1: pairing by hand). Only public keys, no secrets, in
 * `<config dir>/devices.json` (mode 0600, written atomically next to `tokens.json`). Only the CLI
 * (`openshrimp device add|remove`) writes it; a running hub reads it on every sign-in and
 * watches it, so a removed device is closed at once and an added one can sign in without a
 * restart. The hub never writes it: a hub rewriting the list could put back a device the CLI
 * just removed (or lose one it just added).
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
});
/** A device as `list` shows it: `lastSeen` merged from `devices-seen.json`. */
export type DeviceRecord = Omit<z.infer<typeof DeviceRecord>, "lastSeen"> & {
  lastSeen: string | null;
};
const DeviceFile = z.object({ version: z.literal(1), devices: z.array(DeviceRecord) });
/** `devices-seen.json`: public key to the ISO time it was last connected. */
const SeenFile = z.object({ version: z.literal(1), seen: z.record(z.string(), z.string()) });
const HubFile = z.object({ version: z.literal(1), id: z.string() });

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

  /** Unpair a device by name. A running hub closes its connection. */
  remove(name: string): DeviceRecord | null {
    const all = this.readDevices();
    const gone = all.find((d) => d.name === name) ?? null;
    if (gone) this.write(all.filter((d) => d !== gone));
    return gone && { ...gone, lastSeen: null };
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
      return d ? { name: d.name, key: d.key, fingerprint: d.fingerprint } : null;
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
