import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildTestImage, checkImage } from "./image.ts";

// The hub's check of a firmware image before it offers it (spike #155): ESP-IDF's app image
// format, rebuilt here by `buildTestImage`, and every way a wrong file is turned away.

const ok = buildTestImage({ version: "0.1.1+bbbbbbb", body: new Uint8Array(5000).fill(7) });

describe("checkImage", () => {
  test("a ShrimpOS image: its version, chip, size and SHA-256", () => {
    const r = checkImage(ok);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.image).toMatchObject({
      version: "0.1.1+bbbbbbb",
      project: "shrimp-firmware",
      chip: "esp32c6",
      idf: "v5.5.2",
      size: ok.length,
      sha256: createHash("sha256").update(ok).digest("hex"),
    });
  });

  test("an S3 image is a shrimp's too", () => {
    expect(checkImage(buildTestImage({ version: "0.2.0", chipId: 9 }))).toMatchObject({
      ok: true,
      image: { chip: "esp32s3" },
    });
  });

  const bad: [string, Uint8Array, string][] = [
    [
      "the ELF",
      new Uint8Array([0x7f, 0x45, 0x4c, 0x46, ...new Uint8Array(400)]),
      "espflash save-image",
    ],
    ["not an image", new Uint8Array(400).fill(1), "not an ESP-IDF app image"],
    ["another chip", buildTestImage({ version: "0.1.0", chipId: 5 }), "chip id 5"],
    ["another project", buildTestImage({ version: "0.1.0", project: "libespidf" }), "not ShrimpOS"],
    ["no version", buildTestImage({ version: "931eac4-dirty" }), "not a firmware version"],
    ["cut short", ok.subarray(0, ok.length - 40), "cut short"],
  ];
  for (const [what, bytes, error] of bad)
    test(`refuses ${what}`, () => {
      const r = checkImage(bytes);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toContain(error);
    });

  test("a flipped byte in a segment breaks the checksum; one in the hash breaks the hash", () => {
    const a = ok.slice();
    a[400] = a[400]! ^ 1;
    expect(checkImage(a)).toMatchObject({ ok: false, error: expect.stringContaining("checksum") });
    const b = ok.slice();
    b[b.length - 1] = b[b.length - 1]! ^ 1;
    expect(checkImage(b)).toMatchObject({ ok: false, error: expect.stringContaining("SHA-256") });
  });

  test("too big for the slot", () => {
    expect(checkImage(ok, 4096)).toMatchObject({
      ok: false,
      error: expect.stringContaining("slot holds 4096"),
    });
  });
});
