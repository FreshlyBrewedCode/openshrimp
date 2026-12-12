import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  decodeManifest,
  encodeManifest,
  MANIFEST_SIGNED_BYTES,
  manifestSignedBytes,
  readManifest,
  type FirmwareManifest,
} from "./manifest.ts";

// The manifest's vectors are the Rust crate's (crates/shrimp-manifest/tests/vectors.json): this
// encoding reproduces them independently. The signatures are checked by the hub's twin
// (packages/hub/src/update/manifest.test.ts, node:crypto).

const vectors = JSON.parse(
  readFileSync(join(import.meta.dir, "../../../crates/shrimp-manifest/tests/vectors.json"), "utf8"),
);
const hex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");

const fields = (): FirmwareManifest => ({
  ...vectors.fields,
  sha256: hex(vectors.fields.sha256),
  keyId: new Uint8Array(8),
  signature: new Uint8Array(64),
});

describe("the firmware manifest (the crate's vectors)", () => {
  test("a draft: the same bytes as the crate's", () => {
    expect(toHex(encodeManifest(fields()))).toBe(vectors.draft);
  });

  test("the release's manifest decodes field by field and encodes to the same bytes", () => {
    const b = hex(vectors.signedByRelease);
    const m = decodeManifest(b)!;
    expect(m).toMatchObject({ ...vectors.fields, sha256: hex(vectors.fields.sha256) });
    expect(toHex(m.keyId)).toBe(vectors.release.keyId);
    expect(toHex(encodeManifest(m))).toBe(vectors.signedByRelease);
    // The signed bytes are the draft's first 192 with the key id in place.
    const draft = encodeManifest({ ...m, signature: new Uint8Array(64) });
    expect(toHex(manifestSignedBytes(b))).toBe(toHex(draft.subarray(0, MANIFEST_SIGNED_BYTES)));
  });

  test("the hub's manifest: its own fields", () => {
    const m = decodeManifest(hex(vectors.signedByHub.manifest))!;
    expect(m).toMatchObject({ ...vectors.signedByHub.fields, order: 30, protocol: 3 });
    expect(toHex(m.keyId)).toBe(vectors.hub.keyId);
  });

  test("not a manifest, for the crate's reasons", () => {
    for (const c of vectors.notManifests)
      expect(readManifest(hex(c.bytes))).toEqual({ ok: false, error: c.why });
  });

  test("a field that does not fit is refused when making one", () => {
    expect(() => encodeManifest({ ...fields(), board: "a-board-name-of-16" })).toThrow();
    expect(() => encodeManifest({ ...fields(), version: "0.3\0" })).toThrow();
    expect(() => encodeManifest({ ...fields(), order: -1 })).toThrow();
    expect(() => encodeManifest({ ...fields(), order: 2 ** 32 })).toThrow();
    expect(() => encodeManifest({ ...fields(), protocol: 70000 })).toThrow();
    expect(() => encodeManifest({ ...fields(), sha256: new Uint8Array(31) })).toThrow();
  });
});
