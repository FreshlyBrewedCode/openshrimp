#!/usr/bin/env bun
/**
 * Puts a release together from what the release workflow built (docs/agents/releases.md, "The
 * release workflow"; epic #227): the hub's tarball and its index part (`pack-hub.ts`), the
 * firmware images (`firmware.yml`), Bun's official zips (downloaded by the job); then signs it
 * and checks it as a hub would. The workflow stays thin: every decision is here, and tested
 * (`assemble.test.ts`).
 *
 *   bun scripts/release/assemble.ts tags [--list <file>]
 *   bun scripts/release/assemble.ts order <dir> --tag <tag> (--key <hex> … | --trusted)
 *   bun scripts/release/assemble.ts prepare --hub <dir> --firmware <dir> --runtime <dir>
 *       --commit <sha> --out <dir> [--previous <dir> --previous-tag <tag> (--key <hex> … | --trusted)]
 *       [--min-hub-order <n>]
 *   bun scripts/release/assemble.ts publishable <dir> --remote-tags <file> [--newest <dir>]
 *       (--key <hex> … | --trusted) --commit <sha> [--main-tip <sha>]
 *   bun scripts/release/assemble.ts sign <dir> [--dry-run] [--seed-stdin]
 *   bun scripts/release/assemble.ts verify <dir> (--key <hex> … | --trusted) [--dry-run]
 *   bun scripts/release/assemble.ts files <dir>
 *
 * - `tags`: the newest release tag in the clone (or in `--list`, a file of tags, one a line),
 *   and the newest pre-release tag (`newest=`, `prerelease=`; empty when there is none), for
 *   `$GITHUB_OUTPUT`.
 * - `order`: checks a previous release's `release.json` and `.sig` (downloaded from GitHub; its
 *   tag only found it, the signed index is what counts) and prints its `order=` and `version=`.
 * - `prepare`: writes the release's folder, unsigned: the tarball, the images, a draft `fw-v1`
 *   manifest per board and `release.json`. A board whose image has the SHA-256 it had in the
 *   previous release **of the same channel** keeps that release's manifest fields (the release it
 *   first shipped in and its order): its manifest is signed again, which with the same key gives
 *   the same bytes. Any other image gets a new manifest (this version, this order). The previous
 *   release's index must say it is the release its tag names.
 * - `publishable`: whether this release may be published now (`notPublishable`): every release
 *   tag of the remote (`git ls-remote`, merged into this commit or not), the newest release's
 *   index (downloaded, verified), and this run's commit and main's tip. A run re-run days later
 *   never publishes older code after newer code, nor an order taken already.
 * - `sign`: signs the folder's manifests and its index with one key, its seed from
 *   `OPENSHRIMP_SIGNING_SEED` or stdin (`--seed-stdin`), never an argument (as `sign.ts`). Signing
 *   a folder signed before (a dry run's, by a throwaway key) signs it again. `--dry-run` writes
 *   `DRY-RUN.txt` into it: what it is, which key signed it, that no hub trusts that key.
 * - `verify`: what a hub does with a release: the signature before anything is read, then every
 *   file against the index (size, SHA-256), each manifest against its image and the index, and
 *   the tarball's stamp against the index. `--dry-run` allows `DRY-RUN.txt`; without it, a folder
 *   that has one is refused (a dry run is never published).
 * - `files`: the files a release attaches, one per line: the index, its signature and the files
 *   it names (never `DRY-RUN.txt`).
 *
 * **Keys:** `--key <hex>` is a pre-release key's public half (the dry run's throwaway key);
 * `--trusted` takes the keys the hub compiles in (`packages/hub/src/update/release-keys.ts`),
 * both lists, each key for its own channel: `STABLE_RELEASE_KEYS` for stable indexes,
 * `PRERELEASE_KEYS` for pre-releases (both empty until the owner makes a key). Test keys are
 * never accepted. The hub's own `openshrimp update verify-dir` runs beside `verify` in the
 * workflow; `verify` adds what it does not check (no file the index does not name, the dry run's
 * note, the tarball's `RELEASE.json`).
 *
 * Exit 0 when done, 1 when refused (in words, on stderr), 2 for a wrong call.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import {
  BOARD_C6,
  BOARD_S3,
  encodeManifest,
  firmwareFiles,
  hubTarballFile,
  readManifest,
  ReleaseIndex,
  RELEASE_INDEX_FILE,
  type ReleaseChannel,
  RELEASE_INDEX_MAX,
  RELEASE_SIG_BYTES,
  RELEASE_SIG_FILE,
  releaseTag,
  orderTooFar,
  verifyRelease,
  type ReleaseKey,
} from "../../packages/protocol/src/index.ts";
import { checkImage, type FirmwareImage } from "../../packages/hub/src/update/image.ts";
import {
  BOARDS,
  checkManifest,
  manifestFor,
  mismatch,
  signManifest,
  type ManifestFields,
} from "../../packages/hub/src/update/manifest.ts";
import {
  BUILT_IN_RELEASE_KEYS,
  trustedKeys,
  type ReleaseKeyLists,
} from "../../packages/hub/src/update/release-keys.ts";
import {
  compareVersions,
  formatVersion,
  newestReleaseTag,
  parseTag,
  parseVersion,
} from "./version.ts";
import { isTestKey, keyOf, parseSeed, REPO_ROOT, SEED_ENV, type Key } from "./seed.ts";
import { signRelease } from "./sign.ts";
import { restamp, type IndexPart } from "./pack-hub.ts";

// A release's layout is the protocol's (packages/protocol/src/release.ts), shared with the hub.
export const INDEX_FILE = RELEASE_INDEX_FILE;
export const SIG_FILE = RELEASE_SIG_FILE;
export const DRY_RUN_FILE = "DRY-RUN.txt";
export const firmwareFile = (board: string) => firmwareFiles(board).image;
export const manifestFile = (board: string) => firmwareFiles(board).manifest;
const FIRMWARE = /^shrimp-firmware-([a-z0-9][a-z0-9.-]*)\.bin$/;
const HUB_PART = /^openshrimp-hub-.+\.json$/;

export class Refused extends Error {}

const sha256 = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const read = (file: string) => new Uint8Array(readFileSync(file));

// ---------------------------------------------------------------------------------------------
// Keys

/** A pre-release key's public half (64 hex characters): it signs `prerelease` only. */
export function prereleaseKey(text: string): ReleaseKey | string {
  if (!/^[0-9a-f]{64}$/.test(text)) return `a public key is 64 lowercase hex characters`;
  return { public: new Uint8Array(Buffer.from(text, "hex")), channels: ["prerelease"] };
}

/** A stable key's public half (64 hex characters): it signs `stable` only (a dry run's). */
export function stableKey(text: string): ReleaseKey | string {
  const k = prereleaseKey(text);
  return typeof k === "string" ? k : { public: k.public, channels: ["stable"] };
}

/**
 * The keys a hub compiles in (`release-keys.ts`), as a hub on the pre-release channel checks a
 * release with them: the stable keys for stable indexes, the pre-release keys for pre-release
 * indexes. During a key rotation both the old
 * and the new key are in the list, so the previous release (signed by the old one) still reads.
 */
export const hubTrustedKeys = (lists: ReleaseKeyLists = BUILT_IN_RELEASE_KEYS): ReleaseKey[] =>
  trustedKeys("prerelease", lists);

// ---------------------------------------------------------------------------------------------
// tags, order: the previous release

/** The newest release tag, the newest pre-release tag and the newest stable tag (by version). */
export function previousTags(tags: readonly string[]): {
  newest: string | null;
  prerelease: string | null;
  stable: string | null;
} {
  const sorted = (pre: boolean) =>
    tags
      .filter((t) => parseTag(t) !== null && (parseTag(t)!.pre !== null) === pre)
      .sort((a, b) => compareVersions(parseTag(a)!, parseTag(b)!));
  return {
    newest: newestReleaseTag([...tags]),
    prerelease: sorted(true).at(-1) ?? null,
    stable: sorted(false).at(-1) ?? null,
  };
}

/** A previous release's index, checked: its signature by a key given, and that it is `tag`'s. */
export async function readPrevious(
  dir: string,
  keys: readonly ReleaseKey[],
  tag?: string,
): Promise<{ index: ReleaseIndex; key: ReleaseKey }> {
  for (const f of [INDEX_FILE, SIG_FILE])
    if (!existsSync(join(dir, f))) throw new Refused(`the previous release has no ${f} in ${dir}`);
  if (keys.length === 0)
    throw new Refused(
      "no key to check the previous release with: the hub trusts no pre-release key yet",
    );
  const check = await verifyRelease(read(join(dir, INDEX_FILE)), read(join(dir, SIG_FILE)), keys);
  if (!check.ok) throw new Refused(`the previous release: ${check.message}`);
  if (tag !== undefined && releaseTag(check.index.version) !== tag)
    throw new Refused(
      `the release found as ${tag} says it is ${check.index.version}: its tag and its index disagree`,
    );
  const key = keys.find((k) => idOf(k.public) === check.keyId)!;
  return { index: check.index, key };
}

const idOf = (pub: Uint8Array) => sha256(pub).slice(0, 16);

// ---------------------------------------------------------------------------------------------
// prepare

export interface PrepareOptions {
  /** The folder `pack-hub.ts` wrote: the tarball and `openshrimp-hub-<version>.json`. */
  hub: string;
  /** The folder holding `shrimp-firmware-<board>.bin`, one per board (and their `.sha256`). */
  firmware: string;
  /** The folder holding Bun's zips, by their URLs' names (`bun-linux-x64.zip`). */
  runtime: string;
  /** The commit the release is built from: the hub's part must name it. */
  commit: string;
  /** The previous release of this channel (its index, signature and manifests), if any. */
  previous?: string | null;
  /** The tag it was found by: its index must say it is that release. */
  previousTag?: string;
  /** The keys the previous release is checked with. */
  previousKeys?: readonly ReleaseKey[];
  /** The lowest order of a hub that may update to this release (0: any). */
  minHubOrder?: number;
  out: string;
}

export interface Prepared {
  index: ReleaseIndex;
  /** Per board: whether its manifest is the previous release's, and why (in words). */
  firmware: Record<string, { reused: boolean; why: string }>;
}

function readPart(dir: string): IndexPart {
  if (!existsSync(dir)) throw new Refused(`no hub folder ${dir}`);
  const parts = readdirSync(dir).filter((f) => HUB_PART.test(f));
  if (parts.length !== 1)
    throw new Refused(
      `${dir} must hold one openshrimp-hub-<version>.json (pack-hub.ts), not ${parts.length}`,
    );
  return JSON.parse(readFileSync(join(dir, parts[0]!), "utf8")) as IndexPart;
}

function checkFile(file: string, want: { size: number; sha256: string }, what: string) {
  if (!existsSync(file)) throw new Refused(`${what}: no file ${basename(file)}`);
  const b = read(file);
  if (b.length !== want.size || sha256(b) !== want.sha256)
    throw new Refused(`${what}: ${basename(file)} is not the file named (its size or SHA-256)`);
  return b;
}

/** The images in a folder, by board, each checked and on the board its name says. */
export function readImages(dir: string): Map<string, { file: string; image: FirmwareImage }> {
  if (!existsSync(dir)) throw new Refused(`no firmware folder ${dir}`);
  const out = new Map<string, { file: string; image: FirmwareImage }>();
  for (const f of readdirSync(dir).sort()) {
    const board = FIRMWARE.exec(f)?.[1];
    if (!board) continue;
    const bytes = read(join(dir, f));
    const r = checkImage(bytes);
    if (!r.ok) throw new Refused(`${f}: ${r.error}`);
    const made = BOARDS[r.image.chip]?.board;
    if (made !== board)
      throw new Refused(`${f} is named for ${board}, but its image is for ${made ?? "no board"}`);
    // firmware.yml writes `<sha256>  <file>` next to it: the image must still be that one.
    const side = join(dir, `${f}.sha256`);
    if (existsSync(side) && readFileSync(side, "utf8").split(/\s+/)[0] !== r.image.sha256)
      throw new Refused(`${f} is not the image its .sha256 names`);
    out.set(board, { file: join(dir, f), image: r.image });
  }
  if (out.size === 0)
    throw new Refused(`no firmware image (shrimp-firmware-<board>.bin) in ${dir}`);
  return out;
}

/** The fields of a manifest that is the previous release's, or why it is not reused. */
async function reusable(
  board: string,
  image: FirmwareImage,
  channel: string,
  previous: { dir: string; index: ReleaseIndex; key: ReleaseKey } | null,
): Promise<{ fields: ManifestFields; why: string } | { fields: null; why: string }> {
  if (!previous) return { fields: null, why: "no previous release" };
  const p = previous.index;
  if (p.channel !== channel)
    return {
      fields: null,
      why: `the previous release (${p.version}) is on the ${p.channel} channel, not ${channel}: firmware is compared within one channel`,
    };
  const entry = p.firmware[board];
  if (!entry) return { fields: null, why: `${p.version} has no firmware for ${board}` };
  if (entry.sha256 !== image.sha256 || entry.size !== image.size)
    return { fields: null, why: `the image changed since ${p.version}` };
  const file = join(previous.dir, entry.manifest);
  if (!existsSync(file))
    throw new Refused(
      `the previous release names ${entry.manifest}, which is not in ${previous.dir}`,
    );
  const c = checkManifest(read(file), { release: [previous.key.public] });
  if (!c.ok) throw new Refused(`${p.version}'s ${entry.manifest}: ${c.message}`);
  const wrong = mismatch(c.manifest, image);
  if (wrong) throw new Refused(`${p.version}'s ${entry.manifest}: ${wrong}`);
  if (c.manifest.version !== entry.firstShipped || c.manifest.order !== entry.order)
    throw new Refused(`${p.version}'s ${entry.manifest} and its index disagree on the release`);
  const { keyId: _k, signature: _s, ...fields } = c.manifest;
  return {
    fields,
    why: `the image is ${p.version}'s: its manifest (first shipped in ${fields.version}, order ${fields.order}) is signed again`,
  };
}

/** Writes the release's folder, unsigned (draft manifests, no `release.json.sig`). */
export async function prepare(o: PrepareOptions): Promise<Prepared> {
  const part = readPart(o.hub);
  if (part.commit !== o.commit)
    throw new Refused(`the hub was packed from ${part.commit}, not ${o.commit}`);
  if (part.hub.file !== hubTarballFile(part.version))
    throw new Refused(`the hub's tarball is ${part.hub.file}, not ${hubTarballFile(part.version)}`);
  const tarball = checkFile(join(o.hub, part.hub.file), part.hub, "the hub");

  // Bun's zips: the pins are flake.nix's (pack-hub.ts); the sizes come from the files.
  const targets: ReleaseIndex["runtime"]["targets"] = {};
  for (const [target, pin] of Object.entries(part.runtime.targets)) {
    const file = join(o.runtime, basename(new URL(pin.url).pathname));
    if (!existsSync(file))
      throw new Refused(`Bun for ${target}: no ${basename(file)} in ${o.runtime}`);
    const b = read(file);
    if (sha256(b) !== pin.sha256)
      throw new Refused(`Bun for ${target}: ${basename(file)} is not the zip flake.nix pins`);
    targets[target] = { url: pin.url, size: b.length, sha256: pin.sha256 };
  }

  let previous: { dir: string; index: ReleaseIndex; key: ReleaseKey } | null = null;
  if (o.previous) {
    const p = await readPrevious(o.previous, o.previousKeys ?? [], o.previousTag);
    if (p.index.order >= part.order)
      throw new Refused(
        `the previous release ${p.index.version} has order ${p.index.order}, not below this one's ${part.order}`,
      );
    const far = orderTooFar(part.order, p.index.order);
    if (far) throw new Refused(`this release: ${far}`);
    previous = { dir: o.previous, ...p };
  }

  const images = readImages(o.firmware);
  if (existsSync(o.out) && readdirSync(o.out).length > 0)
    throw new Refused(`${o.out} is not empty`);
  mkdirSync(o.out, { recursive: true });

  const firmware: ReleaseIndex["firmware"] = {};
  const how: Prepared["firmware"] = {};
  for (const [board, { file, image }] of images) {
    const old = await reusable(board, image, part.channel, previous);
    let fields = old.fields;
    if (!fields) {
      const made = manifestFor(image, { version: part.version, order: part.order });
      if (!made.ok) throw new Refused(`${basename(file)}: ${made.error}`);
      fields = made.fields;
    }
    // A draft: zeros for the key id and the signature (it never verifies until `sign`).
    const draft = encodeManifest({
      ...fields,
      keyId: new Uint8Array(8),
      signature: new Uint8Array(64),
    });
    copyFileSync(file, join(o.out, firmwareFile(board)));
    writeFileSync(join(o.out, manifestFile(board)), draft);
    firmware[board] = {
      file: firmwareFile(board),
      size: image.size,
      sha256: image.sha256,
      manifest: manifestFile(board),
      firstShipped: fields.version,
      order: fields.order,
    };
    how[board] = {
      reused: old.fields !== null,
      why: old.fields ? old.why : `a new manifest (${old.why})`,
    };
  }

  const index = {
    format: "openshrimp/hub-v1",
    version: part.version,
    order: part.order,
    channel: part.channel,
    commit: part.commit,
    protocol: part.protocol,
    minHubOrder: o.minHubOrder ?? 0,
    hub: part.hub,
    runtime: { bun: part.runtime.bun, targets },
    firmware,
  };
  const r = ReleaseIndex.safeParse(index);
  if (!r.success) {
    const i = r.error.issues[0]!;
    throw new Refused(`the index would not read: ${i.path.join(".")}: ${i.message}`);
  }
  const bytes = new TextEncoder().encode(`${JSON.stringify(index, null, 2)}\n`);
  if (bytes.length > RELEASE_INDEX_MAX)
    throw new Refused(`the index would be ${bytes.length} bytes, over ${RELEASE_INDEX_MAX}`);
  writeFileSync(join(o.out, part.hub.file), tarball);
  writeFileSync(join(o.out, INDEX_FILE), bytes);
  return { index: r.data, firmware: how };
}

// ---------------------------------------------------------------------------------------------
// sign

/** The words in a dry run's folder: it is not a release, and no hub trusts its key. */
export const dryRunNote = (index: ReleaseIndex, keyId: string) =>
  `DRY RUN: NOT A RELEASE, NOT PUBLISHED.

This folder is what the release workflow would publish as ${index.version} (order ${index.order},
${index.channel}, commit ${index.commit}). It was signed with a throwaway key (key id ${keyId})
made inside the job and gone with it: no hub trusts that key, so no hub takes this as a release.
It is for checking the release workflow, and for trying a hub's update path by hand with the
throwaway key's public half (written in the run's summary).
`;

function readIndexLoose(dir: string): { bytes: Uint8Array; index: ReleaseIndex } {
  const file = join(dir, INDEX_FILE);
  if (!existsSync(file)) throw new Refused(`no ${INDEX_FILE} in ${dir}`);
  const bytes = read(file);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Refused(`${INDEX_FILE} is not JSON`);
  }
  const r = ReleaseIndex.safeParse(body);
  if (!r.success) throw new Refused(`${INDEX_FILE} is not an index: ${r.error.issues[0]!.message}`);
  return { bytes, index: r.data };
}

// Enforce today's shipping policy at the workflow boundary. Reading a previous
// release, including a C6-only one, must keep working on both channels.
function requireBoards(index: ReleaseIndex) {
  for (const board of [BOARD_C6, BOARD_S3])
    if (!index.firmware[board]) throw new Refused(`missing firmware for ${board}`);
}

export interface SignOptions {
  dryRun: boolean;
  /** The channel the folder must be for: the workflow says which key it holds (`--for`). */
  channel?: ReleaseChannel;
  /** The hub's key lists: a key listed for the other channel never signs (default: built in). */
  lists?: ReleaseKeyLists;
}

/**
 * Why `key` may not sign a release of `channel`, or null. A key the hub lists for the other
 * channel never signs: a pre-release key never makes a stable release (its seed lives in the
 * `prerelease` environment, which every merge to main reaches), and a stable key never makes a
 * pre-release (its use stays the protected flow's). A hub would refuse either anyway
 * (`trustedKeys` ties each key to its channel); this says so before anything is published.
 */
export function wrongChannelKey(
  key: Key,
  channel: ReleaseChannel,
  lists: ReleaseKeyLists = BUILT_IN_RELEASE_KEYS,
): string | null {
  const listed = (l: readonly Uint8Array[]) => l.some((k) => idOf(k) === key.id);
  if (channel === "stable" && listed(lists.prerelease))
    return `key ${key.id} is a pre-release key: it never signs for the stable channel`;
  if (channel === "prerelease" && listed(lists.stable))
    return `key ${key.id} is a stable key: it signs stable releases only`;
  return null;
}

/** Signs a prepared (or signed before) folder: every manifest, then the index. */
export async function signDir(dir: string, key: Key, o: SignOptions): Promise<string[]> {
  if (isTestKey(key)) throw new Refused(`key ${key.id} is a test key: it never signs a release`);
  const { bytes, index } = readIndexLoose(dir);
  if (o.channel !== undefined && index.channel !== o.channel)
    throw new Refused(
      `${INDEX_FILE} is a ${index.channel} release, and this key is for ${o.channel} releases`,
    );
  const wrongKey = wrongChannelKey(key, index.channel, o.lists);
  if (wrongKey) throw new Refused(wrongKey);
  const said: string[] = [];
  for (const [board, f] of Object.entries(index.firmware)) {
    const file = join(dir, f.manifest);
    if (!existsSync(file)) throw new Refused(`no ${f.manifest} in ${dir}`);
    const m = readManifest(read(file));
    if (!m.ok) throw new Refused(`${f.manifest}: not a firmware manifest (${m.error})`);
    const image = checkImage(read(join(dir, f.file)));
    if (!image.ok) throw new Refused(`${f.file}: ${image.error}`);
    const wrong = mismatch(m.manifest, image.image);
    if (wrong) throw new Refused(`${f.manifest}: ${wrong}`);
    if (
      m.manifest.version !== f.firstShipped ||
      m.manifest.order !== f.order ||
      m.manifest.board !== board
    )
      throw new Refused(`${f.manifest} and ${INDEX_FILE} disagree on the release or the board`);
    const { keyId: _k, signature: _s, ...fields } = m.manifest;
    const signed = signManifest(fields, key.seed);
    const c = checkManifest(signed, { release: [key.public] });
    if (!c.ok) throw new Refused(`${f.manifest}: not signed: ${c.message}`);
    writeFileSync(file, signed);
    said.push(
      `Signed ${f.manifest} (${board}, first shipped in ${fields.version}, order ${fields.order}).`,
    );
  }
  const sig = signRelease(bytes, key);
  const check = await verifyRelease(bytes, sig, [
    { public: key.public, channels: ["stable", "prerelease"] },
  ]);
  if (!check.ok) throw new Refused(`${INDEX_FILE}: not signed: ${check.message}`);
  writeFileSync(join(dir, SIG_FILE), sig);
  said.push(
    `Signed ${INDEX_FILE} (${index.version}, order ${index.order}, ${index.channel}) with key ${key.id}.`,
  );
  const note = join(dir, DRY_RUN_FILE);
  if (o.dryRun) {
    writeFileSync(note, dryRunNote(index, key.id));
    said.push(`Wrote ${DRY_RUN_FILE}: a dry run, signed with a key no hub trusts.`);
  } else rmSync(note, { force: true });
  return said;
}

// ---------------------------------------------------------------------------------------------
// verify

/** The files a release attaches: the index, its signature, and every file it names. */
export const releaseFiles = (index: ReleaseIndex): string[] => [
  INDEX_FILE,
  SIG_FILE,
  index.hub.file,
  ...Object.values(index.firmware).flatMap((f) => [f.file, f.manifest]),
];

export type Verified =
  | { ok: true; index: ReleaseIndex; keyId: string }
  | { ok: false; problems: string[] };

/**
 * Checks a release's folder as a hub would: the signature with the keys given (test keys never),
 * before anything is read; then each file against the index; each manifest signed by the same
 * key, for its image, as the index says; the tarball's stamp against the index.
 */
export async function verifyDir(
  dir: string,
  keys: readonly ReleaseKey[],
  o: { dryRun: boolean },
): Promise<Verified> {
  const fail = (...problems: string[]): Verified => ({ ok: false, problems });
  for (const f of [INDEX_FILE, SIG_FILE])
    if (!existsSync(join(dir, f))) return fail(`no ${f} in ${dir}`);
  if (keys.length === 0) return fail("no key to check with: the hub trusts no pre-release key yet");
  const check = await verifyRelease(read(join(dir, INDEX_FILE)), read(join(dir, SIG_FILE)), keys);
  if (!check.ok) return fail(check.message);
  const { index, keyId } = check;
  const key = keys.find((k) => idOf(k.public) === keyId)!;
  const problems: string[] = [];

  const named = releaseFiles(index);
  for (const f of readdirSync(dir).sort()) {
    if (named.includes(f)) continue;
    if (f === DRY_RUN_FILE && o.dryRun) continue;
    problems.push(
      f === DRY_RUN_FILE
        ? `${f}: this folder is a dry run's, signed with a throwaway key: it is never published`
        : `${f} is not a file of this release`,
    );
  }
  const file = (name: string, want: { size: number; sha256: string }) => {
    const p = join(dir, name);
    if (!existsSync(p)) return (problems.push(`${name} is missing`), null);
    const b = read(p);
    if (b.length !== want.size || sha256(b) !== want.sha256)
      return (problems.push(`${name} is not the file the index names (its size or SHA-256)`), null);
    return b;
  };

  for (const [board, f] of Object.entries(index.firmware)) {
    const bytes = file(f.file, f);
    if (!bytes) continue;
    const image = checkImage(bytes);
    if (!image.ok) {
      problems.push(`${f.file}: ${image.error}`);
      continue;
    }
    const mp = join(dir, f.manifest);
    if (!existsSync(mp)) {
      problems.push(`${f.manifest} is missing`);
      continue;
    }
    const c = checkManifest(read(mp), { release: [key.public] });
    if (!c.ok) {
      problems.push(`${f.manifest}: ${c.message} (the index is signed by key ${keyId})`);
      continue;
    }
    const wrong = mismatch(c.manifest, image.image);
    if (wrong) problems.push(`${f.manifest}: ${wrong}`);
    if (c.manifest.board !== board)
      problems.push(`${f.manifest} is for ${c.manifest.board}, not ${board}`);
    if (c.manifest.version !== f.firstShipped || c.manifest.order !== f.order)
      problems.push(
        `${f.manifest} says ${c.manifest.version} (order ${c.manifest.order}), the index ${f.firstShipped} (order ${f.order})`,
      );
  }

  const tarball = file(index.hub.file, index.hub);
  if (tarball) {
    const stamp = await readStamp(tarball);
    const want = {
      version: index.version,
      order: index.order,
      channel: index.channel,
      commit: index.commit,
      protocol: index.protocol,
      runtime: { bun: index.runtime.bun },
    };
    if (typeof stamp === "string") problems.push(`${index.hub.file}: ${stamp}`);
    else if (JSON.stringify(stamp) !== JSON.stringify(want))
      problems.push(
        `${index.hub.file}: its RELEASE.json is not this release's: ${JSON.stringify(stamp)}`,
      );
  }
  return problems.length ? { ok: false, problems } : { ok: true, index, keyId };
}

/** The stamp (`RELEASE.json`) of a hub tarball, or why there is none. */
async function readStamp(tarball: Uint8Array): Promise<unknown> {
  const tmp = mkdtempSync(join(tmpdir(), "openshrimp-assemble-"));
  try {
    await new Bun.Archive(tarball).extract(tmp);
    const top = readdirSync(tmp);
    if (top.length !== 1) return "the tarball does not hold one folder";
    const s = join(tmp, top[0]!, "RELEASE.json");
    if (!existsSync(s)) return "the tarball has no RELEASE.json";
    return JSON.parse(readFileSync(s, "utf8"));
  } catch (e) {
    return `the tarball does not unpack: ${(e as Error).message}`;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// publishable: a release is published in order, or not at all

export interface PublishableInput {
  /** The index of the release about to be published (the folder `assemble` made and checked). */
  index: ReleaseIndex;
  /** Every release tag on the remote, merged into this commit or not. */
  remoteTags: readonly string[];
  /** The newest release's index (by its tag's version), read and verified; null when none. */
  newest: ReleaseIndex | null;
  /** The commit this run builds. */
  commit: string;
  /** Main's tip now; null in a dry run (not checked). */
  mainTip: string | null;
}

/**
 * Why this release may not be published now, or null when it may. A run re-run days later (its
 * artifact lives 14 days) must not publish older code after newer code, nor take an order that
 * is already taken: this release must be the commit of the run and main's tip, its tag must be
 * new, its version above the newest release's and its order exactly one past it (1 for the
 * first).
 */
export function notPublishable(i: PublishableInput): string | null {
  const { index } = i;
  if (index.commit !== i.commit)
    return `the release is built from ${index.commit}, not this run's commit ${i.commit}`;
  if (i.mainTip !== null && i.mainTip !== i.commit)
    return `main has moved on to ${i.mainTip}: only main's tip is released (the run for it releases this one's changes too)`;
  const tag = releaseTag(index.version);
  if (i.remoteTags.includes(tag)) return `${tag} exists already`;
  const newestTag = newestReleaseTag([...i.remoteTags]);
  if (newestTag === null) {
    if (i.newest !== null) return "a newest release was given, but no release tag exists";
    return index.order === 1 ? null : `the first release has order 1, not ${index.order}`;
  }
  if (i.newest === null) return `the newest release, ${newestTag}, was not read`;
  if (releaseTag(i.newest.version) !== newestTag)
    return `the newest release tag is ${newestTag}, but the index read says ${i.newest.version}`;
  if (compareVersions(parseVersion(index.version)!, parseVersion(i.newest.version)!) <= 0)
    return `${index.version} is not newer than ${i.newest.version}, published already`;
  if (index.order !== i.newest.order + 1)
    return `the order ${index.order} is not one past ${i.newest.version}'s ${i.newest.order}`;
  // Exactly one past the newest, so never more than RELEASE_ORDER_STEP_MAX: said once more here,
  // as every reader of an order says it.
  const far = orderTooFar(index.order, i.newest.order);
  if (far) return far;
  return null;
}

// ---------------------------------------------------------------------------------------------
// promote: a stable release from a chosen pre-release (docs/agents/releases.md, "A stable
// release"). Nothing is built: the files a pre-release carried, checked against its signed
// index, become the stable release's.

export interface PromotionInput {
  /** The pre-release's index, verified with a pre-release key. */
  from: ReleaseIndex;
  /** The tag it was found by. */
  fromTag: string;
  /** The commit that tag points at in the clone; null in a dry run (the tag does not exist). */
  tagCommit: string | null;
  /** Whether the pre-release's commit is on main. */
  onMain: boolean;
  /** Every release tag on the remote (a dry run adds the pre-release's own). */
  remoteTags: readonly string[];
  /** The newest release's index (by its tag's version), read and verified; null when none. */
  newest: ReleaseIndex | null;
  /** Promote it even though a newer pre-release exists. */
  allowOlder: boolean;
}

export type Promotion =
  | { ok: true; version: string; tag: string; order: number }
  | { ok: false; why: string };

/**
 * Whether this pre-release may become a stable release now, and as which: the version without
 * its `-pre.N`, tagged `v<version>`, with the order one past the newest release's (the stable
 * release is the newest of all, so the order keeps counting up on both channels). Refused: a
 * release that is not a published pre-release of this repository's main, a stable version that
 * exists already (a run again after publishing) or is not above every release (the last stable
 * one among them), and, unless asked, a pre-release older than the newest one.
 */
export function promotion(i: PromotionInput): Promotion {
  const no = (why: string): Promotion => ({ ok: false, why });
  const { from } = i;
  if (from.channel !== "prerelease") return no(`${from.version} is not a pre-release`);
  if (releaseTag(from.version) !== i.fromTag)
    return no(`the release found as ${i.fromTag} says it is ${from.version}`);
  if (!i.remoteTags.includes(i.fromTag)) return no(`${i.fromTag} is not a published release`);
  if (i.tagCommit !== null && i.tagCommit !== from.commit)
    return no(
      `${i.fromTag} points at ${i.tagCommit}, but its index says it was built from ${from.commit}`,
    );
  if (!i.onMain) return no(`${from.commit}, which ${i.fromTag} was built from, is not on main`);
  const pre = parseVersion(from.version)!;
  const version = formatVersion({ ...pre, pre: null });
  const tag = releaseTag(version);
  if (i.remoteTags.includes(tag))
    return no(`${tag} exists already: a stable release is made once (was it published before?)`);
  const t = previousTags(i.remoteTags);
  if (t.stable !== null && compareVersions(parseTag(t.stable)!, parseTag(tag)!) > 0)
    return no(`${version} is not above the last stable release, ${t.stable}`);
  if (t.prerelease !== null && t.prerelease !== i.fromTag) {
    if (!i.allowOlder)
      return no(
        `${t.prerelease} is newer than ${i.fromTag}: promote the newest pre-release, or allow the one just before it on purpose (hubs on the pre-release channel would go back to its code)`,
      );
    // Data stays readable by the release just before (ADR 0016), not by any older one.
    const pres = i.remoteTags
      .filter((x) => parseTag(x)?.pre != null)
      .sort((a, b) => compareVersions(parseTag(a)!, parseTag(b)!));
    const before = pres.at(-2) ?? null;
    if (before !== i.fromTag)
      return no(
        `only the pre-release just before the newest (${before ?? "none"}) may be made stable on purpose, not ${i.fromTag}: hubs on the pre-release channel would go back further than the one release whose data the newest promises to keep readable`,
      );
  }
  if (t.newest === null || i.newest === null) return no("the newest release was not read");
  if (releaseTag(i.newest.version) !== t.newest)
    return no(`the newest release tag is ${t.newest}, but the index read says ${i.newest.version}`);
  if (compareVersions(parseVersion(version)!, parseVersion(i.newest.version)!) <= 0)
    return no(
      `${version} would not be the newest release: ${i.newest.version} is above it (a stable release comes after every release before it)`,
    );
  if (i.newest.order + 1 > 0xffffffff) return no("the order would pass the u32");
  if (from.order > i.newest.order)
    return no(`${from.version}'s order ${from.order} is above the newest release's`);
  const far = orderTooFar(i.newest.order, from.order);
  if (far) return no(`the newest release, ${i.newest.version}: ${far}`);
  return { ok: true, version, tag, order: i.newest.order + 1 };
}

export interface PromoteOptions {
  /** The pre-release's files (its index, signature, tarball, images and manifests). */
  from: string;
  fromTag: string;
  /** The keys the pre-release is checked with: the hub's, or the dry run's throwaway key. */
  fromKeys: readonly ReleaseKey[];
  /** A dry run: the pre-release is this run's artifact (with its DRY-RUN.txt), never published. */
  dryRun: boolean;
  tagCommit: string | null;
  onMain: boolean;
  remoteTags: readonly string[];
  newest: ReleaseIndex | null;
  /** The previous stable release (its index, signature and manifests), read and verified. */
  previous: { dir: string; index: ReleaseIndex; key: ReleaseKey } | null;
  allowOlder: boolean;
  out: string;
}

export interface Promoted {
  index: ReleaseIndex;
  from: ReleaseIndex;
  firmware: Record<string, { reused: boolean; why: string }>;
}

/**
 * Writes the stable release's folder, unsigned, from a pre-release's verified files: the same
 * images; the hub's tarball with the same files but its stamp (`restamp`); a manifest per board
 * for the stable channel (the previous stable release's when the image is the same, else new,
 * with this release's version and order, the pre-release manifest's lowest order and floor).
 * `sign`, `verify` and `files` then take it as they take a pre-release's folder.
 */
export async function promote(o: PromoteOptions): Promise<Promoted> {
  const v = await verifyDir(o.from, o.fromKeys, { dryRun: o.dryRun });
  if (!v.ok) throw new Refused(`the pre-release ${o.fromTag}:\n  ${v.problems.join("\n  ")}`);
  const from = v.index;
  let remoteTags = o.remoteTags;
  let newest = o.newest;
  if (o.dryRun) {
    // This run's pre-release stands in for a published one: the newest, unless one is newer.
    remoteTags = [...remoteTags, o.fromTag];
    if (!newest || compareVersions(parseVersion(from.version)!, parseVersion(newest.version)!) > 0)
      newest = from;
  }
  const p = promotion({
    from,
    fromTag: o.fromTag,
    tagCommit: o.tagCommit,
    onMain: o.onMain,
    remoteTags,
    newest,
    allowOlder: o.allowOlder,
  });
  if (!p.ok) throw new Refused(`${o.fromTag} is not made stable: ${p.why}`);
  if (o.previous) {
    if (o.previous.index.channel !== "stable")
      throw new Refused(`the previous stable release ${o.previous.index.version} is not stable`);
    if (o.previous.index.order >= p.order)
      throw new Refused(`the previous stable release's order is not below ${p.order}`);
  }
  if (existsSync(o.out) && readdirSync(o.out).length > 0)
    throw new Refused(`${o.out} is not empty`);
  mkdirSync(o.out, { recursive: true });

  const hub = await restamp(read(join(o.from, from.hub.file)), {
    version: p.version,
    order: p.order,
  }).catch((e: Error) => {
    throw new Refused(`${from.hub.file}: ${e.message}`);
  });
  writeFileSync(join(o.out, hub.file), hub.tarball);

  const firmware: ReleaseIndex["firmware"] = {};
  const how: Promoted["firmware"] = {};
  for (const [board, f] of Object.entries(from.firmware)) {
    const bytes = read(join(o.from, f.file));
    const image = checkImage(bytes);
    if (!image.ok) throw new Refused(`${f.file}: ${image.error}`);
    const pm = readManifest(read(join(o.from, f.manifest)));
    if (!pm.ok) throw new Refused(`${f.manifest}: ${pm.error}`);
    const old = await reusable(board, image.image, "stable", o.previous);
    let fields = old.fields;
    if (!fields) {
      const made = manifestFor(image.image, {
        version: p.version,
        order: p.order,
        minOrder: pm.manifest.minOrder,
        floor: pm.manifest.floor,
      });
      if (!made.ok) throw new Refused(`${f.file}: ${made.error}`);
      fields = made.fields;
    }
    const draft = encodeManifest({
      ...fields,
      keyId: new Uint8Array(8),
      signature: new Uint8Array(64),
    });
    writeFileSync(join(o.out, f.file), bytes);
    writeFileSync(join(o.out, f.manifest), draft);
    firmware[board] = { ...f, firstShipped: fields.version, order: fields.order };
    how[board] = {
      reused: old.fields !== null,
      why: old.fields
        ? old.why
        : `the image ${from.version} carried (the same bytes), a new stable manifest (${old.why})`,
    };
  }

  const index = {
    ...from,
    version: p.version,
    order: p.order,
    channel: "stable" as const,
    hub: { file: hub.file, size: hub.tarball.length, sha256: sha256(hub.tarball) },
    firmware,
  };
  const r = ReleaseIndex.safeParse(index);
  if (!r.success) {
    const i = r.error.issues[0]!;
    throw new Refused(`the index would not read: ${i.path.join(".")}: ${i.message}`);
  }
  const bytes = new TextEncoder().encode(`${JSON.stringify(index, null, 2)}\n`);
  if (bytes.length > RELEASE_INDEX_MAX)
    throw new Refused(`the index would be ${bytes.length} bytes, over ${RELEASE_INDEX_MAX}`);
  writeFileSync(join(o.out, INDEX_FILE), bytes);
  return { index: r.data, from, firmware: how };
}

// ---------------------------------------------------------------------------------------------
// same, signatures, apply-signatures: the signing job and the publishing job apart (docs/agents/
// releases.md, "The gate"). The job that holds a key signs and hands on only the signatures (a
// job output: no file, no action after the seed); the job that publishes holds no key, puts the
// signatures onto the same files and checks the result with the hub's keys.

/** A manifest's fields as bytes, its key id and signature left out (zeros). */
function manifestFields(bytes: Uint8Array, what: string): Uint8Array {
  const m = readManifest(bytes);
  if (!m.ok) throw new Refused(`${what}: not a firmware manifest (${m.error})`);
  return encodeManifest({ ...m.manifest, keyId: new Uint8Array(8), signature: new Uint8Array(64) });
}

/**
 * Why two release folders are not the same release, or an empty list: the index byte for byte,
 * every file it names byte for byte, each manifest by its fields (who signed it aside), and no
 * other file but a signature and a dry run's note.
 */
export function sameRelease(a: string, b: string): string[] {
  const problems: string[] = [];
  const ia = join(a, INDEX_FILE);
  const ib = join(b, INDEX_FILE);
  if (!existsSync(ia) || !existsSync(ib)) return [`both folders need a ${INDEX_FILE}`];
  if (Buffer.compare(read(ia), read(ib)) !== 0) return [`${INDEX_FILE} differs`];
  const { index } = readIndexLoose(a);
  const named = new Set(releaseFiles(index));
  for (const d of [a, b])
    for (const f of readdirSync(d))
      if (!named.has(f) && f !== DRY_RUN_FILE)
        problems.push(`${f} in ${d} is not a file of the release`);
  const manifests = new Set(Object.values(index.firmware).map((f) => f.manifest));
  for (const f of named) {
    if (f === INDEX_FILE || f === SIG_FILE) continue;
    const [pa, pb] = [join(a, f), join(b, f)];
    if (!existsSync(pa) || !existsSync(pb)) {
      problems.push(`${f} is missing in one of them`);
      continue;
    }
    const same = manifests.has(f)
      ? Buffer.compare(manifestFields(read(pa), f), manifestFields(read(pb), f)) === 0
      : Buffer.compare(read(pa), read(pb)) === 0;
    if (!same) problems.push(`${f} differs`);
  }
  return problems;
}

/** A signed folder's signatures (the index's and each manifest), as one base64 text. */
export function signaturesOf(dir: string): string {
  const { index } = readIndexLoose(dir);
  const files = [SIG_FILE, ...Object.values(index.firmware).map((f) => f.manifest)];
  const out: Record<string, string> = {};
  for (const f of files) {
    if (!existsSync(join(dir, f))) throw new Refused(`no ${f} in ${dir}: is it signed?`);
    out[f] = Buffer.from(read(join(dir, f))).toString("base64");
  }
  return Buffer.from(JSON.stringify(out)).toString("base64");
}

/**
 * Puts signatures made elsewhere onto a folder: exactly the index's signature and each
 * manifest, every manifest with the same fields as the one it replaces (only who signed it may
 * differ); the dry run's note goes. Whether they are good is `verify --trusted`'s to say next.
 */
export function applySignatures(dir: string, text: string): string[] {
  const { index } = readIndexLoose(dir);
  let given: Record<string, unknown>;
  try {
    given = JSON.parse(Buffer.from(text, "base64").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new Refused("the signatures do not read");
  }
  const want = [SIG_FILE, ...Object.values(index.firmware).map((f) => f.manifest)].sort();
  if (JSON.stringify(Object.keys(given).sort()) !== JSON.stringify(want))
    throw new Refused(
      `the signatures name ${Object.keys(given).join(", ")}, not ${want.join(", ")}`,
    );
  const said: string[] = [];
  for (const f of want) {
    const v = given[f];
    if (typeof v !== "string") throw new Refused(`the signature for ${f} is not base64`);
    const bytes = new Uint8Array(Buffer.from(v, "base64"));
    if (f === SIG_FILE) {
      if (bytes.length !== RELEASE_SIG_BYTES)
        throw new Refused(`${f} is not ${RELEASE_SIG_BYTES} bytes`);
    } else if (
      Buffer.compare(manifestFields(bytes, f), manifestFields(read(join(dir, f)), f)) !== 0
    )
      throw new Refused(`${f}: the signed manifest is not this folder's (its fields differ)`);
    writeFileSync(join(dir, f), bytes);
    said.push(`Put the signature on ${f}.`);
  }
  rmSync(join(dir, DRY_RUN_FILE), { force: true });
  return said;
}

// ---------------------------------------------------------------------------------------------
// The CLI

export interface Io {
  env: Record<string, string | undefined>;
  stdin: () => Promise<string>;
  out: (line: string) => void;
  err: (line: string) => void;
  /** The tags of the clone (`tags`); git by default. */
  tags?: () => string[];
  /** The hub's trusted pre-release keys (`--trusted`). */
  trusted?: () => ReleaseKey[];
  /** The hub's key lists, for `sign`'s check of a key's channel (built in by default). */
  lists?: ReleaseKeyLists;
  /** git in the clone (`promote`: the tag's commit, whether a commit is on main). */
  git?: (args: string[]) => { code: number; out: string };
}

const USAGE = `usage: bun scripts/release/assemble.ts
  tags [--list <file>]
  order <dir> --tag <tag> (--key <hex> … | --trusted)
  prepare --hub <dir> --firmware <dir> --runtime <dir> --commit <sha> --out <dir> [--previous <dir> --previous-tag <tag> (--key <hex> … | --trusted)] [--min-hub-order <n>]
  publishable <dir> --remote-tags <file> [--newest <dir>] (--key <hex> … | --trusted) --commit <sha> [--main-tip <sha>]
  promote <pre-release dir> --tag <tag> --out <dir> --remote-tags <file> [--newest <dir>] [--previous <dir> --previous-tag <tag>] [--main <ref>] [--allow-older] [--dry-run --key <hex>]
  same <dir> <dir>
  signatures <dir>
  apply-signatures <dir> --signatures <base64>
  sign <dir> --for stable|prerelease [--dry-run] [--seed-stdin]     (the seed: ${SEED_ENV}, or stdin)
  verify <dir> (--key <hex> … --stable-key <hex> … | --trusted) [--dry-run]
  files <dir>`;

/**
 * The release tags in a list: one tag a line, or `git ls-remote` lines (`<sha>\trefs/tags/<tag>`),
 * by **exact** name only. `git ls-remote origin 'refs/tags/v*'` matches by the end of a ref's
 * name, so `refs/tags/x/refs/tags/v9.9.9` would pass a pattern and, cut after `refs/tags/`,
 * read as `v9.9.9`; here a ref is a release tag only when it is `refs/tags/v…` with no further
 * slash, and a bare line only when it is `v…` with none at all.
 */
export function remoteTagNames(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const fields = line.trim().split(/\s+/).filter(Boolean);
    if (fields.length === 0) continue;
    const name =
      fields.length === 2
        ? /^refs\/tags\/(v[0-9A-Za-z.+-]+)$/.exec(fields[1]!)?.[1]
        : fields.length === 1
          ? /^v[0-9A-Za-z.+-]+$/.exec(fields[0]!)?.[0]
          : undefined;
    if (name) out.push(name);
  }
  return out;
}
const tagLines = remoteTagNames;

function git(args: string[]): { code: number; out: string } {
  const p = Bun.spawnSync(["git", "-C", REPO_ROOT, ...args], { stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode ?? 1, out: p.stdout.toString() };
}

function gitTags(): string[] {
  const p = Bun.spawnSync(
    ["git", "-C", REPO_ROOT, "tag", "--list", "v[0-9]*", "--merged", "HEAD"],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (p.exitCode !== 0) throw new Refused("git cannot list the tags");
  return p.stdout
    .toString()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export async function main(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        hub: { type: "string" },
        firmware: { type: "string" },
        runtime: { type: "string" },
        commit: { type: "string" },
        out: { type: "string" },
        previous: { type: "string" },
        "previous-tag": { type: "string" },
        list: { type: "string" },
        "remote-tags": { type: "string" },
        newest: { type: "string" },
        "main-tip": { type: "string" },
        "min-hub-order": { type: "string" },
        tag: { type: "string" },
        main: { type: "string" },
        for: { type: "string" },
        "allow-older": { type: "boolean", default: false },
        key: { type: "string", multiple: true },
        "stable-key": { type: "string", multiple: true },
        signatures: { type: "string" },
        trusted: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        "seed-stdin": { type: "boolean", default: false },
      },
    });
  } catch (e) {
    io.err(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  const [command, dir, ...extra] = positionals;
  const wrong = () => (io.err(USAGE), 2);
  // `same` takes two folders; every other command one.
  if (extra.length > (command === "same" ? 1 : 0)) return wrong();

  const trusted = () => (io.trusted ?? hubTrustedKeys)();
  const keys = async (): Promise<ReleaseKey[] | string> => {
    if (v.trusted && (v.key || v["stable-key"]))
      return "give the keys one way: --key and --stable-key, or --trusted";
    if (v.trusted) return trusted();
    const out: ReleaseKey[] = [];
    for (const [given, make] of [
      [v.key, prereleaseKey],
      [v["stable-key"], stableKey],
    ] as const)
      for (const k of given ?? []) {
        const key = make(k);
        if (typeof key === "string") return key;
        out.push(key);
      }
    return out;
  };

  try {
    switch (command) {
      case "tags": {
        if (dir) return wrong();
        // --list: tags from a file, one per line (all of the remote's, `git ls-remote`).
        const t = previousTags(
          v.list ? tagLines(readFileSync(v.list, "utf8")) : (io.tags ?? gitTags)(),
        );
        io.out(`newest=${t.newest ?? ""}`);
        io.out(`prerelease=${t.prerelease ?? ""}`);
        io.out(`stable=${t.stable ?? ""}`);
        io.err(
          t.newest
            ? `The newest release is ${t.newest}; the newest pre-release ${t.prerelease ?? "none"}.`
            : "No release yet.",
        );
        return 0;
      }
      case "order": {
        if (!dir || !v.tag) return wrong();
        const k = await keys();
        if (typeof k === "string") return (io.err(k), 2);
        const p = await readPrevious(dir, k, v.tag);
        io.out(`order=${p.index.order}`);
        io.out(`version=${p.index.version}`);
        io.err(
          `The previous release is ${p.index.version} (order ${p.index.order}), signed by a key the hub trusts.`,
        );
        return 0;
      }
      case "prepare": {
        if (dir || !v.hub || !v.firmware || !v.runtime || !v.commit || !v.out) return wrong();
        const min = v["min-hub-order"] ?? "0";
        if (!/^\d{1,10}$/.test(min) || Number(min) > 0xffffffff) return wrong();
        let previousKeys: ReleaseKey[] = [];
        if (v.previous && !v["previous-tag"]) return wrong();
        if (v.previous) {
          const k = await keys();
          if (typeof k === "string") return (io.err(k), 2);
          previousKeys = k;
        }
        const p = await prepare({
          hub: v.hub,
          firmware: v.firmware,
          runtime: v.runtime,
          commit: v.commit,
          out: v.out,
          previous: v.previous ?? null,
          ...(v["previous-tag"] ? { previousTag: v["previous-tag"] } : {}),
          previousKeys,
          minHubOrder: Number(min),
        });
        requireBoards(p.index);
        io.err(
          `Prepared ${p.index.version} (order ${p.index.order}, ${p.index.channel}) in ${v.out}, unsigned.`,
        );
        for (const [board, f] of Object.entries(p.firmware)) {
          io.err(`  ${board}: ${f.why}`);
          io.out(`firmware-${board}=${f.reused ? "reused" : "new"}`);
        }
        io.out(`version=${p.index.version}`);
        return 0;
      }
      case "publishable": {
        if (!dir || !v["remote-tags"] || !v.commit) return wrong();
        const k = await keys();
        if (typeof k === "string") return (io.err(k), 2);
        const remoteTags = tagLines(readFileSync(v["remote-tags"], "utf8"));
        const newestTag = newestReleaseTag(remoteTags);
        const newest =
          v.newest && newestTag ? (await readPrevious(v.newest, k, newestTag)).index : null;
        const { index } = readIndexLoose(dir);
        requireBoards(index);
        const why = notPublishable({
          index,
          remoteTags,
          newest,
          commit: v.commit,
          mainTip: v["main-tip"] ?? null,
        });
        if (why) {
          io.err(`refused: ${index.version} is not published: ${why}.`);
          return 1;
        }
        io.err(
          `${index.version} (order ${index.order}) comes next: ${newest ? `after ${newest.version} (order ${newest.order})` : "the first release"}${v["main-tip"] ? ", from main's tip" : ""}.`,
        );
        return 0;
      }
      case "promote": {
        if (!dir || !v.tag || !v.out || !v["remote-tags"]) return wrong();
        if (v.previous && !v["previous-tag"]) return wrong();
        if (v.trusted || v["stable-key"]) return wrong();
        // A published pre-release is checked with the keys the hub compiles in; only a dry run
        // (this run's artifact, signed by its throwaway key) names its key.
        if (v.key && !v["dry-run"]) {
          io.err("--key is for a dry run: a published pre-release is checked with the hub's keys");
          return 2;
        }
        if (v["dry-run"] && !v.key) return wrong();
        let fromKeys: ReleaseKey[];
        if (v.key) {
          const k = await keys();
          if (typeof k === "string") return (io.err(k), 2);
          fromKeys = k;
        } else fromKeys = trusted();
        const g = io.git ?? git;
        const remoteTags = tagLines(readFileSync(v["remote-tags"], "utf8"));
        const newestTag = newestReleaseTag(remoteTags);
        const newest =
          v.newest && newestTag ? (await readPrevious(v.newest, trusted(), newestTag)).index : null;
        if (newestTag && !newest && !v["dry-run"])
          return (io.err(`refused: the newest release, ${newestTag}, was not given (--newest)`), 1);
        const previous = v.previous
          ? { dir: v.previous, ...(await readPrevious(v.previous, trusted(), v["previous-tag"])) }
          : null;
        // What the clone says: the tag's commit (none in a dry run), and whether it is on main.
        const at = g(["rev-parse", "--verify", "-q", `refs/tags/${v.tag}^{commit}`]);
        const tagCommit = at.code === 0 ? at.out.trim() : null;
        if (tagCommit === null && !v["dry-run"])
          return (io.err(`refused: there is no tag ${v.tag} in this clone`), 1);
        const { index: loose } = readIndexLoose(dir);
        const main = v.main ?? (v["dry-run"] ? "HEAD" : "origin/main");
        const onMain = g(["merge-base", "--is-ancestor", loose.commit, main]).code === 0;
        const p = await promote({
          from: dir,
          fromTag: v.tag,
          fromKeys,
          dryRun: v["dry-run"],
          tagCommit,
          onMain,
          remoteTags,
          newest,
          previous,
          allowOlder: v["allow-older"],
          out: v.out,
        });
        requireBoards(p.index);
        io.err(
          `Made ${p.index.version} (order ${p.index.order}, stable) from ${p.from.version} (order ${p.from.order}, ${p.from.commit.slice(0, 12)}) in ${v.out}, unsigned. The hub's tarball holds the same files, stamped for ${p.index.version}.`,
        );
        for (const [board, f] of Object.entries(p.firmware)) {
          io.err(`  ${board}: ${f.why}`);
          io.out(`firmware-${board}=${f.reused ? "reused" : "new"}`);
        }
        io.out(`version=${p.index.version}`);
        io.out(`tag=${releaseTag(p.index.version)}`);
        io.out(`order=${p.index.order}`);
        io.out(`from=${releaseTag(p.from.version)}`);
        io.out(`commit=${p.index.commit}`);
        return 0;
      }
      case "sign": {
        if (!dir) return wrong();
        // Which key the job holds: a pre-release key signs pre-releases, a stable key stable ones.
        if (v.for !== "stable" && v.for !== "prerelease") {
          io.err(`say which channel the key is for: --for stable or --for prerelease\n${USAGE}`);
          delete io.env[SEED_ENV];
          return 2;
        }
        // The seed: as sign.ts, one way only, deleted from the environment once read.
        const fromEnv = io.env[SEED_ENV];
        delete io.env[SEED_ENV];
        if (v["seed-stdin"] && fromEnv) {
          io.err(`give the seed one way: ${SEED_ENV} or --seed-stdin, not both`);
          return 2;
        }
        const text = v["seed-stdin"] ? await io.stdin() : fromEnv;
        if (!text) {
          io.err(`no seed: set ${SEED_ENV}, or pipe it in with --seed-stdin`);
          return 2;
        }
        const seed = parseSeed(text);
        if (typeof seed === "string") return (io.err(seed), 1);
        requireBoards(readIndexLoose(dir).index);
        for (const line of await signDir(dir, keyOf(seed), {
          dryRun: v["dry-run"],
          channel: v.for,
          ...(io.lists ? { lists: io.lists } : {}),
        }))
          io.err(line);
        return 0;
      }
      case "verify": {
        if (!dir) return wrong();
        const k = await keys();
        if (typeof k === "string") return (io.err(k), 2);
        const r = await verifyDir(dir, k, { dryRun: v["dry-run"] });
        if (!r.ok) {
          io.err(`${dir} is not a release a hub would take:\n  ${r.problems.join("\n  ")}`);
          return 1;
        }
        io.err(
          `${dir} verifies as a hub checks it: ${r.index.version} (order ${r.index.order}, ${r.index.channel}), signed by key ${r.keyId}; every file is the one the index names.`,
        );
        io.out(`key-id=${r.keyId}`);
        return 0;
      }
      case "same": {
        const other = positionals[2];
        if (!dir || !other) return wrong();
        const problems = sameRelease(dir, other);
        if (problems.length) {
          io.err(
            `refused: ${dir} and ${other} are not the same release:\n  ${problems.join("\n  ")}`,
          );
          return 1;
        }
        io.err(`${dir} and ${other} are the same release, byte for byte (who signed aside).`);
        return 0;
      }
      case "signatures": {
        if (!dir) return wrong();
        io.out(`signatures=${signaturesOf(dir)}`);
        return 0;
      }
      case "apply-signatures": {
        if (!dir || !v.signatures) return wrong();
        for (const line of applySignatures(dir, v.signatures)) io.err(line);
        return 0;
      }
      case "files": {
        if (!dir) return wrong();
        for (const f of releaseFiles(readIndexLoose(dir).index)) io.out(join(dir, f));
        return 0;
      }
      default:
        return wrong();
    }
  } catch (e) {
    if (e instanceof Refused) {
      io.err(`refused: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

if (import.meta.main)
  process.exit(
    await main(process.argv.slice(2), {
      env: process.env,
      stdin: () => Bun.stdin.text(),
      out: (l) => console.log(l),
      err: (l) => console.error(l),
    }),
  );
