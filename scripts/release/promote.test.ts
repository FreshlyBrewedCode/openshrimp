import { afterAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOARD_S3,
  CHIP_S3,
  readManifest,
  RELEASE_INDEX_FILE,
  RELEASE_SIG_FILE,
  verifyRelease,
  type ReleaseIndex,
} from "../../packages/protocol/src/index.ts";
import { FakeGitHub } from "../../packages/hub/src/update/fake-github.ts";
import { downloadVerified } from "../../packages/hub/src/update/fetch-verify.ts";
import { buildTestImage } from "../../packages/hub/src/update/image.ts";
import { checkManifest, TEST_RELEASE_KEY } from "../../packages/hub/src/update/manifest.ts";
import { trustedKeys, type ReleaseKeyLists } from "../../packages/hub/src/update/release-keys.ts";
import { findRelease, githubSource } from "../../packages/hub/src/update/releases.ts";
import { firmwareAsset, hubAsset } from "../../packages/hub/src/update/verified.ts";
import {
  INDEX_FILE,
  main,
  manifestFile,
  prepare,
  promote,
  promotion,
  Refused,
  releaseFiles,
  remoteTagNames,
  sameRelease,
  signaturesOf,
  applySignatures,
  SIG_FILE,
  signDir,
  verifyDir,
  wrongChannelKey,
  type Io,
  type PromotionInput,
} from "./assemble.ts";
import { entriesOf, restamp, tar, untar } from "./pack-hub.ts";
import { keyOf, SEED_ENV, type Key } from "./seed.ts";
import { signRelease } from "./sign.ts";

// A stable release from a pre-release (docs/agents/releases.md, "A stable release"), with keys
// made for the test and thrown away with it: a pre-release key, the stable primary and the
// stable spare. The chain the release workflows run, end to end: a pre-release assembled and
// signed, verified, promoted, signed by a stable key, and taken by the hub's own check and
// downloads (findRelease, downloadVerified) from a fake GitHub.

const root = mkdtempSync(join(tmpdir(), "openshrimp-promote-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BOARD = "c6-amoled-2.16";
const COMMIT = "ab".repeat(20);
const sha256 = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const randomKey = () => keyOf(crypto.getRandomValues(new Uint8Array(32)));
const hex = (k: { public: Uint8Array }) => Buffer.from(k.public).toString("hex");
const read = (f: string) => new Uint8Array(readFileSync(f));

const pre = randomKey();
const primary = randomKey();
const spare = randomKey();
const lists: ReleaseKeyLists = { stable: [primary.public, spare.public], prerelease: [pre.public] };
/** The keys the release tools check with (`--trusted`): each for its own channel. */
const trusted = trustedKeys("prerelease", lists);

const IMAGE = buildTestImage({ body: new Uint8Array([1, 2, 3]) });
const IMAGE_B = buildTestImage({ body: new Uint8Array([9, 8, 7, 6]) });

let n = 0;
const dir = (name: string) => join(root, `${name}-${++n}`);

/** The hub's tarball as pack-hub.ts lays it out (a few files and the stamp). */
function hubTarball(version: string, order: number, commit = COMMIT) {
  const stamp = {
    version,
    order,
    channel: version.includes("-pre.") ? "prerelease" : "stable",
    commit,
    protocol: 3,
    runtime: { bun: "1.4.2" },
  };
  const files = new Map([
    ["RELEASE.json", { data: Buffer.from(`${JSON.stringify(stamp, null, 2)}\n`), mode: 0o644 }],
    ["package.json", { data: Buffer.from('{ "name": "openshrimp" }\n'), mode: 0o644 }],
    ["packages/hub/src/cli.ts", { data: Buffer.from("console.log('hub');\n"), mode: 0o755 }],
    ["packages/app/dist/index.html", { data: Buffer.from("<!doctype html>\n"), mode: 0o644 }],
  ]);
  return {
    files,
    gz: Bun.gzipSync(tar(entriesOf(files, `openshrimp-hub-${version}`), 1765700000), { level: 9 }),
  };
}

/** A pre-release, assembled as the release workflow does (prepare) and signed by `key`. */
async function preRelease(
  version: string,
  order: number,
  o: { image?: Uint8Array; key?: Key; s3?: Uint8Array } = {},
) {
  const d = dir("built");
  const top = `openshrimp-hub-${version}`;
  const { gz } = hubTarball(version, order);
  mkdirSync(join(d, "hub"), { recursive: true });
  writeFileSync(join(d, "hub", `${top}.tar.gz`), gz);
  mkdirSync(join(d, "runtime"));
  const zip = new TextEncoder().encode("a stand-in for Bun's zip");
  writeFileSync(join(d, "runtime", "bun-linux-x64.zip"), zip);
  writeFileSync(
    join(d, "hub", `${top}.json`),
    JSON.stringify({
      version,
      order,
      channel: "prerelease",
      commit: COMMIT,
      protocol: 3,
      hub: { file: `${top}.tar.gz`, size: gz.length, sha256: sha256(gz) },
      runtime: {
        bun: "1.4.2",
        targets: {
          "linux-x64": {
            url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/bun-linux-x64.zip",
            sha256: sha256(zip),
          },
        },
      },
    }),
  );
  mkdirSync(join(d, "firmware"));
  writeFileSync(join(d, "firmware", `shrimp-firmware-${BOARD}.bin`), o.image ?? IMAGE);
  if (o.s3) writeFileSync(join(d, "firmware", `shrimp-firmware-${BOARD_S3}.bin`), o.s3);
  const out = join(d, "release");
  await prepare({
    hub: join(d, "hub"),
    firmware: join(d, "firmware"),
    runtime: join(d, "runtime"),
    commit: COMMIT,
    out,
  });
  await signDir(out, o.key ?? pre, { dryRun: false, channel: "prerelease", lists });
  return out;
}

const indexOf = (d: string) =>
  JSON.parse(readFileSync(join(d, INDEX_FILE), "utf8")) as ReleaseIndex;

/** The files a folder holds, as a fake GitHub release's assets. */
const assets = (d: string) =>
  Object.fromEntries(readdirSync(d).map((f) => [f, read(join(d, f))])) as Record<
    string,
    Uint8Array
  >;

describe("which pre-release may become stable, and as which", () => {
  const index = (version: string, order: number, commit = COMMIT) =>
    ({
      version,
      order,
      channel: version.includes("-pre.") ? "prerelease" : "stable",
      commit,
    }) as ReleaseIndex;
  const base: PromotionInput = {
    from: index("0.4.0-pre.3", 3),
    fromTag: "v0.4.0-pre.3",
    tagCommit: COMMIT,
    onMain: true,
    remoteTags: ["v0.4.0-pre.1", "v0.4.0-pre.2", "v0.4.0-pre.3"],
    newest: index("0.4.0-pre.3", 3),
    allowOlder: false,
  };
  const at = (o: Partial<PromotionInput>) => {
    const p = promotion({ ...base, ...o });
    return p.ok ? p : p.why;
  };

  test("the newest pre-release: its version without -pre.N, the order one past the newest", () => {
    expect(at({})).toEqual({ ok: true, version: "0.4.0", tag: "v0.4.0", order: 4 });
    // After a stable release, the next window's pre-releases are on the way to its next patch.
    expect(
      at({
        from: index("0.4.1-pre.2", 7),
        fromTag: "v0.4.1-pre.2",
        remoteTags: ["v0.4.0-pre.3", "v0.4.0", "v0.4.1-pre.1", "v0.4.1-pre.2"],
        newest: index("0.4.1-pre.2", 7),
      }),
    ).toEqual({ ok: true, version: "0.4.1", tag: "v0.4.1", order: 8 });
  });

  test("a chosen older pre-release only on purpose; it still comes after every release", () => {
    const older = { from: index("0.4.0-pre.2", 2), fromTag: "v0.4.0-pre.2" };
    expect(at(older)).toBe(
      "v0.4.0-pre.3 is newer than v0.4.0-pre.2: promote the newest pre-release, or allow the one just before it on purpose (hubs on the pre-release channel would go back to its code)",
    );
    // Only the one just before the newest: data is promised readable one release back, no more.
    expect(at({ from: index("0.4.0-pre.1", 1), fromTag: "v0.4.0-pre.1", allowOlder: true })).toBe(
      "only the pre-release just before the newest (v0.4.0-pre.2) may be made stable on purpose, not v0.4.0-pre.1: hubs on the pre-release channel would go back further than the one release whose data the newest promises to keep readable",
    );
    expect(at({ ...older, allowOlder: true })).toEqual({
      ok: true,
      version: "0.4.0",
      tag: "v0.4.0",
      order: 4,
    });
    // A raised base: 0.4.0 would sort below 0.5.0-pre.4, and its order above it.
    expect(
      at({
        from: index("0.4.0-pre.3", 3),
        fromTag: "v0.4.0-pre.3",
        allowOlder: true,
        remoteTags: [...base.remoteTags, "v0.5.0-pre.4"],
        newest: index("0.5.0-pre.4", 4),
      }),
    ).toBe(
      "0.4.0 would not be the newest release: 0.5.0-pre.4 is above it (a stable release comes after every release before it)",
    );
  });

  test("a newest release whose order jumped too far is not built on", () => {
    expect(at({ newest: index("0.4.0-pre.3", 3 + 10_001) })).toBe(
      "the newest release, 0.4.0-pre.3: its order 10004 is more than 10000 above the newest order known (3): releases count up one by one, so this is not taken",
    );
  });

  test("a run again after publishing, and a version not above the last stable release", () => {
    expect(at({ remoteTags: [...base.remoteTags, "v0.4.0"], newest: index("0.4.0", 4) })).toBe(
      "v0.4.0 exists already: a stable release is made once (was it published before?)",
    );
    expect(
      at({
        from: index("0.3.0-pre.9", 2),
        fromTag: "v0.3.0-pre.9",
        allowOlder: true,
        remoteTags: [...base.remoteTags, "v0.3.0-pre.9", "v0.3.5"],
      }),
    ).toBe("0.3.0 is not above the last stable release, v0.3.5");
  });

  test("only a published pre-release of main, found by its own tag", () => {
    expect(at({ onMain: false })).toBe(
      `${COMMIT}, which v0.4.0-pre.3 was built from, is not on main`,
    );
    expect(at({ tagCommit: "cd".repeat(20) })).toBe(
      `v0.4.0-pre.3 points at ${"cd".repeat(20)}, but its index says it was built from ${COMMIT}`,
    );
    expect(at({ fromTag: "v0.4.0-pre.2" })).toBe(
      "the release found as v0.4.0-pre.2 says it is 0.4.0-pre.3",
    );
    expect(at({ remoteTags: ["v0.4.0-pre.1"], newest: index("0.4.0-pre.1", 1) })).toBe(
      "v0.4.0-pre.3 is not a published release",
    );
    expect(at({ from: index("0.4.0", 3), fromTag: "v0.4.0" })).toBe("0.4.0 is not a pre-release");
    expect(at({ newest: null })).toBe("the newest release was not read");
    expect(at({ newest: index("0.4.0-pre.2", 2) })).toBe(
      "the newest release tag is v0.4.0-pre.3, but the index read says 0.4.0-pre.2",
    );
  });
});

describe("the hub's tarball, stamped again (nothing rebuilt)", () => {
  test("every file the same bytes and mode, the stamp and the folder the stable release's", async () => {
    const { files, gz } = hubTarball("0.4.0-pre.3", 3);
    const r = await restamp(gz, { version: "0.4.0", order: 4 });
    expect(r.file).toBe("openshrimp-hub-0.4.0.tar.gz");
    expect(r.from).toMatchObject({ version: "0.4.0-pre.3", order: 3, channel: "prerelease" });
    expect(r.stamp).toEqual({
      version: "0.4.0",
      order: 4,
      channel: "stable",
      commit: COMMIT,
      protocol: 3,
      runtime: { bun: "1.4.2" },
    });
    const back = untar(Bun.gunzipSync(r.tarball));
    expect(back.mtime).toBe(1765700000);
    const got = new Map(
      back.entries.filter((e) => e.data).map((e) => [e.path, { data: e.data!, mode: e.mode }]),
    );
    expect([...got.keys()].sort()).toEqual(
      [...files.keys()].map((p) => `openshrimp-hub-0.4.0/${p}`).sort(),
    );
    for (const [p, f] of files) {
      if (p === "RELEASE.json") continue;
      const g = got.get(`openshrimp-hub-0.4.0/${p}`)!;
      expect(Buffer.compare(g.data, f.data)).toBe(0);
      expect(g.mode).toBe(f.mode);
    }
    // The same pre-release always gives the same bytes.
    const again = await restamp(gz, { version: "0.4.0", order: 4 });
    expect(sha256(again.tarball)).toBe(sha256(r.tarball));
  });

  test("refused: a tarball pack-hub.ts did not make, one whose folder is not its stamp's", async () => {
    const { files } = hubTarball("0.4.0-pre.3", 3);
    // Entries out of order: it does not pack to the same bytes.
    const entries = entriesOf(files, "openshrimp-hub-0.4.0-pre.3").reverse();
    await expect(
      restamp(Bun.gzipSync(tar(entries, 1)), { version: "0.4.0", order: 4 }),
    ).rejects.toThrow("the tarball is not one pack-hub.ts made");
    const wrongTop = Bun.gzipSync(tar(entriesOf(files, "openshrimp-hub-0.3.0"), 1));
    await expect(restamp(wrongTop, { version: "0.4.0", order: 4 })).rejects.toThrow(
      "the tarball's folder openshrimp-hub-0.3.0 is not its stamp's version 0.4.0-pre.3",
    );
    await expect(
      restamp(new Uint8Array([1, 2, 3]), { version: "0.4.0", order: 4 }),
    ).rejects.toThrow("the tarball is not gzip");
  });
});

describe("a pre-release made stable, and taken by a hub on the stable channel", async () => {
  const from = await preRelease("0.4.0-pre.3", 3);
  const fromIndex = indexOf(from);
  const out = dir("stable");
  const p = await promote({
    from,
    fromTag: "v0.4.0-pre.3",
    fromKeys: trusted,
    dryRun: false,
    tagCommit: COMMIT,
    onMain: true,
    remoteTags: ["v0.4.0-pre.1", "v0.4.0-pre.2", "v0.4.0-pre.3"],
    newest: fromIndex,
    previous: null,
    allowOlder: false,
    out,
  });

  test("the stable index: the pre-release's files, its commit, the next order", () => {
    expect(p.index).toMatchObject({
      version: "0.4.0",
      order: 4,
      channel: "stable",
      commit: COMMIT,
      protocol: fromIndex.protocol,
      minHubOrder: fromIndex.minHubOrder,
      runtime: fromIndex.runtime,
      hub: { file: "openshrimp-hub-0.4.0.tar.gz" },
      firmware: {
        [BOARD]: { ...fromIndex.firmware[BOARD], firstShipped: "0.4.0", order: 4 },
      },
    });
    // The image is the bytes the pre-release carried, not a build of its own.
    expect(
      Buffer.compare(
        read(join(out, `shrimp-firmware-${BOARD}.bin`)),
        read(join(from, `shrimp-firmware-${BOARD}.bin`)),
      ),
    ).toBe(0);
    expect(p.firmware[BOARD]!.why).toBe(
      "the image 0.4.0-pre.3 carried (the same bytes), a new stable manifest (no previous release)",
    );
    expect(readdirSync(out).sort()).toEqual(
      [
        INDEX_FILE,
        "openshrimp-hub-0.4.0.tar.gz",
        `shrimp-firmware-${BOARD}.bin`,
        manifestFile(BOARD),
      ].sort(),
    );
  });

  test("the pre-release key never signs it; a stable key does", async () => {
    const copy = dir("by-pre");
    cpSync(out, copy, { recursive: true });
    await expect(signDir(copy, pre, { dryRun: false, channel: "stable", lists })).rejects.toThrow(
      `key ${pre.id} is a pre-release key: it never signs for the stable channel`,
    );
    // Nor would a stable key sign a pre-release.
    expect(wrongChannelKey(primary, "prerelease", lists)).toBe(
      `key ${primary.id} is a stable key: it signs stable releases only`,
    );
    expect(wrongChannelKey(spare, "stable", lists)).toBeNull();
    await signDir(out, spare, { dryRun: false, channel: "stable", lists });
    const v = await verifyDir(out, trustedKeys("stable", lists), { dryRun: false });
    expect(v.ok && [v.index.version, v.keyId]).toEqual(["0.4.0", spare.id]);
  });

  test("the firmware manifest carries the stable key's signature, the stable release's fields", () => {
    const m = checkManifest(read(join(out, manifestFile(BOARD))), { release: lists.stable });
    expect(m.ok && [m.manifest.version, m.manifest.order]).toEqual(["0.4.0", 4]);
    // Only the stable keys vouch for it: the pre-release key does not.
    expect(checkManifest(read(join(out, manifestFile(BOARD))), { release: [pre.public] }).ok).toBe(
      false,
    );
  });

  test("the hub's check finds it on the stable channel and downloads every file it names", async () => {
    const g = new FakeGitHub();
    g.add({ version: "0.4.0-pre.3", prerelease: true, files: assets(from) });
    g.add({ version: "0.4.0", prerelease: false, files: assets(out) });
    for (const channel of ["stable", "prerelease"] as const) {
      const found = await findRelease({
        source: githubSource({ version: "0.0.0-dev", cache: null, policy: { fetch: g.fetch } }),
        channel,
        keys: trustedKeys(channel, lists),
        seen: {},
      });
      expect(found.kind === "found" && [found.index.version, found.keyId]).toEqual([
        "0.4.0",
        spare.id,
      ]);
      if (found.kind !== "found") continue;
      const to = dir("downloads");
      mkdirSync(to);
      const hub = await downloadVerified(hubAsset(found.index), join(to, "hub.tar.gz"), {
        fetch: g.fetch,
      });
      expect(hub.sha256).toBe(p.index.hub.sha256);
      const fw = await downloadVerified(firmwareAsset(found.index, BOARD)!, join(to, "fw.bin"), {
        fetch: g.fetch,
      });
      expect(fw.sha256).toBe(sha256(IMAGE));
    }
  });

  test("refused on the stable channel: signed by the pre-release key or the TEST key", async () => {
    const bytes = read(join(out, RELEASE_INDEX_FILE));
    const byPre = signRelease(bytes, pre);
    const onStable = await verifyRelease(bytes, byPre, trustedKeys("stable", lists));
    expect(onStable).toMatchObject({ ok: false, error: "unknown-key" });
    // Even where a hub knows the pre-release key, it is not one that may sign for stable.
    const onPre = await verifyRelease(bytes, byPre, trustedKeys("prerelease", lists));
    expect(onPre).toMatchObject({ ok: false, error: "channel" });
    const g = new FakeGitHub();
    g.add({
      version: "0.4.0",
      prerelease: false,
      files: { ...assets(out), [RELEASE_SIG_FILE]: byPre },
    });
    const found = await findRelease({
      source: githubSource({ version: "0.0.0-dev", cache: null, policy: { fetch: g.fetch } }),
      channel: "stable",
      keys: trustedKeys("stable", lists),
      seen: {},
    });
    expect(found.kind).toBe("refused");
    // The firmware's TEST release key, listed or not, never signs or verifies a release.
    const testKey = { seed: new Uint8Array(32), public: TEST_RELEASE_KEY, id: "5bb8534e5eeee865" };
    await expect(signDir(dir("x"), testKey, { dryRun: false })).rejects.toThrow("is a test key");
    expect(
      await verifyRelease(
        bytes,
        new Uint8Array([...Buffer.from(testKey.id, "hex"), ...new Uint8Array(64)]),
        [{ public: TEST_RELEASE_KEY, channels: ["stable"] }],
      ),
    ).toMatchObject({ ok: false, error: "test-key" });
  });

  test("signed by the primary instead: taken too (a hub trusts both)", async () => {
    const copy = dir("by-primary");
    cpSync(out, copy, { recursive: true });
    await signDir(copy, primary, { dryRun: false, channel: "stable", lists });
    const v = await verifyDir(copy, trustedKeys("stable", lists), { dryRun: false });
    expect(v.ok && v.keyId).toBe(primary.id);
  });

  test("the next stable release keeps an unchanged image's manifest; a changed one gets its own", async () => {
    const prevStable = {
      dir: out,
      index: indexOf(out),
      key: { public: spare.public, channels: ["stable"] as const },
    };
    const s3 = buildTestImage({ chip: CHIP_S3 });
    const next = await preRelease("0.4.1-pre.1", 5, { s3 });
    const both = dir("stable");
    const same = await promote({
      from: next,
      fromTag: "v0.4.1-pre.1",
      fromKeys: trusted,
      dryRun: false,
      tagCommit: COMMIT,
      onMain: true,
      remoteTags: ["v0.4.0-pre.3", "v0.4.0", "v0.4.1-pre.1"],
      newest: indexOf(next),
      previous: prevStable,
      allowOlder: false,
      out: both,
    });
    expect(same.index.firmware[BOARD]).toMatchObject({ firstShipped: "0.4.0", order: 4 });
    expect(same.firmware[BOARD]!.reused).toBe(true);
    expect(same.index.firmware[BOARD_S3]).toMatchObject({ firstShipped: "0.4.1", order: 6 });
    await signDir(both, spare, { dryRun: false, channel: "stable", lists });
    expect(read(join(both, manifestFile(BOARD)))).toEqual(read(join(out, manifestFile(BOARD))));
    expect(read(join(both, `shrimp-firmware-${BOARD_S3}.bin`))).toEqual(new Uint8Array(s3));
    expect((await verifyDir(both, trustedKeys("stable", lists), { dryRun: false })).ok).toBe(true);
    const changed = await preRelease("0.4.1-pre.1", 5, { image: IMAGE_B });
    const other = await promote({
      from: changed,
      fromTag: "v0.4.1-pre.1",
      fromKeys: trusted,
      dryRun: false,
      tagCommit: COMMIT,
      onMain: true,
      remoteTags: ["v0.4.0-pre.3", "v0.4.0", "v0.4.1-pre.1"],
      newest: indexOf(changed),
      previous: prevStable,
      allowOlder: false,
      out: dir("stable"),
    });
    expect(other.index.firmware[BOARD]).toMatchObject({ firstShipped: "0.4.1", order: 6 });
  });

  test("refused: a pre-release a file of which is not its index's, or signed by an unknown key", async () => {
    const tampered = dir("tampered");
    cpSync(from, tampered, { recursive: true });
    writeFileSync(join(tampered, `shrimp-firmware-${BOARD}.bin`), IMAGE_B);
    const o = {
      fromTag: "v0.4.0-pre.3",
      fromKeys: trusted,
      dryRun: false,
      tagCommit: COMMIT,
      onMain: true,
      remoteTags: ["v0.4.0-pre.3"],
      newest: fromIndex,
      previous: null,
      allowOlder: false,
    };
    await expect(promote({ ...o, from: tampered, out: dir("stable") })).rejects.toThrow(
      `shrimp-firmware-${BOARD}.bin is not the file the index names`,
    );
    const other = await preRelease("0.4.0-pre.3", 3, { key: randomKey() });
    await expect(promote({ ...o, from: other, out: dir("stable") })).rejects.toThrow(
      "which is not one this hub trusts",
    );
    // A stable release found where a pre-release was asked for is not promoted.
    await expect(
      promote({ ...o, from: out, fromTag: "v0.4.0", out: dir("stable") }),
    ).rejects.toBeInstanceOf(Refused);
  });
});

describe("the CLI: promote reads the tag and main from git", async () => {
  // A clone: main with two commits, the pre-release tagged on the first; a branch off main.
  const repo = dir("repo");
  mkdirSync(repo);
  const g = (args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", repo, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.invalid",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.invalid",
      },
    });
    return { code: r.exitCode ?? 1, out: r.stdout.toString() };
  };
  g(["init", "-q", "-b", "main"]);
  g(["commit", "-q", "--allow-empty", "-m", "one"]);
  const first = g(["rev-parse", "HEAD"]).out.trim();
  g(["tag", "v0.4.0-pre.3"]);
  g(["commit", "-q", "--allow-empty", "-m", "two"]);
  g(["checkout", "-q", "-b", "side", first]);
  g(["commit", "-q", "--allow-empty", "-m", "side"]);
  const side = g(["rev-parse", "HEAD"]).out.trim();
  g(["checkout", "-q", "main"]);

  /** A signed pre-release built from `commit` (prepare checks the hub's part names it). */
  async function preFrom(commit: string, key: Key = pre) {
    const d = await preRelease("0.4.0-pre.3", 3, { key, s3: buildTestImage({ chip: CHIP_S3 }) });
    const index = indexOf(d);
    const edited = new TextEncoder().encode(`${JSON.stringify({ ...index, commit }, null, 2)}\n`);
    writeFileSync(join(d, INDEX_FILE), edited);
    writeFileSync(join(d, SIG_FILE), signRelease(edited, key));
    return d;
  }
  // The tarball's stamp names COMMIT; the index names the clone's commit: restamp keeps the
  // stamp's, and verify compares them. Make the stamp agree by packing for that commit.
  async function preAt(commit: string, key: Key = pre) {
    const d = await preFrom(commit, key);
    const index = indexOf(d);
    const { gz } = hubTarball("0.4.0-pre.3", 3, commit);
    writeFileSync(join(d, index.hub.file), gz);
    const fixed = { ...index, hub: { ...index.hub, size: gz.length, sha256: sha256(gz) } };
    const bytes = new TextEncoder().encode(`${JSON.stringify(fixed, null, 2)}\n`);
    writeFileSync(join(d, INDEX_FILE), bytes);
    writeFileSync(join(d, SIG_FILE), signRelease(bytes, key));
    return d;
  }

  const tags = (list: string[]) => {
    const f = dir("tags");
    writeFileSync(f, `${list.join("\n")}\n`);
    return f;
  };
  const run = async (argv: string[], o: { seed?: string } = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const env: Record<string, string | undefined> = {};
    if (o.seed !== undefined) env[SEED_ENV] = o.seed;
    const io: Io = {
      env,
      stdin: async () => "",
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      trusted: () => trusted,
      lists,
      git: g,
    };
    return { code: await main(argv, io), out: out.join("\n"), err: err.join("\n") };
  };

  test("a published pre-release on main: made stable, its outputs for the workflow", async () => {
    const from = await preAt(first);
    const out = dir("stable");
    const r = await run([
      "promote",
      from,
      "--tag",
      "v0.4.0-pre.3",
      "--out",
      out,
      "--remote-tags",
      tags(["v0.4.0-pre.3"]),
      "--newest",
      from,
      "--main",
      "main",
    ]);
    expect(r).toMatchObject({
      code: 0,
      out: `firmware-${BOARD}=new\nfirmware-${BOARD_S3}=new\nversion=0.4.0\ntag=v0.4.0\norder=4\nfrom=v0.4.0-pre.3\ncommit=${first}`,
    });
    // Then signed for stable with the spare's seed, and checked with the hub's keys.
    const seed = Buffer.from(spare.seed).toString("hex");
    expect((await run(["sign", out, "--for", "stable"], { seed })).code).toBe(0);
    expect(await run(["verify", out, "--trusted"])).toMatchObject({
      code: 0,
      out: `key-id=${spare.id}`,
    });
    // The pre-release key's seed is refused for it.
    const preSeed = Buffer.from(pre.seed).toString("hex");
    expect(await run(["sign", out, "--for", "stable"], { seed: preSeed })).toMatchObject({
      code: 1,
      err: `refused: key ${pre.id} is a pre-release key: it never signs for the stable channel`,
    });
    // A run again once it is published: the stable tag exists.
    expect(
      await run([
        "promote",
        from,
        "--tag",
        "v0.4.0-pre.3",
        "--out",
        dir("stable"),
        "--remote-tags",
        tags(["v0.4.0-pre.3", "v0.4.0"]),
        "--newest",
        out,
        "--main",
        "main",
      ]),
    ).toMatchObject({
      code: 1,
      err: "refused: v0.4.0-pre.3 is not made stable: v0.4.0 exists already: a stable release is made once (was it published before?)",
    });
    // And `publishable` (the publish job's last check) says the same.
    expect(
      await run([
        "publishable",
        out,
        "--remote-tags",
        tags(["v0.4.0-pre.3", "v0.4.0"]),
        "--newest",
        out,
        "--trusted",
        "--commit",
        first,
      ]),
    ).toMatchObject({ code: 1, err: "refused: 0.4.0 is not published: v0.4.0 exists already." });
    expect(
      await run([
        "publishable",
        out,
        "--remote-tags",
        tags(["v0.4.0-pre.3"]),
        "--newest",
        from,
        "--trusted",
        "--commit",
        first,
      ]),
    ).toMatchObject({ code: 0 });
  });

  test("refused: a commit not on main, a tag not in the clone, --key outside a dry run", async () => {
    const off = await preAt(side);
    // The tag v0.4.0-pre.3 is on `first`; this pre-release says `side`.
    expect(
      (
        await run([
          "promote",
          off,
          "--tag",
          "v0.4.0-pre.3",
          "--out",
          dir("stable"),
          "--remote-tags",
          tags(["v0.4.0-pre.3"]),
          "--newest",
          off,
          "--main",
          "main",
        ])
      ).err,
    ).toContain(`v0.4.0-pre.3 points at ${first}, but its index says it was built from ${side}`);
    g(["tag", "-f", "v0.4.0-pre.3", side]);
    expect(
      (
        await run([
          "promote",
          off,
          "--tag",
          "v0.4.0-pre.3",
          "--out",
          dir("stable"),
          "--remote-tags",
          tags(["v0.4.0-pre.3"]),
          "--newest",
          off,
          "--main",
          "main",
        ])
      ).err,
    ).toContain(`${side}, which v0.4.0-pre.3 was built from, is not on main`);
    g(["tag", "-f", "v0.4.0-pre.3", first]);
    const from = await preAt(first);
    expect(
      await run([
        "promote",
        from,
        "--tag",
        "v0.4.0-pre.9",
        "--out",
        dir("stable"),
        "--remote-tags",
        tags(["v0.4.0-pre.3"]),
        "--newest",
        from,
        "--main",
        "main",
      ]),
    ).toMatchObject({ code: 1, err: "refused: there is no tag v0.4.0-pre.9 in this clone" });
    expect(
      (
        await run([
          "promote",
          from,
          "--tag",
          "v0.4.0-pre.3",
          "--out",
          dir("stable"),
          "--remote-tags",
          tags(["v0.4.0-pre.3"]),
          "--key",
          hex(pre),
        ])
      ).code,
    ).toBe(2);
  });

  test("a dry run: this run's pre-release, its throwaway key, no tag yet", async () => {
    const throwaway = randomKey();
    const from = await preAt(first, throwaway);
    writeFileSync(join(from, "DRY-RUN.txt"), "a dry run\n");
    const out = dir("stable");
    const r = await run([
      "promote",
      from,
      "--tag",
      "v0.4.0-pre.4",
      "--out",
      out,
      "--remote-tags",
      tags([]),
      "--dry-run",
      "--key",
      hex(throwaway),
      "--main",
      "main",
    ]);
    // The index says 0.4.0-pre.3: the tag it is promoted as must be its own.
    expect(r.code).toBe(1);
    const ok = await run([
      "promote",
      from,
      "--tag",
      "v0.4.0-pre.3",
      "--out",
      out,
      "--remote-tags",
      tags([]),
      "--dry-run",
      "--key",
      hex(throwaway),
      "--main",
      "main",
    ]);
    expect(ok).toMatchObject({ code: 0 });
    expect(ok.out).toContain("version=0.4.0\ntag=v0.4.0\norder=4");
    // The dry run's own note is not carried into the stable folder.
    expect(readdirSync(out)).not.toContain("DRY-RUN.txt");
    expect(
      releaseFiles(indexOf(out))
        .filter((f) => f !== SIG_FILE)
        .sort(),
    ).toEqual(readdirSync(out).sort());
    const stableThrowaway = randomKey();
    expect(
      (
        await run(["sign", out, "--for", "stable", "--dry-run"], {
          seed: Buffer.from(stableThrowaway.seed).toString("hex"),
        })
      ).code,
    ).toBe(0);
    expect(
      await run(["verify", out, "--stable-key", hex(stableThrowaway), "--dry-run"]),
    ).toMatchObject({ code: 0, out: `key-id=${stableThrowaway.id}` });
    // The throwaway stable key given as a pre-release key does not verify a stable index.
    expect((await run(["verify", out, "--key", hex(stableThrowaway), "--dry-run"])).code).toBe(1);
    const m = readManifest(read(join(out, manifestFile(BOARD))));
    expect(m.ok && m.manifest.version).toBe("0.4.0");
  });
});

describe("tag names from the remote: exact names only", () => {
  test("a tag inside another ref's name is not a release tag", () => {
    const listed = [
      `${"a".repeat(40)}\trefs/tags/v0.4.0-pre.3`,
      `${"b".repeat(40)}\trefs/tags/x/refs/tags/v9.9.9`,
      `${"c".repeat(40)}\trefs/tags/v0.4.0`,
      `${"d".repeat(40)}\trefs/tags/v0.4.0^{}`,
      `${"e".repeat(40)}\trefs/heads/v1.0.0`,
      "v0.3.0",
      "x/v0.9.0",
      "",
    ].join("\n");
    expect(remoteTagNames(listed)).toEqual(["v0.4.0-pre.3", "v0.4.0", "v0.3.0"]);
  });
});

describe("the signing job and the publishing job: only signatures pass between them", async () => {
  const s3 = buildTestImage({ chip: CHIP_S3 });
  const from = await preRelease("0.4.0-pre.3", 3, { s3 });
  const opts = {
    fromTag: "v0.4.0-pre.3",
    fromKeys: trusted,
    dryRun: false,
    tagCommit: COMMIT,
    onMain: true,
    remoteTags: ["v0.4.0-pre.3"],
    newest: indexOf(from),
    previous: null,
    allowOlder: false,
  };
  // The reviewed artifact (signed by a throwaway key) and the folder made again in the job.
  const reviewed = dir("reviewed");
  await promote({ ...opts, from, out: reviewed });
  await signDir(reviewed, randomKey(), { dryRun: true, channel: "stable", lists });
  const fresh = dir("fresh");
  await promote({ ...opts, from, out: fresh });

  test("made again, the promotion gives the same release; a changed byte is found", () => {
    expect(sameRelease(reviewed, fresh)).toEqual([]);
    const changed = dir("changed");
    cpSync(fresh, changed, { recursive: true });
    const tb = join(changed, "openshrimp-hub-0.4.0.tar.gz");
    const bytes = read(tb);
    bytes[bytes.length - 1] = bytes.at(-1)! ^ 1;
    writeFileSync(tb, bytes);
    expect(sameRelease(reviewed, changed)).toEqual(["openshrimp-hub-0.4.0.tar.gz differs"]);
    writeFileSync(join(changed, "extra.txt"), "x");
    expect(sameRelease(reviewed, changed)).toContain(
      `extra.txt in ${changed} is not a file of the release`,
    );
  });

  test("signed in one folder, put onto the other, verified with the hub's keys", async () => {
    await signDir(fresh, primary, { dryRun: false, channel: "stable", lists });
    const sigs = signaturesOf(fresh);
    expect(sigs).not.toContain(Buffer.from(primary.seed).toString("hex"));
    applySignatures(reviewed, sigs);
    expect(readdirSync(reviewed)).not.toContain("DRY-RUN.txt");
    const v = await verifyDir(reviewed, trustedKeys("stable", lists), { dryRun: false });
    expect(v.ok && v.keyId).toBe(primary.id);
  });

  test("signatures for other files, or a manifest with other fields, are refused", async () => {
    const other = await preRelease("0.4.0-pre.3", 3, { image: IMAGE_B, s3 });
    const elsewhere = dir("elsewhere");
    await promote({ ...opts, from: other, newest: indexOf(other), out: elsewhere });
    await signDir(elsewhere, primary, { dryRun: false, channel: "stable", lists });
    expect(() => applySignatures(reviewed, signaturesOf(elsewhere))).toThrow(
      "the signed manifest is not this folder's (its fields differ)",
    );
    const bad = Buffer.from(JSON.stringify({ "release.json.sig": "AA==" })).toString("base64");
    expect(() => applySignatures(reviewed, bad)).toThrow("the signatures name release.json.sig");
  });
});
