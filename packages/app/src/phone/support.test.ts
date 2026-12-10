import { describe, expect, test } from "bun:test";
import { checkSupport, isIos } from "./support.ts";
import { memoryStore } from "./store.ts";

describe("what the browser must offer", () => {
  test("a secure context, IndexedDB and Ed25519 in WebCrypto; each missing one says which", async () => {
    const idb = {} as IDBFactory;
    expect(await checkSupport({ isSecureContext: true, crypto, indexedDB: idb })).toEqual({
      ok: true,
    });
    expect(await checkSupport({ isSecureContext: false, crypto, indexedDB: idb })).toEqual({
      ok: false,
      why: "insecure",
    });
    expect(await checkSupport({ isSecureContext: true, crypto })).toEqual({
      ok: false,
      why: "no-storage",
    });
    // A WebCrypto without Ed25519 (Chrome before 137, Safari before 17).
    const old = {
      subtle: {
        generateKey: () =>
          Promise.reject(new DOMException("Unrecognized name", "NotSupportedError")),
      },
    } as unknown as Crypto;
    expect(await checkSupport({ isSecureContext: true, crypto: old, indexedDB: idb })).toEqual({
      ok: false,
      why: "no-ed25519",
    });
  });

  test("an iPhone, an iPad that says it is a Mac, not Android", () => {
    expect(isIos({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)" })).toBe(
      true,
    );
    expect(
      isIos({ userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel", maxTouchPoints: 5 }),
    ).toBe(true);
    expect(
      isIos({ userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel", maxTouchPoints: 0 }),
    ).toBe(false);
    expect(isIos({ userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)" })).toBe(false);
  });

  test("the marker outlives an evicted key; forgetting clears both", async () => {
    const s = memoryStore();
    expect(s.marker()).toBeNull();
    await s.save({
      pair: {} as CryptoKeyPair,
      pin: { hubId: new Uint8Array(16), key: new Uint8Array(32), name: "Home hub" },
      name: "pixel",
      at: 1,
    });
    s.evict();
    expect(await s.load()).toBeNull();
    expect(s.marker()).toEqual({ phone: "pixel", hub: "Home hub" });
    await s.clear();
    expect(s.marker()).toBeNull();
  });
});
