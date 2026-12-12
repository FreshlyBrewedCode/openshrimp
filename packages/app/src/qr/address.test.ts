import { describe, expect, test } from "bun:test";
import { ADDRESS_LEN, pairingAddress, parsePairingAddress } from "./address.ts";

// The vector of `shrimp_link::address` and the protocol README.
const KEY_HEX = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const VECTOR =
  "openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw";
const key = Uint8Array.from(KEY_HEX.match(/../g)!.map((h) => parseInt(h, 16)));
const counting = Uint8Array.from({ length: 16 }, (_, i) => i);

describe("the pairing address", () => {
  test("the vector reads and writes as the device's crate does", () => {
    expect(pairingAddress(key, counting)).toBe(VECTOR);
    const a = parsePairingAddress(VECTOR)!;
    expect([...a.key]).toEqual([...key]);
    expect([...a.secret]).toEqual([...counting]);
  });

  test("every key and secret round-trips at 90 characters", () => {
    for (let seed = 0; seed < 64; seed++) {
      const k = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + seed) & 255);
      const s = Uint8Array.from({ length: 16 }, (_, i) => ((i * 53) & 255) ^ seed);
      const a = pairingAddress(k, s);
      expect(a.length).toBe(ADDRESS_LEN);
      const back = parsePairingAddress(a)!;
      expect([...back.key]).toEqual([...k]);
      expect([...back.secret]).toEqual([...s]);
    }
  });

  test("other spellings are refused, as the crate refuses them", () => {
    for (const bad of [
      VECTOR.replace("v=1", "v=2"),
      VECTOR.replace("&s=", "&x="),
      VECTOR.replace("openshrimp:", "OPENSHRIMP:"),
      `${VECTOR}&z=1`,
      `${VECTOR}A`,
      VECTOR.slice(0, -1),
      // The last character's unused bits set: another spelling of the same bytes.
      `${VECTOR.slice(0, -1)}x`,
      "openshrimp://pair/7K2-94Q",
      "https://example.com/",
      "",
    ])
      expect(parsePairingAddress(bad)).toBeNull();
  });
});
