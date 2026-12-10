import { describe, expect, test } from "bun:test";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeManifest, encodeManifest, isUnsigned, manifestSignedBytes } from "./manifest.ts";

// The manifest's vectors are the Rust crate's (crates/shrimp-manifest/tests/vectors.json):
// this encoder and node:crypto's Ed25519 reproduce them independently.

const vectors = JSON.parse(
  readFileSync(join(import.meta.dir, "../../../crates/shrimp-manifest/tests/vectors.json"), "utf8"),
);
const hex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const der = (seed: Uint8Array) =>
  createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
    format: "der",
    type: "pkcs8",
  });
const rawPublic = (seed: Uint8Array) =>
  new Uint8Array(createPublicKey(der(seed)).export({ format: "der", type: "spki" }).subarray(12));

describe("the firmware manifest (the crate's vectors)", () => {
  const f = vectors.fields;
  const fields = { ...f, sha256: hex(f.sha256) };

  test("the key ids: SHA-256 of the public key, first 8 bytes", () => {
    for (const who of ["release", "owner"]) {
      const pub = rawPublic(hex(vectors[who].seed));
      expect(Buffer.from(pub).toString("hex")).toBe(vectors[who].public);
      expect(createHash("sha256").update(pub).digest("hex").slice(0, 16)).toBe(vectors[who].keyId);
    }
  });

  test("unsigned: the same bytes", () => {
    const b = encodeManifest({
      ...fields,
      keyId: new Uint8Array(8),
      signature: new Uint8Array(64),
    });
    expect(Buffer.from(b).toString("hex")).toBe(vectors.unsigned);
    expect(isUnsigned(decodeManifest(b)!)).toBe(true);
  });

  test("signed by the release key: node:crypto's signature is the crate's, and verifies", () => {
    const seed = hex(vectors.release.seed);
    const draft = encodeManifest({
      ...fields,
      keyId: hex(vectors.release.keyId),
      signature: new Uint8Array(64),
    });
    const sig = sign(null, manifestSignedBytes(draft), der(seed));
    const b = encodeManifest({ ...decodeManifest(draft)!, signature: new Uint8Array(sig) });
    expect(Buffer.from(b).toString("hex")).toBe(vectors.signedByRelease);
    const pub = createPublicKey(der(seed));
    expect(verify(null, manifestSignedBytes(b), pub, decodeManifest(b)!.signature)).toBe(true);
  });

  test("decodes the owner's vector field by field", () => {
    const m = decodeManifest(hex(vectors.signedByOwner.manifest))!;
    expect(m).toMatchObject({
      name: "shrimp-firmware",
      version: vectors.signedByOwner.version,
      replaces: "",
      board: f.board,
      layout: f.layout,
      chip: 13,
      epoch: 2,
      size: f.size,
    });
    expect(Buffer.from(m.keyId).toString("hex")).toBe(vectors.owner.keyId);
  });

  test("not a manifest: another length, another context, text after the NUL", () => {
    expect(decodeManifest(new Uint8Array(255))).toBeNull();
    expect(decodeManifest(new Uint8Array(256))).toBeNull();
    const b = hex(vectors.unsigned);
    b[16 + 20] = 0x78;
    expect(decodeManifest(b)).toBeNull();
  });
});
