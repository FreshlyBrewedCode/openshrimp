import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  firmwareFiles,
  GITHUB_API,
  hubTarballFile,
  IMAGE_MAX_BYTES,
  latestReleaseUrl,
  MANIFEST_BYTES,
  readManifest,
  RELEASE_HUB_MAX,
  RELEASE_INDEX_FILE,
  RELEASE_INDEX_MAX,
  RELEASE_REPOSITORY,
  RELEASE_SIG_BYTES,
  orderTooFar,
  RELEASE_SIG_FILE,
  releaseFileUrl,
  releasesUrl,
  tagVersion,
  type ReleaseChannel,
  type ReleaseIndex,
  type ReleaseKey,
} from "@openshrimp/protocol";
import { compareVersions, parseVersion } from "../version.ts";
import {
  DownloadError,
  fetchCapped,
  fetchFollowing,
  readCapped,
  type FetchPolicy,
} from "./fetch-verify.ts";
import { checkImage } from "./image.ts";
import { mismatch, verifyManifest } from "./manifest.ts";
import { NO_KEY_WORDS } from "./release-keys.ts";
import { verifyIndex, type VerifiedIndex } from "./verified.ts";

/**
 * Finding and checking a release (epic #227; docs/agents/releases.md, "The hub's update check"):
 * where releases are found (`ReleaseSource`: GitHub, or a folder or an address for development),
 * which one is the newest for a channel, and whether it checks out. **Verify before download:**
 * only the small signed index and its signature are fetched here, and every check below runs
 * before anything big would be (installing is a later task, through `fetch-verify.ts`).
 *
 * GitHub's metadata (tags, the pre-release flag, asset names and sizes) only finds a candidate;
 * the signed index decides. Each refusal is a sentence.
 */

/** A release found in a source, before its index is read. */
export interface Candidate {
  /** `v0.4.0-pre.3`; null for a development source (a folder), which has one release. */
  tag: string | null;
  /** The tag's version; null with no tag. */
  version: string | null;
  /** GitHub's flag (only finds candidates). */
  prerelease: boolean;
  /** The index's size as the source lists it (refused before downloading when over the cap). */
  indexSize: number | null;
}

/** A source's list: the candidates, and for GitHub what the next conditional request sends. */
export interface Listing {
  candidates: Candidate[];
  /**
   * The source picked the release itself (GitHub's latest, for the stable channel): the first
   * candidate is the one, whatever its flags say; its signed index decides.
   */
  picked?: boolean;
  /** Why there is no candidate, when the source knows more than "none". */
  none?: string;
  /** GitHub's `ETag` for the address asked, and the candidates it stands for. */
  cache?: ListingCache & { url: string };
  /** GitHub said nothing changed since `cache`. */
  notModified?: boolean;
}

export interface ListingCache {
  etag: string;
  candidates: Candidate[];
}

/** The ETag cache per address (the latest release, the list): each asked conditionally. */
export type ListingCaches = Record<string, ListingCache>;

export interface ReleaseSource {
  /** Where it looks, in words ("GitHub", a folder). */
  readonly name: string;
  list(channel: ReleaseChannel): Promise<Listing>;
  /** A file of a candidate, at most `max` bytes (refused past it, while it streams). */
  file(c: Candidate, name: string, max: number): Promise<Uint8Array>;
}

/** The longest answer the release list may be (30 releases with their notes and assets). */
export const RELEASE_LIST_MAX = 4 * 1024 * 1024;

/**
 * GitHub's REST API, without an account: one request (the stable channel: the latest release;
 * the pre-release channel: the newest page of releases), then the two small files.
 */
export function githubSource(o: {
  version: string;
  repo?: string;
  cache?: ListingCaches | null;
  policy?: Omit<FetchPolicy, "hosts" | "headers">;
}): ReleaseSource {
  const repo = o.repo ?? RELEASE_REPOSITORY;
  const headers = {
    "User-Agent": `openshrimp-hub/${o.version}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const api: FetchPolicy = { ...o.policy, hosts: [new URL(GITHUB_API).hostname], headers };
  const files: FetchPolicy = { ...o.policy, headers: { "User-Agent": headers["User-Agent"] } };
  return {
    name: "GitHub",
    async list(channel) {
      const url = channel === "stable" ? latestReleaseUrl(repo) : releasesUrl(repo);
      const cached = o.cache?.[url];
      const conditional: Record<string, string> = cached ? { "If-None-Match": cached.etag } : {};
      const { res } = await fetchFollowing(url, api, conditional);
      const picked = channel === "stable";
      if (res.status === 304 && cached) {
        void res.body?.cancel();
        return {
          candidates: cached.candidates,
          cache: { url, ...cached },
          notModified: true,
          picked,
        };
      }
      // No latest release: none yet (GitHub answers 404 until the first stable one).
      if (res.status === 404 && picked) {
        void res.body?.cancel();
        return { candidates: [], picked };
      }
      if (res.status !== 200) {
        void res.body?.cancel();
        throw new DownloadError(`GitHub answered ${res.status}`, "status", res.status);
      }
      const what = picked ? "GitHub's latest release" : "GitHub's list of releases";
      const body = await readCapped(res, RELEASE_LIST_MAX, what);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder().decode(body));
      } catch {
        throw new DownloadError(`${what} is not JSON`, "refused");
      }
      const candidates = parseGithubReleases(picked ? [json] : json);
      const etag = res.headers.get("etag");
      const tag = (json as { tag_name?: unknown } | null)?.tag_name;
      return {
        candidates,
        picked,
        ...(picked && candidates.length === 0
          ? {
              none: `GitHub's latest release${typeof tag === "string" ? ` (${tag.slice(0, 40)})` : ""} is not one this hub can check (no release tag, or no signed index)`,
            }
          : {}),
        ...(etag && etag.length <= 256 ? { cache: { url, etag, candidates } } : {}),
      };
    },
    file: (c, name, max) => {
      if (!c.tag) throw new Error("a GitHub release has a tag");
      return fetchCapped(releaseFileUrl(c.tag, name, repo), max, name, files);
    },
  };
}

/**
 * The candidates in GitHub's answer: releases that are not drafts, whose tag is a release tag,
 * and that carry an index and its signature. Anything else in the answer is ignored.
 */
export function parseGithubReleases(json: unknown): Candidate[] {
  if (!Array.isArray(json)) return [];
  const out: Candidate[] = [];
  for (const r of json.slice(0, 100) as unknown[]) {
    if (!r || typeof r !== "object") continue;
    const rel = r as {
      tag_name?: unknown;
      draft?: unknown;
      prerelease?: unknown;
      assets?: unknown;
    };
    if (rel.draft !== false || typeof rel.tag_name !== "string") continue;
    const version = tagVersion(rel.tag_name);
    if (!version) continue;
    const assets = Array.isArray(rel.assets) ? (rel.assets as unknown[]) : [];
    const sizeOf = (name: string) => {
      const a = assets.find(
        (x) => !!x && typeof x === "object" && (x as { name?: unknown }).name === name,
      ) as { size?: unknown } | undefined;
      return a ? (typeof a.size === "number" ? a.size : null) : undefined;
    };
    const indexSize = sizeOf(RELEASE_INDEX_FILE);
    if (indexSize === undefined || sizeOf(RELEASE_SIG_FILE) === undefined) continue;
    out.push({ tag: rel.tag_name, version, prerelease: rel.prerelease === true, indexSize });
  }
  return out;
}

/** A folder holding a release's files (`--from <dir>`, development; `verify-dir`). */
export function dirSource(dir: string): ReleaseSource {
  return {
    name: dir,
    list: async () => ({
      candidates: [{ tag: null, version: null, prerelease: false, indexSize: null }],
      picked: true,
    }),
    file: async (_c, name, max) => readFileCapped(join(dir, name), max, name),
  };
}

/** An address under which a release's files are (`--from <url>`, development). */
export function urlSource(base: string, policy: FetchPolicy = {}): ReleaseSource {
  const root = base.endsWith("/") ? base : `${base}/`;
  const u = new URL(root);
  const p: FetchPolicy = { ...policy, hosts: [u.hostname], loopbackHttp: true };
  return {
    name: u.origin + u.pathname,
    list: async () => ({
      candidates: [{ tag: null, version: null, prerelease: false, indexSize: null }],
      picked: true,
    }),
    file: (_c, name, max) => fetchCapped(new URL(name, root).href, max, name, p),
  };
}

/** Reads a local file, refusing it over `max` before reading it. */
export function readFileCapped(file: string, max: number, what: string): Uint8Array {
  if (!existsSync(file)) throw new DownloadError(`${what} is missing (${file})`, "refused");
  const size = statSync(file).size;
  if (size > max)
    throw new DownloadError(
      `${what} is ${size} bytes, more than the ${max} it may have: not read`,
      "refused",
    );
  const out = new Uint8Array(size);
  const fd = openSync(file, "r");
  try {
    let at = 0;
    while (at < size) {
      const n = readSync(fd, out, at, size - at, at);
      if (n === 0) break;
      at += n;
    }
  } finally {
    closeSync(fd);
  }
  return out;
}

/** The newest candidate for a channel: stable takes normal releases, pre-release takes both. */
export function newestCandidate(
  cands: readonly Candidate[],
  channel: ReleaseChannel,
): Candidate | null {
  let best: { c: Candidate; v: NonNullable<ReturnType<typeof parseVersion>> } | null = null;
  for (const c of cands) {
    if (c.tag === null) return c; // a development source: its one release
    const v = c.version ? parseVersion(c.version) : null;
    if (!v) continue;
    if (channel === "stable" && (c.prerelease || v.pre !== null)) continue;
    if (!best || compareVersions(v, best.v) > 0) best = { c, v };
  }
  return best?.c ?? null;
}

/** The newest index a hub has seen on a channel (kept in its update state). */
export interface Seen {
  version: string;
  order: number;
  commit: string;
  /** When it was first seen (ms). */
  at: number;
}

export type Found =
  /** No key for this channel: nothing was asked. */
  | { kind: "no-key"; text: string }
  /** The source did not answer (or not with something we take): try again tomorrow. */
  | { kind: "unreachable"; text: string }
  /** No release on this channel yet. */
  | { kind: "none"; text: string }
  /** The newest release does not check out. */
  | { kind: "refused"; text: string; tag: string | null }
  /** A release older than the newest seen (a replay, or one taken back): ignored. */
  | { kind: "older"; text: string; index: ReleaseIndex }
  | {
      kind: "found";
      text: string;
      /** Verified: what J and K download is named by it (`hubAsset`, `firmwareAsset`). */
      index: VerifiedIndex;
      keyId: string;
      bytes: Uint8Array;
      sig: Uint8Array;
    };

export interface FindOptions {
  source: ReleaseSource;
  channel: ReleaseChannel;
  /** The keys for this channel (`trustedKeys`). */
  keys: readonly ReleaseKey[];
  /** The newest index seen per channel. */
  seen: Partial<Record<ReleaseChannel, Seen>>;
  /**
   * The order of the release this hub runs (0: none, a checkout or an install it cannot place).
   * The cap counts from it alone: an index more than `RELEASE_ORDER_STEP_MAX` above it is
   * refused. Not from `seen`: a release is remembered there when it is found, before anything
   * is installed, so counting from `seen` would let releases step the cap up check by check
   * (some 43 steps of 10 000 to the counter's end). `seen` keeps its own job, "older".
   */
  knownOrder?: number;
  /** Tests only: accept the protocol's test keys when they are in `keys`. */
  testKeys?: boolean;
  /** Called with the new listing cache (GitHub's ETag) when there is one. */
  onListing?: (l: Listing) => void;
}

const channelWords = (c: ReleaseChannel) => (c === "stable" ? "stable" : "pre-release");

/** Why a source could not be asked, in a few words (for "could not reach …"). */
function reachWords(e: unknown, source: string): Found {
  if (e instanceof DownloadError && e.kind === "status" && (e.status === 403 || e.status === 429))
    return {
      kind: "unreachable",
      text: `${source} turned the check away for now (HTTP ${e.status}: most likely its hourly limit for calls without an account)`,
    };
  if (e instanceof DownloadError && e.kind !== "refused")
    return { kind: "unreachable", text: `could not reach ${source}: ${e.message}` };
  return {
    kind: "unreachable",
    text: `${source} gave an answer the hub does not take: ${(e as Error).message}`,
  };
}

/**
 * Finds the newest release on `channel` in the source and checks it: its signature (with the
 * keys for that channel), its channel, that its version is its tag's, and its order against the
 * newest seen. Fetches one listing (GitHub's latest on the stable channel, its newest page on the
 * pre-release one) and the two small files of one release, never more. A wrongly marked latest
 * changes nothing: a pre-release is refused by its signed index, an older release by its order.
 */
export async function findRelease(o: FindOptions): Promise<Found> {
  if (o.keys.length === 0) return { kind: "no-key", text: NO_KEY_WORDS };
  let listing: Listing;
  try {
    listing = await o.source.list(o.channel);
  } catch (e) {
    return reachWords(e, o.source.name);
  }
  o.onListing?.(listing);
  // GitHub's latest is taken as it is (its flags may be wrong): the signed index decides below.
  const c = listing.picked
    ? (listing.candidates[0] ?? null)
    : newestCandidate(listing.candidates, o.channel);
  if (!c)
    return {
      kind: "none",
      text: listing.none
        ? `No release on the ${channelWords(o.channel)} channel to take: ${listing.none}.`
        : `No release on the ${channelWords(o.channel)} channel yet.`,
    };
  const name = c.tag ?? "the release";
  const refuse = (why: string): Found => ({
    kind: "refused",
    tag: c.tag,
    text: `The newest release (${name}) does not check out: ${why}. It is not taken.`,
  });
  if (c.indexSize !== null && c.indexSize > RELEASE_INDEX_MAX)
    return refuse(
      `its index is ${c.indexSize} bytes, more than the ${RELEASE_INDEX_MAX} an index may have (not downloaded)`,
    );
  let sig: Uint8Array;
  let bytes: Uint8Array;
  try {
    sig = await o.source.file(c, RELEASE_SIG_FILE, RELEASE_SIG_BYTES);
    bytes = await o.source.file(c, RELEASE_INDEX_FILE, RELEASE_INDEX_MAX);
  } catch (e) {
    if (e instanceof DownloadError && e.kind === "refused") return refuse(e.message);
    return reachWords(e, o.source.name);
  }
  const v = await verifyIndex(bytes, sig, o.keys, {
    testKeys: o.testKeys === true,
  });
  if (!v.ok) return refuse(v.message);
  const index = v.index;
  if (c.version !== null && index.version !== c.version)
    return refuse(`its index is for ${index.version}, but the release is tagged ${c.tag}`);
  if (o.channel === "stable" && index.channel !== "stable")
    return refuse("it is a pre-release, and this hub is on the stable channel");
  const far = orderTooFar(index.order, o.knownOrder ?? 0);
  if (far) return refuse(far);
  const seen = o.seen[index.channel];
  if (seen && index.order < seen.order)
    return {
      kind: "older",
      index,
      text: `${o.source.name} offers ${index.version} as the newest ${channelWords(index.channel)} release, older than ${seen.version}, which this hub has seen already: ignored (an old index served again, or a release taken back).`,
    };
  return {
    kind: "found",
    index,
    keyId: v.keyId,
    bytes,
    sig,
    text: `Found ${index.version} (${channelWords(index.channel)}), signed by key ${v.keyId}.`,
  };
}

// ---------- verify-dir: a release's files, as a hub would check them ----------

export interface DirCheck {
  ok: boolean;
  index: ReleaseIndex | null;
  /** What checked out, a line each. */
  lines: string[];
  /** What did not, a sentence each. */
  problems: string[];
}

function sha256File(file: string): string {
  const h = createHash("sha256");
  const fd = openSync(file, "r");
  const buf = new Uint8Array(1 << 20);
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return h.digest("hex");
}

/**
 * Checks a folder holding a release's files as a hub would (`openshrimp update verify-dir`; the
 * release workflow runs it on what it is about to publish): the index's signature with `keys`,
 * then every file the index names (the hub's tarball, each board's image and manifest) by its
 * name, size and SHA-256, and each firmware manifest: signed by one of `keys`, for its image,
 * with the version and order the index gives. Bun is not in the folder: the index names Bun's
 * own download, which the hub checks when it installs.
 */
export async function verifyReleaseDir(
  dir: string,
  keys: readonly ReleaseKey[],
  o: { testKeys?: boolean } = {},
): Promise<DirCheck> {
  const lines: string[] = [];
  const problems: string[] = [];
  const done = (index: ReleaseIndex | null): DirCheck => ({
    ok: problems.length === 0,
    index,
    lines,
    problems,
  });
  if (keys.length === 0) {
    problems.push(`${NO_KEY_WORDS} (give the release's public key with --key)`);
    return done(null);
  }
  let bytes: Uint8Array;
  let sig: Uint8Array;
  try {
    sig = readFileCapped(join(dir, RELEASE_SIG_FILE), RELEASE_SIG_BYTES, RELEASE_SIG_FILE);
    bytes = readFileCapped(join(dir, RELEASE_INDEX_FILE), RELEASE_INDEX_MAX, RELEASE_INDEX_FILE);
  } catch (e) {
    problems.push((e as Error).message);
    return done(null);
  }
  const v = await verifyIndex(bytes, sig, keys, {
    testKeys: o.testKeys === true,
  });
  if (!v.ok) {
    problems.push(v.message);
    return done(null);
  }
  const r = v.index;
  lines.push(
    `${RELEASE_INDEX_FILE}: ${r.version} (order ${r.order}, ${channelWords(r.channel)}, commit ${r.commit.slice(0, 12)}, protocol ${r.protocol}), signed by key ${v.keyId}`,
  );
  const file = (
    name: string,
    size: number,
    sha256: string,
    max: number,
    what: string,
  ): string | null => {
    const path = join(dir, name);
    if (!existsSync(path)) {
      problems.push(`${what} (${name}) is missing`);
      return null;
    }
    const st = statSync(path);
    if (!st.isFile()) {
      problems.push(`${what} (${name}) is not a file`);
      return null;
    }
    if (st.size !== size || st.size > max) {
      problems.push(`${what} (${name}) is ${st.size} bytes, not the ${size} the index says`);
      return null;
    }
    if (sha256File(path) !== sha256) {
      problems.push(`${what} (${name}) does not match the index's SHA-256`);
      return null;
    }
    return path;
  };
  const tarball = hubTarballFile(r.version);
  if (r.hub.file !== tarball)
    problems.push(`the hub's tarball is named ${r.hub.file}, not ${tarball} as a release names it`);
  else if (file(r.hub.file, r.hub.size, r.hub.sha256, RELEASE_HUB_MAX, "the hub's tarball"))
    lines.push(`${r.hub.file}: ${r.hub.size} bytes, SHA-256 matches`);
  for (const [board, f] of Object.entries(r.firmware)) {
    const names = firmwareFiles(board);
    if (f.file !== names.image || f.manifest !== names.manifest) {
      problems.push(
        `the firmware for ${board} is named ${f.file} and ${f.manifest}, not ${names.image} and ${names.manifest} as a release names them`,
      );
      continue;
    }
    const imagePath = file(f.file, f.size, f.sha256, IMAGE_MAX_BYTES, `the image for ${board}`);
    let manifest: Uint8Array;
    try {
      manifest = readFileCapped(join(dir, f.manifest), MANIFEST_BYTES, f.manifest);
    } catch (e) {
      problems.push((e as Error).message);
      continue;
    }
    const m = readManifest(manifest);
    if (!m.ok) {
      problems.push(`${f.manifest} is not a firmware manifest (${m.error})`);
      continue;
    }
    if (!keys.some((k) => verifyManifest(manifest, k.public)))
      problems.push(`${f.manifest} is not signed by the release's keys`);
    if (m.manifest.board !== board)
      problems.push(`${f.manifest} is for the board ${m.manifest.board}, not ${board}`);
    if (m.manifest.version !== f.firstShipped || m.manifest.order !== f.order)
      problems.push(
        `${f.manifest} says ${m.manifest.version} (order ${m.manifest.order}), the index ${f.firstShipped} (order ${f.order})`,
      );
    if (imagePath) {
      const img = checkImage(readFileCapped(imagePath, IMAGE_MAX_BYTES, f.file));
      if (!img.ok) problems.push(`${f.file}: ${img.error}`);
      else {
        const wrong = mismatch(m.manifest, img.image);
        if (wrong) problems.push(`${f.manifest}: ${wrong}`);
        else
          lines.push(
            `${f.file}: ${f.size} bytes for ${board}, SHA-256 matches; ${f.manifest} signed, first shipped in ${f.firstShipped}`,
          );
      }
    }
  }
  const targets = Object.keys(r.runtime.targets);
  lines.push(
    `Bun ${r.runtime.bun} for ${targets.join(", ") || "no target"}: downloaded from Bun's own release by the hub that installs, and checked then`,
  );
  const named = new Set([
    RELEASE_INDEX_FILE,
    RELEASE_SIG_FILE,
    r.hub.file,
    ...Object.values(r.firmware).flatMap((f) => [f.file, f.manifest]),
  ]);
  const others = readdirSync(dir).filter((n) => !named.has(n));
  if (others.length)
    lines.push(
      `Not part of the release (not checked, not published by a hub): ${others.sort().join(", ")}`,
    );
  return done(r);
}
