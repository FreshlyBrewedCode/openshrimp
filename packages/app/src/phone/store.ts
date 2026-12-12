import type { HubPin } from "@openshrimp/owner-client";

/**
 * This phone's key and the hub it was added to (ADR 0014, section 2): the key pair as WebCrypto
 * made it (`newPhoneKey()`: Ed25519, **not extractable**: IndexedDB keeps the `CryptoKey` object,
 * never its bytes, and no script can read the private half) and the hub pinned at enrolment (its
 * id, its link key, its name). Nothing else of the app is kept: no secret, no sign-in address,
 * no state of the hub's.
 *
 * Next to it, in `localStorage`, a **marker** with no secret in it (the phone's and the hub's
 * names): when the key is gone but the marker is not, the browser dropped the key (eviction), and
 * the app says "this phone needs to be added again" rather than greet a new phone. When both are
 * gone the app can't tell, and shows its first screen.
 */
export interface StoredPhone {
  pair: CryptoKeyPair;
  pin: HubPin;
  /** This phone's name on the hub. */
  name: string;
  /** When it was added (ms). */
  at: number;
}

export interface Marker {
  phone: string;
  hub: string;
}

export interface PhoneStore {
  load(): Promise<StoredPhone | null>;
  save(p: StoredPhone): Promise<void>;
  /** Forget the key and the pin (Settings › This phone › Forget). */
  clear(): Promise<void>;
  /** What the app knew before (the key may be gone). */
  marker(): Marker | null;
}

const DB = "openshrimp-app";
const STORE = "phone";
const KEY = "this";
export const MARKER_KEY = "openshrimp.app.phone";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("IndexedDB did not open"));
    r.onblocked = () => reject(new Error("IndexedDB is blocked"));
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const r = run(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = () => reject(t.error ?? r.error ?? new Error("IndexedDB failed"));
      t.onabort = () => reject(t.error ?? new Error("IndexedDB aborted"));
    });
  } finally {
    db.close();
  }
}

const storage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

function readMarker(): Marker | null {
  try {
    const v = JSON.parse(storage()?.getItem(MARKER_KEY) ?? "null") as Marker | null;
    return v && typeof v.phone === "string" && typeof v.hub === "string" ? v : null;
  } catch {
    return null;
  }
}

function writeMarker(m: Marker | null) {
  try {
    if (m) storage()?.setItem(MARKER_KEY, JSON.stringify(m));
    else storage()?.removeItem(MARKER_KEY);
  } catch {
    // A browser without storage: the marker is a nicety.
  }
}

const valid = (v: unknown): v is StoredPhone => {
  const p = v as StoredPhone | null;
  return (
    !!p?.pair?.privateKey &&
    !!p.pair.publicKey &&
    p.pin?.hubId instanceof Uint8Array &&
    p.pin.key instanceof Uint8Array &&
    typeof p.name === "string"
  );
};

/** The store in the browser: IndexedDB for the key, the marker in localStorage. */
export const browserStore = (): PhoneStore => ({
  load: async () => {
    const v = await tx<unknown>("readonly", (s) => s.get(KEY));
    return valid(v) ? v : null;
  },
  save: async (p) => {
    await tx("readwrite", (s) => s.put(p, KEY));
    writeMarker({ phone: p.name, hub: p.pin.name });
  },
  clear: async () => {
    await tx("readwrite", (s) => s.delete(KEY));
    writeMarker(null);
  },
  marker: readMarker,
});

/** A store in memory (tests, and the DOM tests' "browser"). */
export function memoryStore(init: StoredPhone | null = null, marker: Marker | null = null) {
  let p = init;
  let m = marker ?? (init ? { phone: init.name, hub: init.pin.name } : null);
  const store: PhoneStore & { evict(): void } = {
    load: async () => p,
    save: async (v) => {
      p = v;
      m = { phone: v.name, hub: v.pin.name };
    },
    clear: async () => {
      p = null;
      m = null;
    },
    marker: () => m,
    /** The browser drops the key, the marker stays. */
    evict: () => {
      p = null;
    },
  };
  return store;
}
