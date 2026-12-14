import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOARD_C6,
  firmwareFiles,
  RELEASE_INDEX_FILE,
  RELEASE_SIG_FILE,
  type ReleaseChannel,
} from "@openshrimp/protocol";
import { FakeGitHub, fixtureKey, makeRelease, type FixtureKey } from "./fake-github.ts";
import { checkManifest, keyIdOf, publicKeyOf } from "./manifest.ts";
import type { ReleaseKeyLists } from "./release-keys.ts";
import { promoteFirmware, stagedDir, stageFirmware, STAGED_DIR } from "./stage.ts";
import { verifyIndex } from "./verified.ts";

// Staging a release's firmware for the system update (#237): a pre-release's is re-signed by
// this hub's key (no shrimp trusts the pre-release key), a stable one's goes out as the release
// key signed it, and nothing else is staged. All keys are made here, except the protocol's TEST
// key (its seed is in the repository), which is refused.

const fw = firmwareFiles(BOARD_C6);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-stage-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

/** The manifest vectors' "release" key: a TEST key (its id is in TEST_KEY_IDS). */
function testKey(): FixtureKey {
  const vectors = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../../crates/shrimp-manifest/tests/vectors.json"),
      "utf8",
    ),
  ) as { release: { seed: string } };
  const seed = new Uint8Array(Buffer.from(vectors.release.seed, "hex"));
  const pub = publicKeyOf(seed);
  return { seed, public: pub, id: Buffer.from(keyIdOf(pub)).toString("hex") };
}

/**
 * A release on a fake GitHub, its index verified with `key` on its channel; `manifestBy` signs
 * the firmware's manifest instead (the image is the same: it depends on the version only).
 */
async function setup(o: {
  version: string;
  channel: ReleaseChannel;
  key: FixtureKey;
  keys: ReleaseKeyLists;
  manifestBy?: FixtureKey;
  manifestOf?: string;
  served?: Record<string, Uint8Array>;
  /** The channel the hub follows (default: the release's). */
  following?: ReleaseChannel;
}) {
  const files = makeRelease({ version: o.version, order: 2, channel: o.channel, key: o.key });
  if (o.manifestBy || o.manifestOf) {
    const other = makeRelease({
      version: o.manifestOf ?? o.version,
      order: 2,
      channel: o.channel,
      key: o.manifestBy ?? o.key,
    });
    files[fw.manifest] = other[fw.manifest]!;
  }
  Object.assign(files, o.served);
  const github = new FakeGitHub();
  github.add({ version: o.version, prerelease: o.channel === "prerelease", files });
  const v = await verifyIndex(files[RELEASE_INDEX_FILE]!, files[RELEASE_SIG_FILE]!, [
    { public: o.key.public, channels: [o.channel] },
  ]);
  if (!v.ok) throw new Error(v.message);
  const firmwareDir = join(temp(), "firmware");
  const hub = fixtureKey();
  let asked = 0;
  const stage = (testKeys = false) =>
    stageFirmware({
      index: v.index,
      firmwareDir,
      keys: o.keys,
      channel: o.following ?? o.channel,
      hubKey: async () => {
        asked++;
        return hub;
      },
      policy: { fetch: github.fetch },
      ...(testKeys ? { testKeys } : {}),
    });
  return { files, firmwareDir, hub, stage, asked: () => asked };
}

describe("staging a release's firmware", () => {
  test("a pre-release: checked with the pre-release key, then signed again with this hub's key", async () => {
    const pre = fixtureKey();
    const s = await setup({
      version: "0.4.0-pre.2",
      channel: "prerelease",
      key: pre,
      keys: { stable: [], prerelease: [pre.public] },
    });
    const r = await s.stage();
    expect(r).toMatchObject({
      ok: true,
      boards: [{ board: BOARD_C6, version: "0.4.0-pre.2", order: 2, signer: "hub" }],
    });
    const dir = stagedDir(s.firmwareDir, "0.4.0-pre.2");
    const manifest = new Uint8Array(readFileSync(join(dir, `${BOARD_C6}.manifest`)));
    // What a shrimp gets carries no pre-release signature: only the hub's.
    expect(checkManifest(manifest, { release: [], hub: s.hub.public })).toMatchObject({
      ok: true,
      signer: "hub",
    });
    expect(checkManifest(manifest, { release: [pre.public] }).ok).toBe(false);
    expect(hex(readFileSync(join(dir, `${BOARD_C6}.bin`)))).toBe(hex(s.files[fw.image]!));
    // Not the hub's own firmware yet: that waits for the new hub's proof.
    expect(readdirSync(s.firmwareDir)).toEqual([STAGED_DIR]);
    expect(promoteFirmware(s.firmwareDir, "0.4.0-pre.2")).toEqual([BOARD_C6]);
    expect(readdirSync(s.firmwareDir).sort()).toEqual([`${BOARD_C6}.bin`, `${BOARD_C6}.manifest`]);
  });

  test("a stable release: staged as the release key signed it; this hub's key is not used", async () => {
    const stable = fixtureKey();
    const s = await setup({
      version: "0.4.0",
      channel: "stable",
      key: stable,
      keys: { stable: [stable.public], prerelease: [] },
    });
    const r = await s.stage();
    expect(r).toMatchObject({ ok: true, boards: [{ signer: "release" }] });
    const dir = stagedDir(s.firmwareDir, "0.4.0");
    expect(hex(readFileSync(join(dir, `${BOARD_C6}.manifest`)))).toBe(hex(s.files[fw.manifest]!));
    expect(s.asked()).toBe(0);
  });

  test("a pre-release on a hub that follows the stable channel: refused before anything is fetched", async () => {
    const pre = fixtureKey();
    const s = await setup({
      version: "0.4.0-pre.2",
      channel: "prerelease",
      key: pre,
      keys: { stable: [], prerelease: [pre.public] },
      following: "stable",
    });
    const r = await s.stage();
    expect(r.ok ? "" : r.message).toContain(
      "is a pre-release and this hub follows the stable channel",
    );
    expect(s.asked()).toBe(0);
    expect(existsSync(stagedDir(s.firmwareDir, "0.4.0-pre.2"))).toBe(false);
  });

  test("a stable index with firmware signed by the pre-release key: refused, nothing staged", async () => {
    const stable = fixtureKey();
    const pre = fixtureKey();
    const s = await setup({
      version: "0.4.0",
      channel: "stable",
      key: stable,
      keys: { stable: [stable.public], prerelease: [pre.public] },
      manifestBy: pre,
    });
    const r = await s.stage();
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.message).toContain("is not signed by a stable release key");
    expect(existsSync(stagedDir(s.firmwareDir, "0.4.0"))).toBe(false);
    expect(s.asked()).toBe(0);
  });

  test("a pre-release's firmware signed by a key the hub does not know: refused, never re-signed", async () => {
    const pre = fixtureKey();
    const s = await setup({
      version: "0.4.0-pre.2",
      channel: "prerelease",
      key: pre,
      keys: { stable: [], prerelease: [pre.public] },
      manifestBy: fixtureKey(),
    });
    const r = await s.stage();
    expect(r.ok ? "" : r.message).toContain("is not signed by a pre-release key");
    expect(s.asked()).toBe(0);
  });

  test("the protocol's TEST key: refused, even in the key list (tests may ask for it)", async () => {
    const pre = fixtureKey();
    const test = testKey();
    const s = await setup({
      version: "0.4.0-pre.2",
      channel: "prerelease",
      key: pre,
      keys: { stable: [], prerelease: [pre.public, test.public] },
      manifestBy: test,
    });
    const r = await s.stage();
    expect(r.ok ? "" : r.message).toContain("signed by a test key: refused");
    expect((await s.stage(true)).ok).toBe(true);
  });

  test("a manifest for another release's image, or an image other than the index names: refused", async () => {
    const pre = fixtureKey();
    const keys = { stable: [], prerelease: [pre.public] };
    const other = await setup({
      version: "0.4.0-pre.2",
      channel: "prerelease",
      key: pre,
      keys,
      manifestOf: "0.4.0-pre.1",
    });
    const r = await other.stage();
    expect(r.ok).toBe(false);
    expect(existsSync(stagedDir(other.firmwareDir, "0.4.0-pre.2"))).toBe(false);
    const tampered = await setup({
      version: "0.4.0-pre.2",
      channel: "prerelease",
      key: pre,
      keys,
      served: { [fw.image]: new TextEncoder().encode("not the image the index names") },
    });
    const t = await tampered.stage();
    expect(t.ok ? "" : t.message).toContain("did not download");
    expect(tampered.asked()).toBe(0);
  });
});
