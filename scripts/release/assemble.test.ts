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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readManifest } from "../../packages/protocol/src/index.ts";
import { buildTestImage } from "../../packages/hub/src/update/image.ts";
import {
  DRY_RUN_FILE,
  hubPrereleaseKeys,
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
  test("the newest release, and the newest pre-release", () => {
    expect(previousTags([])).toEqual({ newest: null, prerelease: null });
    expect(previousTags(["v0.4.0-pre.2", "v0.4.0-pre.10", "v1.0.0-rc.1", "spike/1"])).toEqual({
      newest: "v0.4.0-pre.10",
      prerelease: "v0.4.0-pre.10",
    });
    expect(previousTags(["v0.4.0-pre.12", "v0.4.0"])).toEqual({
      newest: "v0.4.0",
      prerelease: "v0.4.0-pre.12",
    });
  });
});

describe("the hub's trusted keys", () => {
  test("none while the hub has no key file, then its PRERELEASE_KEYS", async () => {
    expect(await hubPrereleaseKeys(join(root, "no-such-file.ts"))).toEqual([]);
    const k = randomKey();
    const file = join(root, "release-keys.ts");
    writeFileSync(
      file,
      `export const PRERELEASE_KEYS = [new Uint8Array(Buffer.from("${pub(k)}", "hex"))];\n`,
    );
    const keys = await hubPrereleaseKeys(file);
    expect(keys.map((x) => [pub(x), x.channels])).toEqual([[pub(k), ["prerelease"]]]);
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
      trusted: async () => [],
    };
    const code = await main(argv, io);
    said.push(...out, ...err);
    return { code, out: out.join("\n"), err: err.join("\n"), env };
  };
  const seedHex = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const key = keyOf(new Uint8Array(Buffer.from(seedHex, "hex")));
  const b = built({ version: "0.4.0-pre.1", order: 1 });

  test("tags", async () => {
    expect(await run(["tags"])).toMatchObject({ code: 0, out: "newest=\nprerelease=" });
    expect(await run(["tags"], { tags: ["v0.4.0-pre.3"] })).toMatchObject({
      code: 0,
      out: "newest=v0.4.0-pre.3\nprerelease=v0.4.0-pre.3",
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
    expect(p).toMatchObject({ code: 0, out: `firmware-${BOARD}=new\nversion=0.4.0-pre.1` });
    const s = await run(["sign", b.out, "--dry-run"], { seed: seedHex });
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

  test("the seed from stdin; one way only; a wrong seed", async () => {
    expect((await run(["sign", b.out, "--dry-run", "--seed-stdin"], { stdin: seedHex })).code).toBe(
      0,
    );
    expect(
      (await run(["sign", b.out, "--seed-stdin"], { stdin: seedHex, seed: seedHex })).code,
    ).toBe(2);
    expect((await run(["sign", b.out])).code).toBe(2);
    expect(await run(["sign", b.out], { seed: "nope" })).toMatchObject({
      code: 1,
      err: "a seed is 64 hex characters (32 bytes)",
    });
  });

  test("wrong calls", async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(["prepare", "--hub", b.hub])).code).toBe(2);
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
