import { describe, expect, test } from "bun:test";
import { verifyRelease } from "@openshrimp/protocol";
import { fixtureKey, makeRelease } from "./fake-github.ts";
import {
  BUILT_IN_RELEASE_KEYS,
  checkKeyLists,
  PRERELEASE_KEYS_HEX,
  STABLE_PRIMARY_KEY,
  STABLE_RELEASE_KEYS,
  STABLE_SPARE_KEY,
  trustedKeys,
  type ReleaseKeyLists,
} from "./release-keys.ts";

// The keys a hub compiles in (docs/agents/releases.md, "The keys"): a stable primary and spare,
// the pre-release keys, each tied to its channel. Keys made here are thrown away with the test.

const hex = (k: { public: Uint8Array }) => Buffer.from(k.public).toString("hex");

describe("the built-in lists", () => {
  test("pass their own check; empty keys are left out", () => {
    expect(checkKeyLists([STABLE_PRIMARY_KEY, STABLE_SPARE_KEY], PRERELEASE_KEYS_HEX)).toEqual([]);
    const made = [STABLE_PRIMARY_KEY, STABLE_SPARE_KEY].filter((k) => k !== "");
    expect(STABLE_RELEASE_KEYS.map((k) => Buffer.from(k).toString("hex"))).toEqual(made);
  });

  test("with no key made, a hub trusts nothing on either channel, so it calls nothing", () => {
    // Placeholders until the key setup with the owner (docs/agents/releases.md): a hub with no
    // key for its channel says so and makes no outbound call (checks.ts, releases.ts).
    if (STABLE_RELEASE_KEYS.length === 0)
      expect(trustedKeys("stable", BUILT_IN_RELEASE_KEYS)).toEqual([]);
    if (STABLE_RELEASE_KEYS.length === 0 && PRERELEASE_KEYS_HEX.length === 0)
      expect(trustedKeys("prerelease", BUILT_IN_RELEASE_KEYS)).toEqual([]);
  });
});

describe("checkKeyLists", () => {
  const a = hex(fixtureKey());
  const b = hex(fixtureKey());
  const c = hex(fixtureKey());

  test("a primary, a spare and a pre-release key: fine", () => {
    expect(checkKeyLists([a, b], [c])).toEqual([]);
    expect(checkKeyLists(["", ""], [])).toEqual([]);
  });

  test("a pre-release key is never a stable key", () => {
    expect(checkKeyLists([a, b], [b])[0]).toContain(
      "is in both lists: a pre-release key never signs for the stable channel",
    );
  });

  test("refused: not hex, upper case, twice, a test key", () => {
    expect(checkKeyLists(["abc"], [])[0]).toContain("is not 64 lowercase hex characters");
    expect(checkKeyLists([a.toUpperCase()], [])[0]).toContain("is not 64 lowercase hex");
    expect(checkKeyLists([a, a], [])[0]).toContain("is named twice");
    // The firmware's TEST release key.
    const test = "3435780a4bf3e5a94a13fcca2a30e9af77807e8af2f408c305b10c113a1cc061";
    expect(checkKeyLists([test], [])).toEqual([
      "the stable key 5bb8534e5eeee865 is a test key: never trusted for a release",
    ]);
  });
});

describe("keys tied to their channels", () => {
  const primary = fixtureKey();
  const spare = fixtureKey();
  const pre = fixtureKey();
  const lists: ReleaseKeyLists = {
    stable: [primary.public, spare.public],
    prerelease: [pre.public],
  };
  const check = (files: Record<string, Uint8Array>, channel: "stable" | "prerelease") =>
    verifyRelease(files["release.json"]!, files["release.json.sig"]!, trustedKeys(channel, lists));

  test("a stable release signed by the spare is taken, as one signed by the primary", async () => {
    for (const key of [spare, primary]) {
      const r = await check(makeRelease({ version: "0.4.0", order: 4, key }), "stable");
      expect(r.ok && r.keyId).toBe(key.id);
    }
  });

  test("a stable index signed by the pre-release key is refused, on either channel", async () => {
    const files = makeRelease({ version: "0.4.0", order: 4, key: pre });
    expect(await check(files, "stable")).toMatchObject({ ok: false, error: "unknown-key" });
    expect(await check(files, "prerelease")).toMatchObject({ ok: false, error: "channel" });
  });

  test("a stable key signs no pre-release; the pre-release key signs pre-releases only", async () => {
    const byStable = makeRelease({ version: "0.4.1-pre.1", order: 5, key: primary });
    expect(await check(byStable, "prerelease")).toMatchObject({ ok: false, error: "channel" });
    const byPre = makeRelease({ version: "0.4.1-pre.1", order: 5, key: pre });
    expect((await check(byPre, "prerelease")).ok).toBe(true);
    // A hub on the stable channel does not even know the pre-release key.
    expect(trustedKeys("stable", lists).map((k) => k.channels)).toEqual([["stable"], ["stable"]]);
  });
});
