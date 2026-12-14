import {
  IMAGE_MAX_BYTES,
  RELEASE_HUB_MAX,
  RELEASE_REPOSITORY,
  RELEASE_RUNTIME_MAX,
  releaseFileUrl,
  releaseTag,
  verifyRelease,
  type ReleaseIndex,
  type ReleaseKey,
} from "@openshrimp/protocol";

/**
 * What only a verified release index can vouch for (epic #227). The index is the one thing the
 * hub trusts about a release; every size and SHA-256 a download is checked against must come
 * from it. Two types make that hard to get wrong for the tasks that download (J: the hub's
 * tarball and Bun; K: firmware):
 *
 * - **`VerifiedIndex`**: an index whose signature checked out with the hub's keys. Only
 *   `verifyIndex` makes one; it is frozen, so nothing changes it afterwards.
 * - **`VerifiedAsset`**: one file the index names (its address, exact size, SHA-256 and cap). Only
 *   the functions below make one, and only from a `VerifiedIndex`; `downloadVerified` takes
 *   nothing else.
 *
 * Both are branded types (a value built by hand does not type-check) and, at run time, kept in a
 * set private to this module: a value cast past the type, or copied with a spread, is refused.
 */

declare const indexBrand: unique symbol;
declare const assetBrand: unique symbol;

export type VerifiedIndex = Readonly<ReleaseIndex> & {
  readonly [indexBrand]: true;
};

export interface VerifiedAsset {
  readonly url: string;
  /** The exact size and SHA-256 (lowercase hex) the file has, as the signed index says. */
  readonly size: number;
  readonly sha256: string;
  /** The largest a file of its kind may be. */
  readonly max: number;
  /** What it is, for the messages ("the hub's tarball"). */
  readonly what: string;
  readonly [assetBrand]: true;
}

/**
 * What this module made: the run-time half of the brands, one set per kind, so an index never
 * passes for an asset (or the reverse).
 */
const madeIndexes = new WeakSet<object>();
const madeAssets = new WeakSet<object>();

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

export type IndexCheck =
  | { ok: true; index: VerifiedIndex; keyId: string }
  | { ok: false; message: string };

/** Verifies an index and its signature with `keys` (the protocol's `verifyRelease`). */
export async function verifyIndex(
  bytes: Uint8Array,
  sig: Uint8Array,
  keys: readonly ReleaseKey[],
  o: { testKeys?: boolean } = {},
): Promise<IndexCheck> {
  const v = await verifyRelease(bytes, sig, keys, {
    testKeys: o.testKeys === true,
  });
  if (!v.ok) return { ok: false, message: v.message };
  const index = deepFreeze(v.index) as VerifiedIndex;
  madeIndexes.add(index);
  return { ok: true, index, keyId: v.keyId };
}

export const isVerifiedIndex = (v: unknown): v is VerifiedIndex =>
  !!v && typeof v === "object" && madeIndexes.has(v);

/** Throws unless `a` was made here from a verified index (`downloadVerified` calls it). */
export function assertVerifiedAsset(a: unknown): asserts a is VerifiedAsset {
  if (!a || typeof a !== "object" || !madeAssets.has(a))
    throw new TypeError("not a VerifiedAsset: sizes and hashes come from a verified index only");
}

function needIndex(index: unknown): asserts index is VerifiedIndex {
  if (!isVerifiedIndex(index))
    throw new TypeError("not a VerifiedIndex: verify it with verifyIndex");
}

function asset(index: VerifiedIndex, a: Omit<VerifiedAsset, typeof assetBrand>): VerifiedAsset {
  needIndex(index);
  const v = Object.freeze({ ...a }) as VerifiedAsset;
  madeAssets.add(v);
  return v;
}

/** The hub's tarball of a release (task J). */
export const hubAsset = (index: VerifiedIndex, repo: string = RELEASE_REPOSITORY): VerifiedAsset =>
  asset(index, {
    url: releaseFileUrl(releaseTag(index.version), index.hub.file, repo),
    size: index.hub.size,
    sha256: index.hub.sha256,
    max: RELEASE_HUB_MAX,
    what: "the hub's tarball",
  });

/** Bun for a target (`linux-x64`), from Bun's own release as the index names it (task J). */
export function runtimeAsset(index: VerifiedIndex, target: string): VerifiedAsset | null {
  needIndex(index);
  const t = index.runtime.targets[target];
  if (!t) return null;
  return asset(index, {
    url: t.url,
    size: t.size,
    sha256: t.sha256,
    max: RELEASE_RUNTIME_MAX,
    what: `Bun ${index.runtime.bun} for ${target}`,
  });
}

/** A board's image (task K; its manifest is small and signed on its own). */
export function firmwareAsset(
  index: VerifiedIndex,
  board: string,
  repo: string = RELEASE_REPOSITORY,
): VerifiedAsset | null {
  needIndex(index);
  const f = index.firmware[board];
  if (!f) return null;
  return asset(index, {
    url: releaseFileUrl(releaseTag(index.version), f.file, repo),
    size: f.size,
    sha256: f.sha256,
    max: IMAGE_MAX_BYTES,
    what: `the image for ${board}`,
  });
}
