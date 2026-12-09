import { fromBase64url, toBase64url } from "@openshrimp/protocol";

/**
 * The simulator's side of protocol version 3's **development path** (ADR 0010, #121), until
 * pairing exists (#103, task 3, which removes this file's `fetchHubKey`):
 *
 * - **The hub's link key** comes from the hub itself: `GET /link-key` next to the device URL,
 *   asked before every connection. The key is public. What this protects against: anyone
 *   *reading* the link (on loopback there is nobody; behind `--allow-host`, the network between
 *   the proxy and the browser, if the proxy speaks plain HTTP). What it does **not** protect
 *   against until pairing pins the key: someone who can change what the page receives from that
 *   origin can give it another key and sit in the middle. Such a party could change the page's
 *   own code just as well, so the key is exactly as trustworthy as the page that asks for it, no
 *   more. An older hub without `/link-key` gets version 2.
 * - **The simulator's own key** is an Ed25519 seed in this browser's `localStorage` (per browser
 *   profile, readable by any script of the lab's origin: acceptable for a development tool,
 *   ADR 0010). The hub lets an unpaired key in on loopback, as it let the unsigned simulator in
 *   before; pairing the simulator comes with the pairing task.
 */

export const SEED_STORAGE_KEY = "openshrimp.simulator.seed";

/** `ws://host:port/device` → `http://host:port/link-key` (wss → https). */
export function linkKeyUrl(deviceUrl: string): string {
  const u = new URL(deviceUrl);
  u.protocol = u.protocol === "wss:" ? "https:" : "http:";
  u.pathname = "/link-key";
  u.search = "";
  return u.toString();
}

/** The hub's public link key, or null when it has none to give (or does not answer). */
export async function fetchHubKey(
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

/** The part of `localStorage` used here (absent or throwing in a private window: no matter). */
export interface SeedStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * This simulator's seed: the one kept in `storage`, or a new one (kept if it can be). Without
 * storage the simulator has a new identity on every page load, which an unpaired device may.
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
