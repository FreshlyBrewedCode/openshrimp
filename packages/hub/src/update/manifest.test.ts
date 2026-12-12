import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeManifest } from "@openshrimp/protocol";
import {
  checkManifest,
  keyIdOf,
  publicKeyOf,
  signManifest,
  verifyManifest,
  type ManifestFields,
} from "./manifest.ts";

// The crate's vectors (crates/shrimp-manifest/tests/vectors.json), reproduced with node:crypto.
const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../../../crates/shrimp-manifest/tests/vectors.json"),
    "utf8",
  ),
);
const hex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const key = (who: "release" | "hub") => ({
  seed: hex(vectors[who].seed),
  public: hex(vectors[who].public),
});
const fields: ManifestFields = { ...vectors.fields, sha256: hex(vectors.fields.sha256) };

describe("signing and checking manifests (the crate's vectors)", () => {
  test("the public keys and key ids", () => {
    for (const who of ["release", "hub"] as const) {
      expect(toHex(publicKeyOf(key(who).seed))).toBe(vectors[who].public);
      expect(toHex(keyIdOf(key(who).public))).toBe(vectors[who].keyId);
    }
  });

  test("node:crypto signs to the crate's bytes", () => {
    expect(toHex(signManifest(fields, key("release").seed))).toBe(vectors.signedByRelease);
    const byHub = signManifest({ ...fields, ...vectors.signedByHub.fields }, key("hub").seed);
    expect(toHex(byHub)).toBe(vectors.signedByHub.manifest);
  });

  test("the signed vectors verify with their keys, and the others do not", () => {
    expect(verifyManifest(hex(vectors.signedByRelease), key("release").public)).toBe(true);
    expect(verifyManifest(hex(vectors.signedByHub.manifest), key("hub").public)).toBe(true);
    for (const c of vectors.doNotVerify)
      expect([c.why, verifyManifest(hex(c.manifest), hex(vectors[c.key].public))]).toEqual([
        c.why,
        false,
      ]);
  });

  test("checkManifest says who signed it, or why not, in words", () => {
    const keys = { release: [key("release").public], hub: key("hub").public };
    const r = checkManifest(hex(vectors.signedByRelease), keys);
    expect(r.ok && r.signer).toBe("release");
    const h = checkManifest(hex(vectors.signedByHub.manifest), keys);
    expect(h.ok && h.signer).toBe("hub");
    expect(h.ok && h.manifest).toEqual(decodeManifest(hex(vectors.signedByHub.manifest))!);
    // Without the hub's key, its own manifest is nobody's.
    const none = checkManifest(hex(vectors.signedByHub.manifest), { release: keys.release });
    expect(none).toMatchObject({ ok: false, error: "signature" });
    expect(checkManifest(hex(vectors.draft), keys)).toMatchObject({
      ok: false,
      error: "signature",
      message: "the manifest is not signed",
    });
    for (const c of vectors.notManifests)
      expect(checkManifest(hex(c.bytes), keys)).toMatchObject({ ok: false, error: c.why });
  });

  test("a small-order key never verifies", () => {
    // R = identity, S = 0 "verifies" for every payload under the identity key in plain Ed25519.
    const ident = new Uint8Array(32);
    ident[0] = 1;
    const forged = new Uint8Array(hex(vectors.draft));
    forged.set(keyIdOf(ident), 184);
    forged.set(ident, 192);
    expect(verifyManifest(forged, ident)).toBe(false);
  });
});
