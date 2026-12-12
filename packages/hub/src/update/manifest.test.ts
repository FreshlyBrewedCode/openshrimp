import { describe, expect, test } from "bun:test";
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeManifest } from "@openshrimp/protocol";
import {
  checkManifest,
  RELEASE_KEYS,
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

  test("a text field with no NUL is not a manifest, here as on the device", () => {
    // Board "c6-amoled-2.16xx" fills all 16 bytes; signed as it is, the raw bytes verify, but
    // the crate refuses to read it, and so does the hub.
    const seed = key("release").seed;
    const draft = new Uint8Array(hex(vectors.draft));
    draft.set(new TextEncoder().encode("c6-amoled-2.16xx"), 96);
    draft.set(keyIdOf(publicKeyOf(seed)), 184);
    draft.set(
      sign(
        null,
        draft.subarray(0, 192),
        createPrivateKey({
          key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
          format: "der",
          type: "pkcs8",
        }),
      ),
      192,
    );
    expect(verifyManifest(draft, publicKeyOf(seed))).toBe(false);
    expect(checkManifest(draft, { release: [publicKeyOf(seed)] })).toMatchObject({
      ok: false,
      error: "text",
    });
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

describe("the release keys", () => {
  test("are the ones the firmware compiles in", () => {
    // ota.rs writes each key as 32 byte literals inside `const …: [u8; 32] = [ … ];`.
    const src = readFileSync(
      join(import.meta.dir, "../../../../crates/shrimp-firmware/src/ota.rs"),
      "utf8",
    );
    const list = /pub static RELEASE_KEYS: \[\[u8; 32\]; \d+\] = \[([^\]]*)\];/.exec(src);
    expect(list).not.toBeNull();
    const names = list![1]!
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    const firmware = names.map((name) => {
      const def = new RegExp(`const ${name}: \\[u8; 32\\] = \\[([^\\]]*)\\];`).exec(src);
      expect(def).not.toBeNull();
      const bytes = def![1]!
        .split(",")
        .map((b) => b.trim())
        .filter(Boolean)
        .map(Number);
      expect(bytes).toHaveLength(32);
      return toHex(new Uint8Array(bytes));
    });
    expect(RELEASE_KEYS.map(toHex)).toEqual(firmware);
  });
});
