import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { manifestFor } from "./manifest.ts";
import { buildTestImage, checkImage } from "./image.ts";

// The hub's check of a firmware image before it signs or offers it: ESP-IDF's app image format,
// rebuilt here by `buildTestImage`, and every way a wrong file is turned away.

const ok = buildTestImage({ body: new Uint8Array(5000).fill(7) });

describe("checkImage", () => {
  test("a ShrimpOS image: its chip, size and SHA-256", () => {
    const r = checkImage(ok);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.image).toMatchObject({
      chip: 13,
      size: ok.length,
      sha256: createHash("sha256").update(ok).digest("hex"),
    });
  });

  for (const [chip, board] of [
    [9, "s3-amoled-2.16"],
    [13, "c6-amoled-2.16"],
  ] as const) {
    test(`an image for chip ${chip} makes a manifest for ${board}`, () => {
      const r = checkImage(buildTestImage({ chip }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(manifestFor(r.image, { version: "0.1.0" })).toMatchObject({
        ok: true,
        fields: { chip, board, layout: "ota-7m-v1" },
      });
    });
  }

  const bad: [string, Uint8Array, string][] = [
    [
      "the ELF",
      new Uint8Array([0x7f, 0x45, 0x4c, 0x46, ...new Uint8Array(400)]),
      "espflash save-image",
    ],
    ["not an image", new Uint8Array(400).fill(1), "not an ESP-IDF app image"],
    ["too short", new Uint8Array(100), "too short"],
    ["another chip", buildTestImage({ chip: 5 }), "chip id 5"],
    ["another project", buildTestImage({ project: "libespidf" }), "not ShrimpOS"],
    ["cut short", ok.subarray(0, ok.length - 40), "cut short"],
    ["bytes after the end", new Uint8Array([...ok, 1, 2, 3]), "after the end"],
  ];
  for (const [what, bytes, error] of bad)
    test(`refuses ${what}`, () => {
      const r = checkImage(bytes);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toContain(error);
    });

  test("even blank padding after the image is refused: the manifest binds the image's own bytes", () => {
    for (const pad of [[0xff], [0xff, 0xff, 0, 0]]) {
      const r = checkImage(new Uint8Array([...ok, ...pad]));
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining("after the end") });
    }
    expect(checkImage(ok).ok).toBe(true);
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
