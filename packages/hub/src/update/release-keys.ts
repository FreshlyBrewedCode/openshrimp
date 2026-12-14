import type { ReleaseChannel, ReleaseKey } from "@openshrimp/protocol";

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
 *   `RELEASE_KEYS` in manifest.ts takes them from here). A hub accepts an index signed by one
 *   only when the index is for the stable channel.
 * - **Pre-release keys** sign the pre-release made on every merge to main, without an approval.
 *   Only a hub on the pre-release channel trusts one, and only for pre-release indexes; shrimps
 *   never trust it (the hub signs a pre-release's firmware again with its own key: task K).
 */
export const STABLE_RELEASE_KEYS: readonly Uint8Array[] = [];
export const PRERELEASE_KEYS: readonly Uint8Array[] = [];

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
