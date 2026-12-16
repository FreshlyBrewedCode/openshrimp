import { createHash } from "node:crypto";
import { TEST_KEY_IDS, type ReleaseChannel, type ReleaseKey } from "@openshrimp/protocol";

/**
 * The keys this hub trusts for releases (epic #227; docs/agents/releases.md): their public halves,
 * compiled in. **None exists yet**: both lists stay empty until the owner makes a key (task L of
 * the epic), and with empty lists the hub trusts no release and says so ("no release key is built
 * into this hub yet"). Nothing else can add a key: not the config dir, not the environment, not a
 * flag of `serve`. Tests hand their own keys to the code that checks (`ReleaseKeyLists`), and the
 * only flag that takes a key (`openshrimp update check --dev --from … --key …`) runs on its own,
 * in memory, apart from the hub's settings and state (cli-updates.ts).
 *
 * - **Stable release keys** sign stable releases (and, the same key, the firmware they carry:
 *   `RELEASE_KEYS` in manifest.ts takes them from here; the firmware compiles the same list into
 *   `ota.rs`, and a test keeps the two the same). There are two: **the primary**, whose seed is
 *   the secret `STABLE_SIGNING_KEY` of the protected GitHub environment `release` and signs every
 *   stable release, and **the spare**, whose seed is kept offline by the owner and signs nothing
 *   until the primary is rotated out (docs/agents/releases.md, "Rotating a stable key"). A hub
 *   trusts both, so a release signed by the spare is taken the day the primary is lost. A hub
 *   accepts an index signed by either only when the index is for the stable channel.
 * - **Pre-release keys** sign the pre-release made on every merge to main, without an approval.
 *   Only a hub on the pre-release channel trusts one, and only for pre-release indexes; shrimps
 *   never trust it (the hub signs a pre-release's firmware again with its own key: task K).
 *
 * A key is written as its public half in 64 lowercase hex characters; an empty string means the
 * key is not made yet and is left out. `checkKeyLists` (run below, when this module loads, and in
 * the gate) refuses a key that is not 32 bytes of hex, a test key, a key named twice, and a key
 * in both lists: **a pre-release key is never a stable key**, so it can never sign for the
 * stable channel.
 */
/** The stable primary key (signs; its seed is in the `release` environment). Key id `dbe1f727cdf35d68`. */
export const STABLE_PRIMARY_KEY: string =
  "6f174108090290d6f726f9aed5af6235c2c90e4a0d4924f4e32258c2551594ff";
/** The stable spare key (offline; signs only after a rotation). Key id `691c5b440f21e035`. */
export const STABLE_SPARE_KEY: string =
  "b6e2641e51b7e2065afa36641cea4c5fdc544de71b121d52a459f346ce91c145";
/** The pre-release keys (more than one only while a key is rotated). */
export const PRERELEASE_KEYS_HEX: readonly string[] = [
  // Key id `28d601128a191949`, its seed in the `prerelease` environment.
  "cd4fdbffe89d3e5bf67b96beb7f8323966b8eecfcadb921bf7b640cc63e485d8",
];

const fromHex = (hex: readonly string[]): Uint8Array[] =>
  hex.filter((h) => h !== "").map((h) => new Uint8Array(Buffer.from(h, "hex")));

/** Why these key lists may not be compiled into a hub, or an empty list. */
export function checkKeyLists(stable: readonly string[], prerelease: readonly string[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [list, keys] of [
    ["stable", stable],
    ["pre-release", prerelease],
  ] as const)
    for (const k of keys) {
      if (k === "") continue;
      if (!/^[0-9a-f]{64}$/.test(k)) {
        problems.push(`a ${list} key is not 64 lowercase hex characters: "${k}"`);
        continue;
      }
      const id = createHash("sha256").update(Buffer.from(k, "hex")).digest("hex").slice(0, 16);
      if (TEST_KEY_IDS.includes(id))
        problems.push(`the ${list} key ${id} is a test key: never trusted for a release`);
      if (seen.has(k))
        problems.push(
          stable.includes(k) && prerelease.includes(k)
            ? `key ${id} is in both lists: a pre-release key never signs for the stable channel`
            : `key ${id} is named twice`,
        );
      seen.add(k);
    }
  return problems;
}

const problems = checkKeyLists([STABLE_PRIMARY_KEY, STABLE_SPARE_KEY], PRERELEASE_KEYS_HEX);
if (problems.length) throw new Error(`release-keys.ts: ${problems.join("; ")}`);

/** The stable keys a hub trusts: the primary and the spare, those that are made. */
export const STABLE_RELEASE_KEYS: readonly Uint8Array[] = fromHex([
  STABLE_PRIMARY_KEY,
  STABLE_SPARE_KEY,
]);
export const PRERELEASE_KEYS: readonly Uint8Array[] = fromHex(PRERELEASE_KEYS_HEX);

/** The two lists, as the checks take them (tests give their own). */
export interface ReleaseKeyLists {
  stable: readonly Uint8Array[];
  prerelease: readonly Uint8Array[];
}

export const BUILT_IN_RELEASE_KEYS: ReleaseKeyLists = {
  stable: STABLE_RELEASE_KEYS,
  prerelease: PRERELEASE_KEYS,
};

/**
 * The keys a hub on `channel` checks an index with, each for its own channel only: on stable,
 * the stable keys for stable indexes; on pre-release, those and the pre-release keys for
 * pre-release indexes. So a stable hub never takes a pre-release, and a pre-release key never
 * makes a stable release (`verifyRelease` refuses an index whose key may not sign its channel).
 */
export function trustedKeys(channel: ReleaseChannel, lists: ReleaseKeyLists): ReleaseKey[] {
  const stable = lists.stable.map((k) => ({ public: k, channels: ["stable"] as const }));
  if (channel === "stable") return stable;
  return [
    ...stable,
    ...lists.prerelease.map((k) => ({ public: k, channels: ["prerelease"] as const })),
  ];
}

/** The sentence a hub says when it has no key for its channel. */
export const NO_KEY_WORDS =
  "No release key is built into this hub yet, so it trusts no release: nothing was checked.";
