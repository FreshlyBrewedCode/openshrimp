import { fromBase64url, toBase64url } from "@openshrimp/protocol";

/**
 * What the simulator keeps in the browser for protocol version 3 (ADR 0010, #121, #125):
 *
 * - **Its own key**: an Ed25519 seed in this browser's `localStorage` (per browser profile,
 *   readable by any script of the lab's origin: acceptable for a development tool, ADR 0010).
 * - **The hub it paired with**: the hub's id, link key and name, pinned at pairing (`paired`),
 *   per hub URL. Every later connection is `NK` to that key; a hub that cannot prove it holds
 *   the key gets "Can't verify the hub". Cleared storage means a new key and pairing again
 *   (`openshrimp device list` shows the old entry, to remove).
 * - **The development path** (`serve --dev` only): `GET /link-key` next to the device URL gives
 *   the hub's key, so the simulator connects without pairing, as an unpaired key the hub lets in
 *   on loopback under `--dev`. A hub without `--dev` answers 404 and the simulator pairs.
 */

export const SEED_STORAGE_KEY = "openshrimp.simulator.seed";
export const PINS_STORAGE_KEY = "openshrimp.simulator.hubs";

/** The part of `localStorage` used here (absent or throwing in a private window: no matter). */
export interface SeedStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** The hub a simulator paired with. */
export interface Pin {
  /** The hub id (base64url, 16 bytes) and its link key (base64url, 32 bytes). */
  hubId: string;
  key: string;
  /** The hub's name, and the name it gave this simulator. */
  hub: string;
  name: string;
  /**
   * The hub's firmware key (base64url), kept with the pin after a Yes on the simulator's panel
   * (ADR 0015, section 2; trust.ts): it goes when the pin goes.
   */
  fwkey?: string;
}

/** Where pins live: one per hub URL. */
export interface PinStore {
  get(url: string): Pin | null;
  set(url: string, pin: Pin): void;
  forget(url: string): void;
}

/** Pins in `storage` (one JSON object, by hub URL); in memory when there is none. */
export function pinStore(storage: SeedStorage | null): PinStore {
  let memory: Record<string, Pin> = {};
  const read = (): Record<string, Pin> => {
    try {
      const raw = storage?.getItem(PINS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, Pin>) : memory;
    } catch {
      return memory;
    }
  };
  const write = (all: Record<string, Pin>) => {
    memory = all;
    try {
      storage?.setItem(PINS_STORAGE_KEY, JSON.stringify(all));
    } catch {
      // kept in memory for this page only
    }
  };
  return {
    get: (url) => {
      const p = read()[url];
      return p && fromBase64url(p.key, 32) && fromBase64url(p.hubId, 16) ? p : null;
    },
    set: (url, pin) => write({ ...read(), [url]: pin }),
    forget: (url) => {
      const all = read();
      delete all[url];
      write(all);
    },
  };
}

/** `ws://host:port/device` → `http://host:port/link-key` (wss → https). */
export function linkKeyUrl(deviceUrl: string): string {
  const u = new URL(deviceUrl);
  u.protocol = u.protocol === "wss:" ? "https:" : "http:";
  u.pathname = "/link-key";
  u.search = "";
  return u.toString();
}

/**
 * The development path (`serve --dev` only): the hub's public link key, or null when the hub
 * gives none (no `--dev`: the simulator pairs instead).
 */
export async function fetchDevKey(
  deviceUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<Uint8Array | null> {
  try {
    const r = await fetchFn(linkKeyUrl(deviceUrl), { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return null;
    const body = (await r.json()) as { v?: unknown; key?: unknown };
    return body.v === 3 && typeof body.key === "string" ? fromBase64url(body.key, 32) : null;
  } catch {
    return null;
  }
}

/**
 * This simulator's seed: the one kept in `storage`, or a new one (kept if it can be). Without
 * storage the simulator has a new identity on every page load (and pairs again each time).
 */
export function simulatorSeed(
  storage: SeedStorage | null,
  random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b),
): Uint8Array {
  try {
    const kept = storage?.getItem(SEED_STORAGE_KEY);
    const seed = kept ? fromBase64url(kept, 32) : null;
    if (seed) return seed;
  } catch {
    // no storage: a fresh seed below
  }
  const seed = random(new Uint8Array(32));
  try {
    storage?.setItem(SEED_STORAGE_KEY, toBase64url(seed));
  } catch {
    // not kept: a new identity next time
  }
  return seed;
}
