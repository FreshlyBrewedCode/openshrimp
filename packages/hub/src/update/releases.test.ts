import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RELEASE_INDEX_FILE,
  RELEASE_INDEX_MAX,
  RELEASE_ORDER_STEP_MAX,
  RELEASE_SIG_FILE,
  latestReleaseUrl,
  releaseFileUrl,
  releasesUrl,
  type ReleaseChannel,
} from "@openshrimp/protocol";
import { FakeGitHub, fixtureKey, makeRelease, signIndex, type FixtureKey } from "./fake-github.ts";
import { trustedKeys, type ReleaseKeyLists } from "./release-keys.ts";
import {
  dirSource,
  findRelease,
  githubSource,
  parseGithubReleases,
  verifyReleaseDir,
  type ListingCaches,
  type Seen,
} from "./releases.ts";

// The release check against a fake GitHub (a `fetch` that answers and counts every request; no
// network), with keys made for the test.

const stableKey = fixtureKey();
const preKey = fixtureKey();
const lists: ReleaseKeyLists = { stable: [stableKey.public], prerelease: [preKey.public] };

function gh() {
  return new FakeGitHub();
}
function publish(
  g: FakeGitHub,
  version: string,
  order: number,
  key: FixtureKey,
  o: { prerelease?: boolean; edit?: (i: Record<string, unknown>) => void } = {},
) {
  const pre = o.prerelease ?? version.includes("-pre.");
  g.add({
    version,
    prerelease: pre,
    files: makeRelease({ version, order, key, ...(o.edit ? { edit: o.edit } : {}) }),
  });
}
const find = (
  g: FakeGitHub,
  channel: ReleaseChannel,
  seen: Partial<Record<ReleaseChannel, Seen>> = {},
  cache: ListingCaches | null = null,
) =>
  findRelease({
    source: githubSource({ version: "0.0.0-dev", cache, policy: { fetch: g.fetch } }),
    channel,
    keys: trustedKeys(channel, lists),
    seen,
  });

describe("finding the newest release per channel", () => {
  test("stable takes the newest normal release; pre-release the newest of all; drafts never", async () => {
    const g = gh();
    publish(g, "0.3.0", 3, stableKey);
    publish(g, "0.4.0-pre.4", 4, preKey);
    publish(g, "0.4.0", 5, stableKey);
    publish(g, "0.4.1-pre.1", 6, preKey);
    g.add({
      version: "0.4.1-pre.2",
      prerelease: true,
      draft: true,
      files: makeRelease({ version: "0.4.1-pre.2", order: 7, key: preKey }),
    });

    const s = await find(g, "stable");
    expect(s.kind).toBe("found");
    if (s.kind === "found")
      expect([s.index.version, s.index.order, s.keyId]).toEqual(["0.4.0", 5, stableKey.id]);

    const p = await find(g, "prerelease");
    expect(p.kind).toBe("found");
    if (p.kind === "found") expect([p.index.version, p.keyId]).toEqual(["0.4.1-pre.1", preKey.id]);
    // The list, then the signature and the index (each through GitHub's redirect): nothing big.
    expect(g.bigRequests).toEqual([]);
    expect(g.requests.filter((u) => u.includes("/releases/download/"))).toEqual([
      releaseFileUrl("v0.4.0", RELEASE_SIG_FILE),
      releaseFileUrl("v0.4.0", RELEASE_INDEX_FILE),
      releaseFileUrl("v0.4.1-pre.1", RELEASE_SIG_FILE),
      releaseFileUrl("v0.4.1-pre.1", RELEASE_INDEX_FILE),
    ]);
  });

  test("a stable release newer than every pre-release is the pre-release channel's newest too", async () => {
    const g = gh();
    publish(g, "0.4.0-pre.4", 4, preKey);
    publish(g, "0.4.0", 5, stableKey);
    const p = await find(g, "prerelease");
    expect(p.kind === "found" && p.index.version).toBe("0.4.0");
  });

  test("no release on the channel yet: said so", async () => {
    const g = gh();
    publish(g, "0.4.0-pre.1", 1, preKey);
    expect(await find(g, "stable")).toEqual({
      kind: "none",
      text: "No release on the stable channel yet.",
    });
  });

  test("GitHub's answer: anything that is not a release with an index and its signature is ignored", () => {
    expect(parseGithubReleases({ message: "Not Found" })).toEqual([]);
    expect(
      parseGithubReleases([
        {
          tag_name: "v0.4.0",
          draft: false,
          prerelease: false,
          assets: [{ name: "release.json", size: 10 }],
        },
        { tag_name: "spike/1", draft: false, prerelease: false, assets: [] },
        {
          tag_name: "v1.0.0-rc.1",
          draft: false,
          prerelease: true,
          assets: [
            { name: "release.json", size: 1 },
            { name: "release.json.sig", size: 72 },
          ],
        },
        {
          tag_name: "v0.4.1",
          draft: false,
          prerelease: false,
          assets: [
            { name: "release.json", size: 9 },
            { name: "release.json.sig", size: 72 },
          ],
        },
        null,
        "v0.5.0",
      ]),
    ).toEqual([{ tag: "v0.4.1", version: "0.4.1", prerelease: false, indexSize: 9 }]);
  });
});

describe("the stable channel asks for GitHub's latest release", () => {
  test("more than a page of pre-releases after the last stable release: it is still found", async () => {
    const g = gh();
    publish(g, "0.4.0", 5, stableKey);
    for (let n = 1; n <= 35; n++) publish(g, `0.5.0-pre.${n}`, 5 + n, preKey);
    const s = await find(g, "stable");
    expect(s.kind === "found" && s.index.version).toBe("0.4.0");
    expect(g.requests[0]).toBe(latestReleaseUrl());
    // The pre-release channel reads one page, newest first: the newest pre-release.
    const p = await find(g, "prerelease");
    expect(p.kind === "found" && p.index.version).toBe("0.5.0-pre.35");
    expect(g.bigRequests).toEqual([]);
  });

  test("a latest that is wrongly a pre-release: refused by its signed index, nothing big fetched", async () => {
    const g = gh();
    publish(g, "0.4.0", 5, stableKey);
    publish(g, "0.5.0-pre.1", 6, preKey, { prerelease: false });
    g.latest = "0.5.0-pre.1";
    const r = await find(g, "stable");
    expect(r.kind).toBe("refused");
    expect(r.text).toContain("The newest release (v0.5.0-pre.1) does not check out");
    expect(g.bigRequests).toEqual([]);
    // Signed with the stable key as a pre-release: a stable hub trusts that key for stable only.
    const h = gh();
    publish(h, "0.5.0-pre.2", 7, stableKey, { prerelease: false });
    h.latest = "0.5.0-pre.2";
    const t = await find(h, "stable");
    expect(t.text).toContain(`which key ${stableKey.id} may not sign for (only stable)`);
  });

  test("a latest that is wrongly an older release: ignored by its order", async () => {
    const g = gh();
    publish(g, "0.3.0", 3, stableKey);
    publish(g, "0.4.0", 5, stableKey);
    g.latest = "0.3.0";
    const seen = {
      stable: { version: "0.4.0", order: 5, commit: "a".repeat(40), at: 1 },
    };
    const r = await find(g, "stable", seen);
    expect(r.kind).toBe("older");
    expect(r.text).toContain("offers 0.3.0 as the newest stable release, older than 0.4.0");
  });

  test("a latest without a signed index: said so, nothing taken", async () => {
    const g = gh();
    g.add({
      version: "0.3.0",
      prerelease: false,
      files: { "notes.txt": new Uint8Array(1) },
    });
    const r = await find(g, "stable");
    expect(r).toEqual({
      kind: "none",
      text: "No release on the stable channel to take: GitHub's latest release (v0.3.0) is not one this hub can check (no release tag, or no signed index).",
    });
  });
});

describe("refused before any big download, each in words", () => {
  test("a bad signature (the index changed after signing)", async () => {
    const g = gh();
    publish(g, "0.4.0", 5, stableKey);
    const files = g.releases[0]!.files;
    const text = new TextDecoder()
      .decode(files[RELEASE_INDEX_FILE])
      .replace('"minHubOrder": 0', '"minHubOrder": 1');
    files[RELEASE_INDEX_FILE] = new TextEncoder().encode(text);
    const r = await find(g, "stable");
    expect(r.kind).toBe("refused");
    expect(r.text).toContain("The newest release (v0.4.0) does not check out");
    expect(r.text).toContain("does not verify");
    expect(g.bigRequests).toEqual([]);
  });

  test("a key the hub does not trust, and the protocol's test keys", async () => {
    const g = gh();
    publish(g, "0.4.0", 5, fixtureKey());
    const r = await find(g, "stable");
    expect(r.kind).toBe("refused");
    expect(r.text).toContain("which is not one this hub trusts");
  });

  test("a wrong channel for the key: a pre-release key never makes a stable release", async () => {
    const g = gh();
    // Published as a normal release, an index for the stable channel, signed by the pre-release key.
    publish(g, "0.5.0", 6, preKey, { prerelease: false });
    const onStable = await find(g, "stable");
    expect(onStable.kind).toBe("refused");
    expect(onStable.text).toContain("not one this hub trusts"); // a stable hub knows no pre-release key
    const onPre = await find(g, "prerelease");
    expect(onPre.kind).toBe("refused");
    expect(onPre.text).toContain("which key " + preKey.id + " may not sign for (only prerelease)");
    expect(g.bigRequests).toEqual([]);
  });

  test("a stable hub never takes a pre-release, even one GitHub lists as a normal release", async () => {
    const g = gh();
    // GitHub's flag says normal, the tag a stable version, the index a pre-release (signed with
    // the stable key, which may sign it): the version does not match the tag.
    publish(g, "0.4.0", 5, stableKey, {
      edit: (i) => ((i.channel = "prerelease"), (i.version = "0.4.0-pre.9")),
    });
    const r = await find(g, "stable");
    expect(r.kind).toBe("refused");
  });

  test("an index whose version is not its tag's", async () => {
    const g = gh();
    publish(g, "0.4.0", 5, stableKey);
    g.releases[0]!.version = "0.4.2"; // the same files under another tag
    const r = await find(g, "stable");
    expect(r.kind).toBe("refused");
    expect(r.text).toContain("its index is for 0.4.0, but the release is tagged v0.4.2");
  });

  test("an oversized index: by GitHub's listed size, before downloading it", async () => {
    const g = gh();
    publish(g, "0.4.0", 5, stableKey);
    g.releases[0]!.listed = { [RELEASE_INDEX_FILE]: RELEASE_INDEX_MAX + 1 };
    const r = await find(g, "stable");
    expect(r.kind).toBe("refused");
    expect(r.text).toContain(
      `more than the ${RELEASE_INDEX_MAX} an index may have (not downloaded)`,
    );
    expect(g.requests).toEqual([latestReleaseUrl()]);
  });

  test("an oversized index that GitHub lists small: refused by its length as it comes", async () => {
    const g = gh();
    publish(g, "0.4.0", 5, stableKey);
    const big = new Uint8Array(RELEASE_INDEX_MAX + 10).fill(0x20);
    const files = g.releases[0]!.files;
    files[RELEASE_INDEX_FILE] = big;
    files[RELEASE_SIG_FILE] = signIndex(big, stableKey);
    g.releases[0]!.listed = { [RELEASE_INDEX_FILE]: 100 };
    const r = await find(g, "stable");
    expect(r.kind).toBe("refused");
    expect(r.text).toContain(
      "release.json is 65546 bytes, more than the 65536 it may have: not downloaded",
    );
    expect(g.bigRequests).toEqual([]);
  });

  test("an order lower than the newest seen: ignored (a replay), and said so", async () => {
    const g = gh();
    publish(g, "0.4.0-pre.7", 7, preKey);
    const seen = {
      prerelease: { version: "0.4.0-pre.9", order: 9, commit: "a".repeat(40), at: 1 },
    };
    const r = await find(g, "prerelease", seen);
    expect(r.kind).toBe("older");
    expect(r.text).toContain(
      "offers 0.4.0-pre.7 as the newest pre-release release, older than 0.4.0-pre.9",
    );
    // The same order as seen is the same release again: found, nothing older.
    publish(g, "0.4.0-pre.9", 9, preKey);
    expect((await find(g, "prerelease", seen)).kind).toBe("found");
  });
});

describe("talking to GitHub", () => {
  test("no key for the channel: nothing is asked at all", async () => {
    const g = gh();
    const r = await findRelease({
      source: githubSource({ version: "x", policy: { fetch: g.fetch } }),
      channel: "stable",
      keys: trustedKeys("stable", { stable: [], prerelease: [] }),
      seen: {},
    });
    expect(r).toEqual({
      kind: "no-key",
      text: expect.stringContaining("No release key is built into this hub yet"),
    });
    expect(g.requests).toEqual([]);
  });

  test("unreachable, or turned away: one line", async () => {
    const g = gh();
    g.down = true;
    const r = await find(g, "stable");
    expect(r.kind).toBe("unreachable");
    expect(r.text).toBe(
      "could not reach GitHub: api.github.com did not answer (fetch failed: connect ECONNREFUSED)",
    );
    expect(r.text).not.toContain("\n");
    g.down = false;
    g.apiStatus = 403;
    const t = await find(g, "stable");
    expect(t.text).toContain("GitHub turned the check away for now (HTTP 403");
  });

  test("conditional requests: an unchanged answer is a 304, per address, and its candidates are reused", async () => {
    const g = gh();
    publish(g, "0.4.0", 5, stableKey);
    publish(g, "0.4.1-pre.1", 6, preKey);
    const cache: ListingCaches = {};
    const once = (channel: ReleaseChannel) =>
      findRelease({
        source: githubSource({
          version: "0.0.0-dev",
          cache,
          policy: { fetch: g.fetch },
        }),
        channel,
        keys: trustedKeys(channel, lists),
        seen: {},
        onListing: (l) => {
          if (l.cache)
            cache[l.cache.url] = {
              etag: l.cache.etag,
              candidates: l.cache.candidates,
            };
        },
      });
    expect((await once("stable")).kind).toBe("found");
    expect((await once("prerelease")).kind).toBe("found");
    expect(Object.keys(cache).sort()).toEqual([latestReleaseUrl(), releasesUrl()].sort());
    // Back and forth: each address keeps its own ETag, so both answers are 304s.
    expect((await once("stable")).kind).toBe("found");
    expect((await once("prerelease")).kind).toBe("found");
    expect(g.notModified).toBe(2);
  });

  test("the User-Agent names the project and the version, nothing else", async () => {
    const seen: Record<string, string>[] = [];
    const g = gh();
    publish(g, "0.4.0", 5, stableKey);
    const spy = (u: string, init?: RequestInit) => {
      seen.push(Object.fromEntries(new Headers(init?.headers)));
      return g.fetch(u, init);
    };
    await findRelease({
      source: githubSource({ version: "0.4.0-pre.3+2.abc1234-dev", policy: { fetch: spy } }),
      channel: "stable",
      keys: trustedKeys("stable", lists),
      seen: {},
    });
    for (const h of seen) {
      expect(h["user-agent"]).toBe("openshrimp-hub/0.4.0-pre.3+2.abc1234-dev");
      expect(
        Object.keys(h).filter((k) => !["user-agent", "accept", "x-github-api-version"].includes(k)),
      ).toEqual([]);
    }
  });
});

describe("verify-dir: a release's files, as a hub checks them", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  const dirOf = (files: Record<string, Uint8Array>) => {
    const d = mkdtempSync(join(tmpdir(), "openshrimp-release-"));
    dirs.push(d);
    for (const [n, b] of Object.entries(files)) writeFileSync(join(d, n), b);
    return d;
  };
  const both = (k: FixtureKey) => [
    { public: k.public, channels: ["stable", "prerelease"] as const },
  ];

  test("a whole release checks out", async () => {
    const d = dirOf(makeRelease({ version: "0.4.0-pre.3", order: 3, key: preKey }));
    writeFileSync(join(d, "openshrimp-hub-0.4.0-pre.3.json"), "{}");
    const r = await verifyReleaseDir(d, both(preKey));
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.lines.join("\n")).toContain("0.4.0-pre.3 (order 3, pre-release");
    expect(r.lines.at(-1)).toBe(
      "Not part of the release (not checked, not published by a hub): openshrimp-hub-0.4.0-pre.3.json",
    );
  });

  test("a changed file, a missing one, a manifest by another key: each said", async () => {
    const files = makeRelease({ version: "0.4.0-pre.3", order: 3, key: preKey });
    files["openshrimp-hub-0.4.0-pre.3.tar.gz"] = new TextEncoder().encode(
      "the hub 0.4.0-pre.3, PACKED",
    );
    delete files["shrimp-firmware-c6-amoled-2.16.bin"];
    const d = dirOf(files);
    const r = await verifyReleaseDir(d, both(preKey));
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([
      "the hub's tarball (openshrimp-hub-0.4.0-pre.3.tar.gz) does not match the index's SHA-256",
      "the image for c6-amoled-2.16 (shrimp-firmware-c6-amoled-2.16.bin) is missing",
    ]);
    const other = await verifyReleaseDir(
      dirOf(makeRelease({ version: "0.4.0", order: 4, key: stableKey })),
      both(preKey),
    );
    expect(other.problems[0]).toContain("not one this hub trusts");
  });

  test("the dev source reads the same folder", async () => {
    const d = dirOf(makeRelease({ version: "0.4.0-pre.3", order: 3, key: preKey }));
    const r = await findRelease({
      source: dirSource(d),
      channel: "prerelease",
      keys: both(preKey),
      seen: {},
    });
    expect(r.kind).toBe("found");
    const onStable = await findRelease({
      source: dirSource(d),
      channel: "stable",
      keys: both(preKey),
      seen: {},
    });
    expect(onStable.text).toContain("it is a pre-release, and this hub is on the stable channel");
  });
});

describe("an order far above the newest known is refused (a leaked key's lock-out)", () => {
  const at = (
    g: FakeGitHub,
    knownOrder: number,
    seen: Partial<Record<ReleaseChannel, Seen>> = {},
  ) =>
    findRelease({
      source: githubSource({ version: "0.0.0-dev", cache: null, policy: { fetch: g.fetch } }),
      channel: "stable",
      keys: trustedKeys("stable", lists),
      seen,
      knownOrder,
    });

  test("one step past the cap above the hub's own order: refused, before it is remembered", async () => {
    const g = gh();
    publish(g, "0.9.0", 12 + RELEASE_ORDER_STEP_MAX + 1, stableKey);
    const r = await at(g, 12);
    expect(r.kind).toBe("refused");
    expect(r.text).toContain(
      `is more than ${RELEASE_ORDER_STEP_MAX} above the newest order known (12)`,
    );
    // At the cap exactly: taken.
    const ok = gh();
    publish(ok, "0.9.0", 12 + RELEASE_ORDER_STEP_MAX, stableKey);
    expect((await at(ok, 12)).kind).toBe("found");
  });

  test("the cap counts from the hub's own order only: releases cannot step it up check by check", async () => {
    // Each release found is remembered in `seen` before anything is installed. Were the cap
    // counted from there, a leaked key could publish 12 + 10 000, then 12 + 20 000, … and walk
    // a hub that installs none of them to the counter's end in some 43 checks.
    const seen: Partial<Record<ReleaseChannel, Seen>> = {};
    const first = gh();
    publish(first, "0.9.0", 12 + RELEASE_ORDER_STEP_MAX, stableKey);
    expect((await at(first, 12, seen)).kind).toBe("found");
    seen.stable = {
      version: "0.9.0",
      order: 12 + RELEASE_ORDER_STEP_MAX,
      commit: "c".repeat(40),
      at: 0,
    };
    const second = gh();
    publish(second, "0.9.1", 12 + 2 * RELEASE_ORDER_STEP_MAX, stableKey);
    const r = await at(second, 12, seen);
    expect(r.kind).toBe("refused");
    expect(r.text).toContain("above the newest order known (12)");
    // Seen on the other channel: no more weight.
    expect(
      (
        await at(second, 12, {
          prerelease: {
            version: "0.9.1-pre.1",
            order: 2 * RELEASE_ORDER_STEP_MAX,
            commit: "c".repeat(40),
            at: 0,
          },
        })
      ).kind,
    ).toBe("refused");
    // Once installed (the hub's own order rises), the next step is taken.
    expect((await at(second, 12 + RELEASE_ORDER_STEP_MAX, seen)).kind).toBe("found");
  });

  test("a hub that runs no release (a checkout, an unknown install) counts from 0", async () => {
    const g = gh();
    publish(g, "0.9.0", RELEASE_ORDER_STEP_MAX + 1, stableKey);
    expect((await at(g, 0)).kind).toBe("refused");
    const ok = gh();
    publish(ok, "0.9.0", RELEASE_ORDER_STEP_MAX, stableKey);
    expect((await at(ok, 0)).kind).toBe("found");
    const max = gh();
    publish(max, "0.9.0", 0xffffffff, stableKey);
    expect((await at(max, 40)).kind).toBe("refused");
  });
});
