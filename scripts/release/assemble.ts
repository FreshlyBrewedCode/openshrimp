#!/usr/bin/env bun
/**
 * Puts a release together from what the release workflow built (docs/agents/releases.md, "The
 * release workflow"; epic #227): the hub's tarball and its index part (`pack-hub.ts`), the
 * firmware images (`firmware.yml`), Bun's official zips (downloaded by the job); then signs it
 * and checks it as a hub would. The workflow stays thin: every decision is here, and tested
 * (`assemble.test.ts`).
 *
 *   bun scripts/release/assemble.ts tags
 *   bun scripts/release/assemble.ts order <dir> --tag <tag> (--key <hex> … | --trusted)
 *   bun scripts/release/assemble.ts prepare --hub <dir> --firmware <dir> --runtime <dir>
 *       --commit <sha> --out <dir> [--previous <dir> (--key <hex> … | --trusted)] [--min-hub-order <n>]
 *   bun scripts/release/assemble.ts sign <dir> [--dry-run] [--seed-stdin]
 *   bun scripts/release/assemble.ts verify <dir> (--key <hex> … | --trusted) [--dry-run]
 *   bun scripts/release/assemble.ts files <dir>
 *
 * - `tags`: the newest release tag in the clone, and the newest pre-release tag (`newest=`,
 *   `prerelease=`; empty when there is none), for `$GITHUB_OUTPUT`.
 * - `order`: checks a previous release's `release.json` and `.sig` (downloaded from GitHub; its
 *   tag only found it, the signed index is what counts) and prints its `order=` and `version=`.
 * - `prepare`: writes the release's folder, unsigned: the tarball, the images, a draft `fw-v1`
 *   manifest per board and `release.json`. A board whose image has the SHA-256 it had in the
 *   previous release **of the same channel** keeps that release's manifest fields (the release it
 *   first shipped in and its order): its manifest is signed again, which with the same key gives
 *   the same bytes. Any other image gets a new manifest (this version, this order).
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
 * `--trusted` takes the pre-release keys the hub trusts (`PRERELEASE_KEYS` in
 * `packages/hub/src/update/release-keys.ts`, from the hub's release check; none until the owner
 * makes the key). Test keys are never accepted.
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
  encodeManifest,
  readManifest,
  ReleaseIndex,
  RELEASE_INDEX_MAX,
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
import { compareVersions, newestReleaseTag, parseTag } from "./version.ts";
import { isTestKey, keyOf, parseSeed, REPO_ROOT, SEED_ENV, type Key } from "./seed.ts";
import { signRelease } from "./sign.ts";
import type { IndexPart } from "./pack-hub.ts";

export const INDEX_FILE = "release.json";
export const SIG_FILE = "release.json.sig";
export const DRY_RUN_FILE = "DRY-RUN.txt";
export const firmwareFile = (board: string) => `shrimp-firmware-${board}.bin`;
export const manifestFile = (board: string) => `shrimp-firmware-${board}.manifest`;
const FIRMWARE = /^shrimp-firmware-([a-z0-9][a-z0-9.-]*)\.bin$/;
const HUB_PART = /^openshrimp-hub-.+\.json$/;

export class Refused extends Error {}

const sha256 = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const read = (file: string) => new Uint8Array(readFileSync(file));

// ---------------------------------------------------------------------------------------------
// Keys

/** Where the hub keeps the pre-release keys it trusts (the hub's release check, epic #227). */
export const HUB_KEYS_FILE = join(REPO_ROOT, "packages/hub/src/update/release-keys.ts");

/** A pre-release key's public half (64 hex characters): it signs `prerelease` only. */
export function prereleaseKey(text: string): ReleaseKey | string {
  if (!/^[0-9a-f]{64}$/.test(text)) return `a public key is 64 lowercase hex characters`;
  return { public: new Uint8Array(Buffer.from(text, "hex")), channels: ["prerelease"] };
}

/** The pre-release keys the hub trusts: none until the owner makes one and a PR commits it. */
export async function hubPrereleaseKeys(file = HUB_KEYS_FILE): Promise<ReleaseKey[]> {
  if (!existsSync(file)) return [];
  const m = (await import(file)) as { PRERELEASE_KEYS?: readonly (Uint8Array | ReleaseKey)[] };
  return (m.PRERELEASE_KEYS ?? []).map((k) =>
    k instanceof Uint8Array ? { public: k, channels: ["prerelease"] } : k,
  );
}

// ---------------------------------------------------------------------------------------------
// tags, order: the previous release

/** The newest release tag, and the newest pre-release tag (by version), or null. */
export function previousTags(tags: readonly string[]): {
  newest: string | null;
  prerelease: string | null;
} {
  const pre = tags
    .filter((t) => parseTag(t)?.pre != null)
    .sort((a, b) => compareVersions(parseTag(a)!, parseTag(b)!));
  return { newest: newestReleaseTag([...tags]), prerelease: pre.at(-1) ?? null };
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
  if (tag !== undefined && `v${check.index.version}` !== tag)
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
    const p = await readPrevious(o.previous, o.previousKeys ?? []);
    if (p.index.order >= part.order)
      throw new Refused(
        `the previous release ${p.index.version} has order ${p.index.order}, not below this one's ${part.order}`,
      );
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

/** Signs a prepared (or signed before) folder: every manifest, then the index. */
export async function signDir(dir: string, key: Key, o: { dryRun: boolean }): Promise<string[]> {
  if (isTestKey(key)) throw new Refused(`key ${key.id} is a test key: it never signs a release`);
  const { bytes, index } = readIndexLoose(dir);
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
// The CLI

export interface Io {
  env: Record<string, string | undefined>;
  stdin: () => Promise<string>;
  out: (line: string) => void;
  err: (line: string) => void;
  /** The tags of the clone (`tags`); git by default. */
  tags?: () => string[];
  /** The hub's trusted pre-release keys (`--trusted`). */
  trusted?: () => Promise<ReleaseKey[]>;
}

const USAGE = `usage: bun scripts/release/assemble.ts
  tags
  order <dir> --tag <tag> (--key <hex> … | --trusted)
  prepare --hub <dir> --firmware <dir> --runtime <dir> --commit <sha> --out <dir> [--previous <dir> (--key <hex> … | --trusted)] [--min-hub-order <n>]
  sign <dir> [--dry-run] [--seed-stdin]     (the seed: ${SEED_ENV}, or stdin)
  verify <dir> (--key <hex> … | --trusted) [--dry-run]
  files <dir>`;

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
        "min-hub-order": { type: "string" },
        tag: { type: "string" },
        key: { type: "string", multiple: true },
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
  if (extra.length) return wrong();

  const keys = async (): Promise<ReleaseKey[] | string> => {
    if (v.trusted && v.key) return "give the keys one way: --key or --trusted";
    if (v.trusted) return await (io.trusted ?? hubPrereleaseKeys)();
    const out: ReleaseKey[] = [];
    for (const k of v.key ?? []) {
      const key = prereleaseKey(k);
      if (typeof key === "string") return key;
      out.push(key);
    }
    return out;
  };

  try {
    switch (command) {
      case "tags": {
        if (dir) return wrong();
        const t = previousTags((io.tags ?? gitTags)());
        io.out(`newest=${t.newest ?? ""}`);
        io.out(`prerelease=${t.prerelease ?? ""}`);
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
          previousKeys,
          minHubOrder: Number(min),
        });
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
      case "sign": {
        if (!dir) return wrong();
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
        for (const line of await signDir(dir, keyOf(seed), { dryRun: v["dry-run"] })) io.err(line);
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
