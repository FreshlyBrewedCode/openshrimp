import { describe, expect, test } from "bun:test";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  encodeReleaseSignature,
  RELEASE_CONTEXT,
  RELEASE_INDEX_MAX,
  releaseKeyId,
  releaseSignedBytes,
  duplicateKey,
  TEST_KEY_IDS,
  verifyRelease,
  type ReleaseChannel,
  type ReleaseError,
  type ReleaseKey,
} from "./release.ts";

// The release index's test vectors (`release-vectors.json`), made here with node:crypto's
// Ed25519 (an implementation apart from the WebCrypto that verifies). Ed25519 is deterministic,
// so the file is reproduced byte for byte. After a deliberate change of the format:
// OPENSHRIMP_WRITE_VECTORS=1 bun test packages/protocol/src/release.test.ts
//
// TEST VECTORS: the keys' seeds are made up and public ("openshrimp/hub-v1 TEST VECTOR 0n" in
// ASCII). They are never a release key: verifyRelease refuses them unless asked for test keys,
// and scripts/release/sign.ts refuses to sign with them.

const FILE = join(import.meta.dir, "../release-vectors.json");
const enc = new TextEncoder();
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));

const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");
const privateOf = (seed: Uint8Array) =>
  createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: "der", type: "pkcs8" });
const publicOf = (seed: Uint8Array) =>
  new Uint8Array(
    createPublicKey(privateOf(seed)).export({ format: "der", type: "spki" }).subarray(12),
  );
const ed = (seed: Uint8Array, payload: Uint8Array) =>
  new Uint8Array(sign(null, payload, privateOf(seed)));

const seedOf = (n: string) => enc.encode(`openshrimp/hub-v1 TEST VECTOR ${n}`);
const keyOf = async (n: string) => {
  const seed = seedOf(n);
  const pub = publicOf(seed);
  return { seed, public: pub, keyId: await releaseKeyId(pub) };
};

const INDEX = {
  format: RELEASE_CONTEXT,
  version: "0.4.0-pre.12",
  order: 12,
  channel: "prerelease",
  commit: "0123456789abcdef0123456789abcdef01234567",
  protocol: 3,
  minHubOrder: 1,
  hub: { file: "openshrimp-hub-0.4.0-pre.12.tar.gz", size: 7340032, sha256: "11".repeat(32) },
  runtime: {
    bun: "1.4.2",
    targets: {
      "linux-x64": {
        url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/bun-linux-x64.zip",
        size: 41943040,
        sha256: "22".repeat(32),
      },
    },
  },
  firmware: {
    "c6-amoled-2.16": {
      file: "shrimp-firmware-c6-amoled-2.16.bin",
      size: 5662310,
      sha256: "33".repeat(32),
      manifest: "shrimp-firmware-c6-amoled-2.16.manifest",
      firstShipped: "0.4.0-pre.9",
      order: 9,
    },
  },
};

/** A key as the vectors give it: its public half (hex), the channels it may sign for. */
interface VectorKey {
  public: string;
  channels: ReleaseChannel[];
}
const toKey = (k: VectorKey): ReleaseKey => ({ public: unhex(k.public), channels: k.channels });

/** Ed25519's group order L, little endian: S + L is the same S to a lax verifier. */
const L = unhex("edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010");
function malleate(sigHex: string): string {
  const b = unhex(sigHex);
  let carry = 0;
  for (let i = 0; i < 32; i++) {
    const t = b[40 + i]! + L[i]! + carry;
    b[40 + i] = t & 0xff;
    carry = t >> 8;
  }
  return hex(b);
}

interface Refused {
  why: string;
  index: string;
  signature: string;
  keys: VectorKey[];
  error: ReleaseError;
}

/** Every vector, from the seeds. */
async function makeVectors() {
  const k1 = await keyOf("01");
  const k2 = await keyOf("02");
  const index = JSON.stringify(INDEX, null, 2) + "\n";
  const bytes = enc.encode(index);
  const sig = (seed: Uint8Array, keyId: Uint8Array, payload: Uint8Array) =>
    hex(encodeReleaseSignature(keyId, ed(seed, payload)));
  const signed = (text: string) => sig(k1.seed, k1.keyId, releaseSignedBytes(enc.encode(text)));
  // In the vectors key 01 is a pre-release key, key 02 a release key (both channels).
  const pre = { public: hex(k1.public), channels: ["prerelease"] } as VectorKey;
  const rel = { public: hex(k2.public), channels: ["stable", "prerelease"] } as VectorKey;
  const k1Only = [pre];
  const stable = index
    .replace('"version": "0.4.0-pre.12"', '"version": "0.4.0"')
    .replace('"channel": "prerelease"', '"channel": "stable"');
  const ident = new Uint8Array(32);
  ident[0] = 1;
  const refused: Refused[] = [
    {
      why: "a changed byte (the order)",
      index: index.replace('"order": 12', '"order": 13'),
      signature: signed(index),
      keys: k1Only,
      error: "signature",
    },
    {
      why: "a wrong context: signed as a firmware manifest is (openshrimp/fw-v1)",
      index,
      signature: sig(
        k1.seed,
        k1.keyId,
        new Uint8Array([...enc.encode("openshrimp/fw-v1\n"), ...bytes]),
      ),
      keys: k1Only,
      error: "signature",
    },
    {
      why: "no context: the bytes alone signed",
      index,
      signature: sig(k1.seed, k1.keyId, bytes),
      keys: k1Only,
      error: "signature",
    },
    {
      why: "another key, not trusted",
      index,
      signature: sig(k2.seed, k2.keyId, releaseSignedBytes(bytes)),
      keys: k1Only,
      error: "unknown-key",
    },
    {
      why: "a wrong key id: a trusted key's signature under an id no key has",
      index,
      signature: sig(k1.seed, unhex("0000000000000001"), releaseSignedBytes(bytes)),
      keys: k1Only,
      error: "unknown-key",
    },
    {
      why: "a wrong key id: one trusted key's signature under the other's id",
      index,
      signature: sig(k1.seed, k2.keyId, releaseSignedBytes(bytes)),
      keys: [pre, rel],
      error: "signature",
    },
    {
      why: "a signature cut short",
      index,
      signature: signed(index).slice(0, -2),
      keys: k1Only,
      error: "signature-length",
    },
    {
      why: "a small-order key in the list: its forged signature (R = identity, S = 0)",
      index,
      signature: hex(
        encodeReleaseSignature(
          await releaseKeyId(ident),
          new Uint8Array([...ident, ...new Uint8Array(32)]),
        ),
      ),
      keys: [{ public: hex(ident), channels: ["prerelease"] }],
      error: "signature",
    },
    {
      why: "signed, but of another format",
      index: index.replace(`"format": "${RELEASE_CONTEXT}"`, '"format": "openshrimp/hub-v2"'),
      signature: signed(
        index.replace(`"format": "${RELEASE_CONTEXT}"`, '"format": "openshrimp/hub-v2"'),
      ),
      keys: k1Only,
      error: "format",
    },
    {
      why: "signed, but a file name with a path",
      index: index.replace('"file": "openshrimp-hub-', '"file": "../openshrimp-hub-'),
      signature: signed(index.replace('"file": "openshrimp-hub-', '"file": "../openshrimp-hub-')),
      keys: k1Only,
      error: "format",
    },
    {
      why: "signed, but not JSON",
      index: "release 0.4.0-pre.12\n",
      signature: signed("release 0.4.0-pre.12\n"),
      keys: k1Only,
      error: "format",
    },
    {
      why: "a malleated signature (S + L)",
      index,
      signature: malleate(signed(index)),
      keys: k1Only,
      error: "signature",
    },
    {
      why: "a pre-release key signing a stable release",
      index: stable,
      signature: signed(stable),
      keys: k1Only,
      error: "channel",
    },
    {
      why: "signed, but a stable release with a pre-release version",
      index: stable.replace('"version": "0.4.0"', '"version": "0.4.0-pre.12"'),
      signature: sig(
        k2.seed,
        k2.keyId,
        releaseSignedBytes(
          enc.encode(stable.replace('"version": "0.4.0"', '"version": "0.4.0-pre.12"')),
        ),
      ),
      keys: [rel],
      error: "format",
    },
    {
      why: "signed, but a pre-release with a stable version",
      index: index.replace('"version": "0.4.0-pre.12"', '"version": "0.4.0"'),
      signature: signed(index.replace('"version": "0.4.0-pre.12"', '"version": "0.4.0"')),
      keys: k1Only,
      error: "format",
    },
    {
      why: "signed, but a key named twice (the last would win in JSON.parse)",
      index: index.replace('"order": 12,', '"order": 12,\n  "order": 99,'),
      signature: signed(index.replace('"order": 12,', '"order": 12,\n  "order": 99,')),
      keys: k1Only,
      error: "format",
    },
    {
      why: "signed, but two entries naming one file",
      index: index.replace(
        '"manifest": "shrimp-firmware-c6-amoled-2.16.manifest"',
        '"manifest": "shrimp-firmware-c6-amoled-2.16.bin"',
      ),
      signature: signed(
        index.replace(
          '"manifest": "shrimp-firmware-c6-amoled-2.16.manifest"',
          '"manifest": "shrimp-firmware-c6-amoled-2.16.bin"',
        ),
      ),
      keys: k1Only,
      error: "format",
    },
    {
      why: "signed, but a file named as the index",
      index: index.replace(
        '"file": "openshrimp-hub-0.4.0-pre.12.tar.gz"',
        '"file": "release.json.sig"',
      ),
      signature: signed(
        index.replace('"file": "openshrimp-hub-0.4.0-pre.12.tar.gz"', '"file": "release.json.sig"'),
      ),
      keys: k1Only,
      error: "format",
    },
  ];
  return {
    _: "TEST VECTORS for the release index (openshrimp/hub-v1, packages/protocol/src/release.ts). The keys are made up and their seeds are public: they are never a release key (verifyRelease refuses them unless asked for test keys; scripts/release/sign.ts refuses to sign with them). Made by release.test.ts.",
    context: RELEASE_CONTEXT,
    maxBytes: RELEASE_INDEX_MAX,
    keys: {
      "01": {
        seed: hex(k1.seed),
        public: hex(k1.public),
        keyId: hex(k1.keyId),
        channels: pre.channels,
      },
      "02": {
        seed: hex(k2.seed),
        public: hex(k2.public),
        keyId: hex(k2.keyId),
        channels: rel.channels,
      },
    },
    index,
    signature: signed(index),
    refused,
  };
}

const vectors = await makeVectors();
if (process.env.OPENSHRIMP_WRITE_VECTORS === "1")
  writeFileSync(FILE, JSON.stringify(vectors, null, 2) + "\n");

describe("the release index's test vectors", () => {
  const file = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as typeof vectors) : null;
  const trusted = [toKey(vectors.keys["01"])];

  test("the file is reproduced from the seeds", () => {
    expect(file).toEqual(vectors);
  });

  test("the signed index verifies, and reads", async () => {
    const r = await verifyRelease(enc.encode(file!.index), unhex(file!.signature), trusted, {
      testKeys: true,
    });
    expect(r).toEqual({ ok: true, index: INDEX as never, keyId: file!.keys["01"].keyId });
  });

  test("each refused case is refused, in words", async () => {
    for (const c of file!.refused) {
      const r = await verifyRelease(enc.encode(c.index), unhex(c.signature), c.keys.map(toKey), {
        testKeys: true,
      });
      expect([c.why, r.ok, !r.ok && r.error]).toEqual([c.why, false, c.error]);
      expect(!r.ok && r.message.length > 20).toBe(true);
    }
  });

  test("the messages", async () => {
    const byWhy = (why: string) => file!.refused.find((c) => c.why.startsWith(why))!;
    const message = async (c: Refused) => {
      const r = await verifyRelease(enc.encode(c.index), unhex(c.signature), c.keys.map(toKey), {
        testKeys: true,
      });
      return r.ok ? "" : r.message;
    };
    expect(await message(byWhy("a changed byte"))).toBe(
      `the signature by key ${file!.keys["01"].keyId} does not verify: the index was changed, or it was signed for something else than an openshrimp/hub-v1 index`,
    );
    expect(await message(byWhy("another key"))).toBe(
      `the release index is signed by key ${file!.keys["02"].keyId}, which is not one this hub trusts`,
    );
    expect(await message(byWhy("a signature cut short"))).toBe(
      "a release signature is 72 bytes (a key id and Ed25519), not 71",
    );
    expect(await message(byWhy("signed, but a file name"))).toBe(
      "the release index is signed, but it is not an openshrimp/hub-v1 index: hub.file: a file name, with no path",
    );
  });

  test("an index over 64 KB is refused before its signature is looked at", async () => {
    const big = new Uint8Array(RELEASE_INDEX_MAX + 1).fill(0x20);
    const r = await verifyRelease(big, unhex(file!.signature), trusted, { testKeys: true });
    expect(r).toEqual({
      ok: false,
      error: "too-large",
      message: "the release index is 65537 bytes, more than the 65536 an index may have",
    });
  });

  test("the test keys are refused unless a test asks for them, even when listed", async () => {
    for (const n of ["01", "02"] as const) expect(TEST_KEY_IDS).toContain(file!.keys[n].keyId);
    const r = await verifyRelease(enc.encode(file!.index), unhex(file!.signature), trusted);
    expect(r).toEqual({
      ok: false,
      error: "test-key",
      message: `the release index is signed by key ${file!.keys["01"].keyId}, a test key: never trusted for a release`,
    });
  });

  test("the firmware manifest vectors' keys and the firmware's TEST key are test keys too", async () => {
    const fw = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../crates/shrimp-manifest/tests/vectors.json"),
        "utf8",
      ),
    );
    for (const who of ["release", "hub"])
      expect(TEST_KEY_IDS).toContain(hex(await releaseKeyId(unhex(fw[who].public))));
    // The TEST key's public half as ota.rs compiles it in, hashed here.
    const ota = readFileSync(
      join(import.meta.dir, "../../../crates/shrimp-firmware/src/ota.rs"),
      "utf8",
    );
    const def = /const TEST_RELEASE_KEY: \[u8; 32\] = \[([^\]]*)\];/.exec(ota);
    expect(def).not.toBeNull();
    const bytes = def![1]!
      .split(",")
      .map((b) => b.trim())
      .filter(Boolean)
      .map(Number);
    expect(bytes).toHaveLength(32);
    expect(TEST_KEY_IDS).toContain(hex(await releaseKeyId(new Uint8Array(bytes))));
  });

  test("duplicateKey finds a key named twice at any depth, and only then", () => {
    expect(duplicateKey('{"a":1,"b":{"a":2}}')).toBeNull();
    expect(duplicateKey('{"a":[{"x":1},{"x":2}]}')).toBeNull();
    expect(duplicateKey('{"a":{"x":"\\"x\\":","x":2}}')).toBe("x");
    expect(duplicateKey('{"\\u0061":1,"a":2}')).toBe("a");
    expect(duplicateKey('{"a":"a","b":["a","a"]}')).toBeNull();
  });
});
