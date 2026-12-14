import { afterAll, describe, expect, test } from "bun:test";
import { createPrivateKey, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeManifest } from "@openshrimp/protocol";
import { detectVersion } from "../version.ts";
import {
  checkManifest,
  RELEASE_KEYS,
  TEST_RELEASE_KEY_SWITCH,
  TRUST_TEST_RELEASE_KEY,
  trustsTestKey,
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
  test("are the ones the firmware compiles in, the TEST key behind the same switch", () => {
    const firmwareDir = join(import.meta.dir, "../../../../crates/shrimp-firmware");
    const src = readFileSync(join(firmwareDir, "src/ota.rs"), "utf8");
    // ota.rs lists the keys by name, once with the feature and once without; each key is 32
    // byte literals inside `const …: [u8; 32] = [ … ];`.
    const keysOf = (cfg: string) => {
      const list = new RegExp(
        `#\\[cfg\\(${cfg}\\)\\]\\s*pub static RELEASE_KEYS: &\\[\\[u8; 32\\]\\] = &\\[([^\\]]*)\\];`,
      ).exec(src);
      expect(list).not.toBeNull();
      return list![1]!
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean)
        .map((name) => {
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
    };
    const feature = 'feature = "insecure-test-release-key"';
    const withTest = keysOf(feature);
    const without = keysOf(`not\\(${feature}\\)`);
    expect(withTest).toContain("3435780a4bf3e5a94a13fcca2a30e9af77807e8af2f408c305b10c113a1cc061");
    expect(without).not.toContain(
      "3435780a4bf3e5a94a13fcca2a30e9af77807e8af2f408c305b10c113a1cc061",
    );
    // The firmware's default features say whether a development build trusts the TEST key.
    const cargo = readFileSync(join(firmwareDir, "Cargo.toml"), "utf8");
    const defaults = /^default = \[([^\]]*)\]/m.exec(cargo);
    expect(defaults).not.toBeNull();
    const firmwareTrusts = defaults![1]!.includes('"insecure-test-release-key"');
    expect(TEST_RELEASE_KEY_SWITCH).toBe(firmwareTrusts);
    expect(RELEASE_KEYS.map(toHex)).toEqual(TRUST_TEST_RELEASE_KEY ? withTest : without);
  });
});

describe("the TEST key: a checkout only", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  /** A hub root of each install kind (detectVersion agrees: the same test). */
  const root = (kind: "checkout" | "release" | "release, stamp lost" | "both" | "bad stamp") => {
    const r = mkdtempSync(join(tmpdir(), "openshrimp-stamp-"));
    dirs.push(r);
    if (kind === "checkout" || kind === "both") mkdirSync(join(r, ".git"));
    if (kind === "release" || kind === "both")
      writeFileSync(join(r, "RELEASE.json"), '{"version":"0.4.0-pre.1","order":1}');
    if (kind === "bad stamp") writeFileSync(join(r, "RELEASE.json"), "not json");
    return r;
  };
  const kindOf = (r: string) => detectVersion({ root: r, git: () => null, warn: () => {} }).kind;

  test("a checkout follows the switch", () => {
    const r = root("checkout");
    expect(kindOf(r)).toBe("checkout");
    expect(trustsTestKey(r, true)).toBe(true);
    expect(trustsTestKey(r, false)).toBe(false);
    // This checkout: the switch as committed.
    expect(TRUST_TEST_RELEASE_KEY).toBe(TEST_RELEASE_KEY_SWITCH);
  });

  test("a release, a Nix package, an unknown install never trust it", () => {
    for (const [kind, r] of [
      ["release", root("release")],
      ["release", root("both")],
      ["unknown", root("bad stamp")],
      // A source archive of a tag, or a release whose stamp went missing: no .git, no stamp.
      ["unknown", root("release, stamp lost")],
      ["nix", "/nix/store/0000-openshrimp-hub-fake"],
    ] as const) {
      expect([r, kindOf(r)]).toEqual([r, kind]);
      expect([r, trustsTestKey(r, true)]).toEqual([r, false]);
    }
  });
});
