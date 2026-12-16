import { afterAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOARD_S3, CHIP_S3, readManifest } from "../../packages/protocol/src/index.ts";
import { buildTestImage } from "../../packages/hub/src/update/image.ts";
import {
  DRY_RUN_FILE,
  hubTrustedKeys,
  notPublishable,
  INDEX_FILE,
  main,
  manifestFile,
  prepare,
  prereleaseKey,
  previousTags,
  SIG_FILE,
  signDir,
  verifyDir,
  type Io,
} from "./assemble.ts";
import { entriesOf, tar } from "./pack-hub.ts";
import { keyOf, SEED_ENV } from "./seed.ts";

// Fixtures: what the workflow's jobs leave for `assemble` (a hub folder as pack-hub.ts writes it,
// a firmware folder as firmware.yml uploads it, Bun's zips), made small and by hand.

const root = mkdtempSync(join(tmpdir(), "openshrimp-assemble-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BOARD = "c6-amoled-2.16";
const COMMIT = "ab".repeat(20);
const sha256 = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const randomKey = () => keyOf(crypto.getRandomValues(new Uint8Array(32)));
const pub = (k: { public: Uint8Array }) => Buffer.from(k.public).toString("hex");
const asKey = (k: { public: Uint8Array }) =>
  prereleaseKey(pub(k)) as Exclude<ReturnType<typeof prereleaseKey>, string>;
const ZIPS = { "linux-x64": "bun-linux-x64.zip", "linux-arm64": "bun-linux-aarch64.zip" };

let n = 0;
/** The jobs' outputs for one release, in a folder of their own. */
function built(o: {
  version: string;
  order: number;
  image?: Uint8Array;
  s3?: Uint8Array;
  commit?: string;
  stampCommit?: string;
}) {
  const dir = join(root, `built-${++n}`);
  const channel = o.version.includes("-pre.") ? "prerelease" : "stable";
  const top = `openshrimp-hub-${o.version}`;
  const stamp = {
    version: o.version,
    order: o.order,
    channel,
    commit: o.stampCommit ?? o.commit ?? COMMIT,
    protocol: 3,
    runtime: { bun: "1.4.2" },
  };
  const files = new Map([
    ["RELEASE.json", { data: new TextEncoder().encode(JSON.stringify(stamp)), mode: 0o644 }],
    ["package.json", { data: new TextEncoder().encode("{}\n"), mode: 0o644 }],
  ]);
  const tarball = Bun.gzipSync(tar(entriesOf(files, top), 0));
  mkdirSync(join(dir, "hub"), { recursive: true });
  writeFileSync(join(dir, "hub", `${top}.tar.gz`), tarball);
  const targets: Record<string, { url: string; sha256: string }> = {};
  mkdirSync(join(dir, "runtime"));
  for (const [target, zip] of Object.entries(ZIPS)) {
    const bytes = new TextEncoder().encode(`a stand-in for ${zip}`);
    writeFileSync(join(dir, "runtime", zip), bytes);
    targets[target] = {
      url: `https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/${zip}`,
      sha256: sha256(bytes),
    };
  }
  const part = {
    version: o.version,
    order: o.order,
    channel,
    commit: o.commit ?? COMMIT,
    protocol: 3,
    hub: { file: `${top}.tar.gz`, size: tarball.length, sha256: sha256(tarball) },
    runtime: { bun: "1.4.2", targets },
  };
  writeFileSync(join(dir, "hub", `${top}.json`), JSON.stringify(part, null, 2));
  mkdirSync(join(dir, "firmware"));
  if (o.s3) writeFileSync(join(dir, "firmware", `shrimp-firmware-${BOARD_S3}.bin`), o.s3);
  const image = o.image ?? buildTestImage({ body: new Uint8Array([1, 2, 3]) });
  writeFileSync(join(dir, "firmware", `shrimp-firmware-${BOARD}.bin`), image);
  writeFileSync(
    join(dir, "firmware", `shrimp-firmware-${BOARD}.bin.sha256`),
    `${sha256(image)}  shrimp-firmware-${BOARD}.bin\n`,
  );
  return {
    hub: join(dir, "hub"),
    firmware: join(dir, "firmware"),
    runtime: join(dir, "runtime"),
    out: join(dir, "release"),
    commit: COMMIT,
  };
}

const IMAGE_A = buildTestImage({ body: new Uint8Array([1, 2, 3]) });
const IMAGE_B = buildTestImage({ body: new Uint8Array([4, 5, 6, 7]) });
const manifestOf = (dir: string) => readFileSync(join(dir, manifestFile(BOARD)));
const indexOf = (dir: string) => JSON.parse(readFileSync(join(dir, INDEX_FILE), "utf8"));

describe("prepare, sign, verify: the first release", async () => {
  const key = randomKey();
  const b = built({ version: "0.4.0-pre.1", order: 1, image: IMAGE_A });
  const p = await prepare(b);

  test("a new manifest, and the index joins the hub's part, the zips and the firmware", () => {
    expect(p.firmware[BOARD]).toEqual({
      reused: false,
      why: "a new manifest (no previous release)",
    });
    const index = indexOf(b.out);
    expect(index).toMatchObject({
      format: "openshrimp/hub-v1",
      version: "0.4.0-pre.1",
      order: 1,
      channel: "prerelease",
      commit: COMMIT,
      protocol: 3,
      minHubOrder: 0,
      firmware: {
        [BOARD]: {
          file: `shrimp-firmware-${BOARD}.bin`,
          manifest: `shrimp-firmware-${BOARD}.manifest`,
          size: IMAGE_A.length,
          sha256: sha256(IMAGE_A),
          firstShipped: "0.4.0-pre.1",
          order: 1,
        },
      },
    });
    expect(index.runtime.targets["linux-x64"].size).toBe("a stand-in for bun-linux-x64.zip".length);
    // Unsigned: a draft manifest (zeros), no signature yet.
    const m = readManifest(new Uint8Array(manifestOf(b.out)));
    expect(m.ok && m.manifest.signature.every((x) => x === 0)).toBe(true);
    expect(existsSync(join(b.out, SIG_FILE))).toBe(false);
    expect(readdirSync(b.out).sort()).toEqual([
      "openshrimp-hub-0.4.0-pre.1.tar.gz",
      "release.json",
      `shrimp-firmware-${BOARD}.bin`,
      `shrimp-firmware-${BOARD}.manifest`,
    ]);
  });

  test("an unsigned folder does not verify", async () => {
    const r = await verifyDir(b.out, [asKey(key)], { dryRun: true });
    expect(r).toEqual({ ok: false, problems: [`no ${SIG_FILE} in ${b.out}`] });
  });

  test("a dry run: signed, its note written, and it verifies as a hub checks it", async () => {
    await signDir(b.out, key, { dryRun: true });
    expect(readFileSync(join(b.out, DRY_RUN_FILE), "utf8")).toContain(
      `DRY RUN: NOT A RELEASE, NOT PUBLISHED.`,
    );
    expect(readFileSync(join(b.out, DRY_RUN_FILE), "utf8")).toContain(`key id ${key.id}`);
    const r = await verifyDir(b.out, [asKey(key)], { dryRun: true });
    expect(r.ok && r.keyId).toBe(key.id);
  });

  test("a dry run's folder is never taken as a release, nor checked with another key", async () => {
    expect(await verifyDir(b.out, [asKey(key)], { dryRun: false })).toEqual({
      ok: false,
      problems: [
        `${DRY_RUN_FILE}: this folder is a dry run's, signed with a throwaway key: it is never published`,
      ],
    });
    const other = await verifyDir(b.out, [asKey(randomKey())], { dryRun: true });
    expect(other.ok).toBe(false);
    expect(!other.ok && other.problems[0]).toContain("which is not one this hub trusts");
    expect(await verifyDir(b.out, [], { dryRun: true })).toEqual({
      ok: false,
      problems: ["no key to check with: the hub trusts no pre-release key yet"],
    });
  });

  test("signed again for real: the note goes, the manifest and index carry the new key", async () => {
    const copy = join(root, "resigned");
    cpSync(b.out, copy, { recursive: true });
    const real = randomKey();
    await signDir(copy, real, { dryRun: false });
    expect(existsSync(join(copy, DRY_RUN_FILE))).toBe(false);
    const r = await verifyDir(copy, [asKey(real)], { dryRun: false });
    expect(r.ok && r.keyId).toBe(real.id);
    expect((await verifyDir(copy, [asKey(key)], { dryRun: false })).ok).toBe(false);
  });

  test("a changed byte anywhere is refused", async () => {
    for (const [file, what] of [
      [`shrimp-firmware-${BOARD}.bin`, "is not the file the index names"],
      ["openshrimp-hub-0.4.0-pre.1.tar.gz", "is not the file the index names"],
      [manifestFile(BOARD), "does not verify"],
      [INDEX_FILE, "does not verify"],
    ] as const) {
      const copy = join(root, `tampered-${file}`);
      cpSync(b.out, copy, { recursive: true });
      const bytes = readFileSync(join(copy, file));
      bytes[bytes.length - 40]! ^= 1;
      writeFileSync(join(copy, file), bytes);
      const r = await verifyDir(copy, [asKey(key)], { dryRun: true });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.problems.join("\n")).toContain(
        file === manifestFile(BOARD) ? "neither a release key" : what,
      );
    }
  });

  test("a file the index does not name is refused", async () => {
    const copy = join(root, "extra");
    cpSync(b.out, copy, { recursive: true });
    writeFileSync(join(copy, "notes.txt"), "x");
    expect(await verifyDir(copy, [asKey(key)], { dryRun: true })).toEqual({
      ok: false,
      problems: ["notes.txt is not a file of this release"],
    });
  });

  test("sign refuses a manifest that disagrees with the index", async () => {
    const copy = join(root, "disagrees");
    cpSync(b.out, copy, { recursive: true });
    const index = indexOf(copy);
    index.firmware[BOARD].firstShipped = "0.3.0-pre.1";
    writeFileSync(join(copy, INDEX_FILE), JSON.stringify(index));
    await expect(signDir(copy, key, { dryRun: true })).rejects.toThrow(
      `${manifestFile(BOARD)} and release.json disagree on the release or the board`,
    );
    // An image swapped for another: the manifest is not that image's.
    cpSync(b.out, copy, { recursive: true });
    writeFileSync(join(copy, `shrimp-firmware-${BOARD}.bin`), IMAGE_B);
    await expect(signDir(copy, key, { dryRun: true })).rejects.toThrow(
      "the manifest is for another image",
    );
  });

  test("a test key never signs", async () => {
    const test = keyOf(new TextEncoder().encode("openshrimp/hub-v1 TEST VECTOR 01"));
    await expect(signDir(b.out, test, { dryRun: true })).rejects.toThrow("is a test key");
  });
});

describe("firmware that did not change keeps its manifest (within one channel)", async () => {
  const key = randomKey();
  const first = built({ version: "0.4.0-pre.1", order: 1, image: IMAGE_A });
  await prepare(first);
  await signDir(first.out, key, { dryRun: false });

  test("adding the S3, then changing only the C6, preserves the other board's signed manifest", async () => {
    const s3 = buildTestImage({ chip: CHIP_S3 });
    const next = built({ version: "0.4.0-pre.2", order: 2, s3 });
    const keys = [asKey(key)];
    await prepare({ ...next, previous: first.out, previousKeys: keys });
    await signDir(next.out, key, { dryRun: false });
    expect(manifestOf(next.out)).toEqual(manifestOf(first.out));
    expect(indexOf(next.out).firmware[BOARD_S3]).toMatchObject({
      firstShipped: "0.4.0-pre.2",
      order: 2,
    });
    expect((await verifyDir(next.out, keys, { dryRun: false })).ok).toBe(true);

    const third = built({ version: "0.4.0-pre.3", order: 3, image: IMAGE_B, s3 });
    await prepare({ ...third, previous: next.out, previousKeys: keys });
    await signDir(third.out, key, { dryRun: false });
    expect(indexOf(third.out).firmware[BOARD]).toMatchObject({
      firstShipped: "0.4.0-pre.3",
      order: 3,
    });
    expect(readFileSync(join(third.out, manifestFile(BOARD_S3)))).toEqual(
      readFileSync(join(next.out, manifestFile(BOARD_S3))),
    );
    expect((await verifyDir(third.out, keys, { dryRun: false })).ok).toBe(true);
  });

  test("the same image: the previous manifest, signed again to the same bytes", async () => {
    const next = built({ version: "0.4.0-pre.2", order: 2, image: IMAGE_A });
    const p = await prepare({ ...next, previous: first.out, previousKeys: [asKey(key)] });
    expect(p.firmware[BOARD]!.reused).toBe(true);
    expect(p.firmware[BOARD]!.why).toBe(
      "the image is 0.4.0-pre.1's: its manifest (first shipped in 0.4.0-pre.1, order 1) is signed again",
    );
    expect(indexOf(next.out).firmware[BOARD]).toMatchObject({
      firstShipped: "0.4.0-pre.1",
      order: 1,
    });
    await signDir(next.out, key, { dryRun: false });
    expect(manifestOf(next.out).equals(manifestOf(first.out))).toBe(true);
    expect((await verifyDir(next.out, [asKey(key)], { dryRun: false })).ok).toBe(true);
  });

  test("a changed image: a new manifest for this release", async () => {
    const next = built({ version: "0.4.0-pre.2", order: 2, image: IMAGE_B });
    const p = await prepare({ ...next, previous: first.out, previousKeys: [asKey(key)] });
    expect(p.firmware[BOARD]).toEqual({
      reused: false,
      why: "a new manifest (the image changed since 0.4.0-pre.1)",
    });
    expect(indexOf(next.out).firmware[BOARD]).toMatchObject({
      firstShipped: "0.4.0-pre.2",
      order: 2,
    });
  });

  test("a previous release on the other channel is not reused", async () => {
    const stable = built({ version: "0.4.0", order: 3, image: IMAGE_A });
    await prepare(stable);
    await signDir(stable.out, key, { dryRun: false });
    const next = built({ version: "0.4.1-pre.1", order: 4, image: IMAGE_A });
    // A pre-release key may not sign a stable index: check it with a key for both channels.
    const both = { public: key.public, channels: ["stable", "prerelease"] as const };
    const p = await prepare({ ...next, previous: stable.out, previousKeys: [both] });
    expect(p.firmware[BOARD]).toEqual({
      reused: false,
      why: "a new manifest (the previous release (0.4.0) is on the stable channel, not prerelease: firmware is compared within one channel)",
    });
    expect(indexOf(next.out).firmware[BOARD]).toMatchObject({
      firstShipped: "0.4.1-pre.1",
      order: 4,
    });
  });

  test("the previous release must be the one its tag names", async () => {
    const next = built({ version: "0.4.0-pre.2", order: 2 });
    await expect(
      prepare({
        ...next,
        previous: first.out,
        previousTag: "v0.4.0-pre.7",
        previousKeys: [asKey(key)],
      }),
    ).rejects.toThrow(
      "the release found as v0.4.0-pre.7 says it is 0.4.0-pre.1: its tag and its index disagree",
    );
  });

  test("a previous release no trusted key signed is refused", async () => {
    const next = built({ version: "0.4.0-pre.2", order: 2 });
    await expect(
      prepare({ ...next, previous: first.out, previousKeys: [asKey(randomKey())] }),
    ).rejects.toThrow("which is not one this hub trusts");
    await expect(prepare({ ...next, previous: first.out, previousKeys: [] })).rejects.toThrow(
      "the hub trusts no pre-release key yet",
    );
  });

  test("a previous release that is not older is refused", async () => {
    const next = built({ version: "0.4.0-pre.2", order: 1 });
    await expect(
      prepare({ ...next, previous: first.out, previousKeys: [asKey(key)] }),
    ).rejects.toThrow("has order 1, not below this one's 1");
  });

  test("a previous manifest that is not its index's image is refused", async () => {
    const broken = join(root, "previous-broken");
    cpSync(first.out, broken, { recursive: true });
    const other = built({ version: "0.4.0-pre.9", order: 9, image: IMAGE_B });
    await prepare(other);
    await signDir(other.out, key, { dryRun: false });
    cpSync(join(other.out, manifestFile(BOARD)), join(broken, manifestFile(BOARD)));
    const next = built({ version: "0.4.0-pre.2", order: 2, image: IMAGE_A });
    await expect(
      prepare({ ...next, previous: broken, previousKeys: [asKey(key)] }),
    ).rejects.toThrow("the manifest is for another image");
  });
});

describe("prepare refuses what the jobs did not build", () => {
  test("a hub packed from another commit", async () => {
    const b = built({ version: "0.4.0-pre.1", order: 1, commit: "cd".repeat(20) });
    await expect(prepare(b)).rejects.toThrow(
      `the hub was packed from ${"cd".repeat(20)}, not ${COMMIT}`,
    );
  });

  test("a Bun zip that is not the one flake.nix pins", async () => {
    const b = built({ version: "0.4.0-pre.1", order: 1 });
    writeFileSync(join(b.runtime, "bun-linux-aarch64.zip"), "another zip");
    await expect(prepare(b)).rejects.toThrow(
      "Bun for linux-arm64: bun-linux-aarch64.zip is not the zip flake.nix pins",
    );
  });

  test("an image that is not the one its .sha256 names, or no image", async () => {
    const b = built({ version: "0.4.0-pre.1", order: 1 });
    writeFileSync(join(b.firmware, `shrimp-firmware-${BOARD}.bin`), IMAGE_B);
    await expect(prepare(b)).rejects.toThrow("is not the image its .sha256 names");
    rmSync(b.firmware, { recursive: true });
    mkdirSync(b.firmware);
    await expect(prepare(b)).rejects.toThrow("no firmware image");
  });

  test("an image named for another board", async () => {
    const b = built({ version: "0.4.0-pre.1", order: 1 });
    rmSync(join(b.firmware, `shrimp-firmware-${BOARD}.bin.sha256`));
    const { renameSync } = await import("node:fs");
    renameSync(
      join(b.firmware, `shrimp-firmware-${BOARD}.bin`),
      join(b.firmware, "shrimp-firmware-s3-other.bin"),
    );
    await expect(prepare(b)).rejects.toThrow(
      "is named for s3-other, but its image is for c6-amoled-2.16",
    );
  });

  test("a tarball whose stamp is not the index's fails verify", async () => {
    const key = randomKey();
    const b = built({ version: "0.4.0-pre.1", order: 1, stampCommit: "ef".repeat(20) });
    await prepare(b);
    await signDir(b.out, key, { dryRun: true });
    const r = await verifyDir(b.out, [asKey(key)], { dryRun: true });
    expect(!r.ok && r.problems[0]).toContain("its RELEASE.json is not this release's");
  });
});

describe("the previous release's tags", () => {
  test("the newest release, the newest pre-release and the newest stable release", () => {
    expect(previousTags([])).toEqual({ newest: null, prerelease: null, stable: null });
    expect(previousTags(["v0.4.0-pre.2", "v0.4.0-pre.10", "v1.0.0-rc.1", "spike/1"])).toEqual({
      newest: "v0.4.0-pre.10",
      prerelease: "v0.4.0-pre.10",
      stable: null,
    });
    expect(previousTags(["v0.4.0-pre.12", "v0.4.0", "v0.3.0", "v0.4.1-pre.1"])).toEqual({
      newest: "v0.4.1-pre.1",
      prerelease: "v0.4.1-pre.1",
      stable: "v0.4.0",
    });
  });
});

describe("the hub's trusted keys", () => {
  test("the built-in lists: the keys made with the owner, each for its own channel", () => {
    const id = (k: Uint8Array) => createHash("sha256").update(k).digest("hex").slice(0, 16);
    const ids = hubTrustedKeys().map((k) => [id(k.public), k.channels]);
    expect(ids).toEqual([
      ["dbe1f727cdf35d68", ["stable"]],
      ["691c5b440f21e035", ["stable"]],
      ["28d601128a191949", ["prerelease"]],
    ]);
  });

  test("both lists, each key for its own channel (a rotation keeps the old key beside the new)", () => {
    const [stable, oldPre, newPre] = [randomKey(), randomKey(), randomKey()];
    const keys = hubTrustedKeys({
      stable: [stable.public],
      prerelease: [oldPre.public, newPre.public],
    });
    expect(keys.map((k) => [pub(k), k.channels])).toEqual([
      [pub(stable), ["stable"]],
      [pub(oldPre), ["prerelease"]],
      [pub(newPre), ["prerelease"]],
    ]);
  });
});

describe("publishable: in order, or not at all", () => {
  const index = (version: string, order: number, commit = COMMIT) =>
    ({
      format: "openshrimp/hub-v1",
      version,
      order,
      channel: version.includes("-pre.") ? "prerelease" : "stable",
      commit,
      protocol: 3,
      minHubOrder: 0,
      hub: { file: `openshrimp-hub-${version}.tar.gz`, size: 1, sha256: "11".repeat(32) },
      runtime: { bun: "1.4.2", targets: {} },
      firmware: {},
    }) as const;
  const at = (o: Partial<Parameters<typeof notPublishable>[0]>) =>
    notPublishable({
      index: index("0.4.0-pre.3", 3),
      remoteTags: ["v0.4.0-pre.1", "v0.4.0-pre.2"],
      newest: index("0.4.0-pre.2", 2, "cd".repeat(20)),
      commit: COMMIT,
      mainTip: COMMIT,
      ...o,
    });

  test("the next release after the newest, from main's tip", () => {
    expect(at({})).toBeNull();
    expect(at({ mainTip: null })).toBeNull();
  });

  test("the first release: order 1, no tag yet", () => {
    expect(at({ index: index("0.4.0-pre.1", 1), remoteTags: [], newest: null })).toBeNull();
    expect(at({ index: index("0.4.0-pre.1", 2), remoteTags: [], newest: null })).toBe(
      "the first release has order 1, not 2",
    );
  });

  test("an old run re-run after a newer release is refused (version and order)", () => {
    // Run A (pre.3, order 3) failed at publish; run B, for a newer commit, published pre.3 with
    // order 3 (no tag was left by A). A re-run of A finds the tag taken.
    expect(
      at({ remoteTags: ["v0.4.0-pre.2", "v0.4.0-pre.3"], newest: index("0.4.0-pre.3", 3) }),
    ).toBe("v0.4.0-pre.3 exists already");
    // A release whose version or order is not past the newest is refused, whatever its tag.
    const newer = index("0.4.0-pre.4", 3, "ef".repeat(20));
    expect(at({ remoteTags: ["v0.4.0-pre.4"], newest: newer })).toBe(
      "0.4.0-pre.3 is not newer than 0.4.0-pre.4, published already",
    );
    expect(
      at({
        index: index("0.4.0-pre.5", 3),
        remoteTags: ["v0.4.0-pre.4"],
        newest: newer,
      }),
    ).toBe("the order 3 is not one past 0.4.0-pre.4's 3");
    expect(at({ index: index("0.4.0-pre.3", 5) })).toBe(
      "the order 5 is not one past 0.4.0-pre.2's 2",
    );
  });

  test("main moved on, another commit, a tag that exists, an unread newest release", () => {
    expect(at({ mainTip: "ef".repeat(20) })).toBe(
      `main has moved on to ${"ef".repeat(20)}: only main's tip is released (the run for it releases this one's changes too)`,
    );
    expect(at({ commit: "ef".repeat(20), mainTip: "ef".repeat(20) })).toBe(
      `the release is built from ${COMMIT}, not this run's commit ${"ef".repeat(20)}`,
    );
    expect(at({ remoteTags: ["v0.4.0-pre.2", "v0.4.0-pre.3"] })).toBe(
      "v0.4.0-pre.3 exists already",
    );
    expect(at({ newest: null })).toBe("the newest release, v0.4.0-pre.2, was not read");
    expect(at({ newest: index("0.4.0-pre.1", 1) })).toBe(
      "the newest release tag is v0.4.0-pre.2, but the index read says 0.4.0-pre.1",
    );
  });

  test("tags not merged into this commit count too (all of the remote's)", () => {
    // A release tagged on a commit this one does not contain is still the newest.
    expect(
      at({ remoteTags: ["v0.4.0-pre.2", "v0.4.0-pre.9"], newest: index("0.4.0-pre.9", 9) }),
    ).toBe("0.4.0-pre.3 is not newer than 0.4.0-pre.9, published already");
  });
});

describe("the CLI", async () => {
  const said: string[] = [];
  const run = async (
    argv: string[],
    o: { seed?: string; stdin?: string; tags?: string[] } = {},
  ) => {
    const out: string[] = [];
    const err: string[] = [];
    const env: Record<string, string | undefined> = {};
    if (o.seed !== undefined) env[SEED_ENV] = o.seed;
    const io: Io = {
      env,
      stdin: async () => o.stdin ?? "",
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      tags: () => o.tags ?? [],
      trusted: () => [],
    };
    const code = await main(argv, io);
    said.push(...out, ...err);
    return { code, out: out.join("\n"), err: err.join("\n"), env };
  };
  const seedHex = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const key = keyOf(new Uint8Array(Buffer.from(seedHex, "hex")));
  const b = built({ version: "0.4.0-pre.1", order: 1, s3: buildTestImage({ chip: CHIP_S3 }) });

  for (const missing of [BOARD, BOARD_S3]) {
    test(`the workflow refuses to prepare or sign without ${missing}`, async () => {
      const one = built({
        version: "0.4.0-pre.2",
        order: 2,
        s3: buildTestImage({ chip: CHIP_S3 }),
      });
      const bin = join(one.firmware, `shrimp-firmware-${missing}.bin`);
      rmSync(bin);
      rmSync(bin + ".sha256", { force: true });
      const refused = { code: 1, err: `refused: missing firmware for ${missing}` };
      expect(
        await run([
          "prepare",
          "--hub",
          one.hub,
          "--firmware",
          one.firmware,
          "--runtime",
          one.runtime,
          "--commit",
          COMMIT,
          "--out",
          one.out,
        ]),
      ).toMatchObject(refused);
      expect(
        await run(["sign", one.out, "--for", "prerelease", "--dry-run"], { seed: seedHex }),
      ).toMatchObject(refused);
      expect(existsSync(join(one.out, SIG_FILE))).toBe(false);
    });
  }

  test("tags", async () => {
    expect(await run(["tags"])).toMatchObject({ code: 0, out: "newest=\nprerelease=\nstable=" });
    expect(await run(["tags"], { tags: ["v0.4.0-pre.3"] })).toMatchObject({
      code: 0,
      out: "newest=v0.4.0-pre.3\nprerelease=v0.4.0-pre.3\nstable=",
    });
  });

  test("prepare, sign (the seed from the environment, then gone from it), verify, files", async () => {
    const p = await run([
      "prepare",
      "--hub",
      b.hub,
      "--firmware",
      b.firmware,
      "--runtime",
      b.runtime,
      "--commit",
      COMMIT,
      "--out",
      b.out,
    ]);
    expect(p).toMatchObject({
      code: 0,
      out: `firmware-${BOARD}=new\nfirmware-${BOARD_S3}=new\nversion=0.4.0-pre.1`,
    });
    const s = await run(["sign", b.out, "--for", "prerelease", "--dry-run"], { seed: seedHex });
    expect(s.code).toBe(0);
    expect(s.env[SEED_ENV]).toBeUndefined();
    expect(s.err).toContain(`with key ${key.id}`);
    const v = await run(["verify", b.out, "--key", pub(key), "--dry-run"]);
    expect(v).toMatchObject({ code: 0, out: `key-id=${key.id}` });
    expect((await run(["verify", b.out, "--key", pub(key)])).code).toBe(1);
    expect(
      (await run(["files", b.out])).out.split("\n").map((f) => f.slice(b.out.length + 1)),
    ).toEqual([
      "release.json",
      "release.json.sig",
      "openshrimp-hub-0.4.0-pre.1.tar.gz",
      `shrimp-firmware-${BOARD}.bin`,
      `shrimp-firmware-${BOARD}.manifest`,
      `shrimp-firmware-${BOARD_S3}.bin`,
      `shrimp-firmware-${BOARD_S3}.manifest`,
    ]);
  });

  test("order: the previous release's, when its tag and index agree", async () => {
    expect(await run(["order", b.out, "--tag", "v0.4.0-pre.1", "--key", pub(key)])).toMatchObject({
      code: 0,
      out: "order=1\nversion=0.4.0-pre.1",
    });
    expect(await run(["order", b.out, "--tag", "v0.4.0-pre.7", "--key", pub(key)])).toMatchObject({
      code: 1,
      err: "refused: the release found as v0.4.0-pre.7 says it is 0.4.0-pre.1: its tag and its index disagree",
    });
    // --trusted: the hub's keys (none here).
    expect(await run(["order", b.out, "--tag", "v0.4.0-pre.1", "--trusted"])).toMatchObject({
      code: 1,
      err: "refused: no key to check the previous release with: the hub trusts no pre-release key yet",
    });
  });

  test("publishable: the tags of the remote, the newest release read and checked", async () => {
    const none = join(root, "remote-tags-none");
    writeFileSync(none, "");
    expect(
      await run([
        "publishable",
        b.out,
        "--remote-tags",
        none,
        "--key",
        pub(key),
        "--commit",
        COMMIT,
        "--main-tip",
        COMMIT,
      ]),
    ).toMatchObject({
      code: 0,
      err: "0.4.0-pre.1 (order 1) comes next: the first release, from main's tip.",
    });
    expect(
      await run([
        "publishable",
        b.out,
        "--remote-tags",
        none,
        "--key",
        pub(key),
        "--commit",
        COMMIT,
        "--main-tip",
        "ef".repeat(20),
      ]),
    ).toMatchObject({ code: 1 });
    // The release itself as the newest (a re-run after it was published): refused.
    const taken = join(root, "remote-tags-taken");
    writeFileSync(taken, "v0.4.0-pre.1\n");
    expect(
      await run([
        "publishable",
        b.out,
        "--remote-tags",
        taken,
        "--newest",
        b.out,
        "--key",
        pub(key),
        "--commit",
        COMMIT,
      ]),
    ).toMatchObject({
      code: 1,
      err: "refused: 0.4.0-pre.1 is not published: v0.4.0-pre.1 exists already.",
    });
    expect(await run(["tags", "--list", taken])).toMatchObject({
      code: 0,
      out: "newest=v0.4.0-pre.1\nprerelease=v0.4.0-pre.1\nstable=",
    });
  });

  test("the seed from stdin; one way only; a wrong seed", async () => {
    expect(
      (
        await run(["sign", b.out, "--for", "prerelease", "--dry-run", "--seed-stdin"], {
          stdin: seedHex,
        })
      ).code,
    ).toBe(0);
    expect(
      (
        await run(["sign", b.out, "--for", "prerelease", "--seed-stdin"], {
          stdin: seedHex,
          seed: seedHex,
        })
      ).code,
    ).toBe(2);
    expect((await run(["sign", b.out])).code).toBe(2);
    // The channel the key is for is said, and must be the folder's.
    expect((await run(["sign", b.out, "--dry-run"], { seed: seedHex })).code).toBe(2);
    expect((await run(["sign", b.out, "--for", "nightly"], { seed: seedHex })).code).toBe(2);
    expect(
      await run(["sign", b.out, "--for", "stable", "--dry-run"], { seed: seedHex }),
    ).toMatchObject({
      code: 1,
      err: "refused: release.json is a prerelease release, and this key is for stable releases",
    });
    expect(await run(["sign", b.out, "--for", "prerelease"], { seed: "nope" })).toMatchObject({
      code: 1,
      err: "a seed is 64 hex characters (32 bytes)",
    });
  });

  test("wrong calls", async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(["prepare", "--hub", b.hub])).code).toBe(2);
    // A previous release is always read with the tag it was found by.
    expect(
      (
        await run([
          "prepare",
          "--hub",
          b.hub,
          "--firmware",
          b.firmware,
          "--runtime",
          b.runtime,
          "--commit",
          COMMIT,
          "--out",
          join(root, "x"),
          "--previous",
          b.out,
          "--key",
          pub(key),
        ])
      ).code,
    ).toBe(2);
    expect((await run(["verify", b.out, "--key", "xyz"])).code).toBe(2);
    expect((await run(["verify", b.out, "--key", pub(key), "--trusted"])).code).toBe(2);
  });

  test("the seed is in nothing it said, nor in any file it wrote", () => {
    const all = said.join("\n").toLowerCase();
    expect(all).not.toContain(seedHex.toLowerCase());
    expect(all).not.toContain(Buffer.from(seedHex, "hex").toString("base64").toLowerCase());
    for (const f of readdirSync(b.out)) {
      const bytes = readFileSync(join(b.out, f));
      expect(bytes.includes(Buffer.from(seedHex, "hex"))).toBe(false);
      expect(bytes.toString("latin1").toLowerCase()).not.toContain(seedHex.slice(0, 16));
    }
  });
});
