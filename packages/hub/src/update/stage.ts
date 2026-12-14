import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import {
  MANIFEST_BYTES,
  RELEASE_REPOSITORY,
  releaseFileUrl,
  releaseTag,
  TEST_KEY_IDS,
  type FirmwareManifest,
  type ReleaseChannel,
} from "@openshrimp/protocol";
import { channelAllows } from "./channel.ts";
import { downloadVerified, fetchCapped, type FetchPolicy } from "./fetch-verify.ts";
import type { FirmwareKey } from "./firmware-key.ts";
import { understood } from "./hub-firmware.ts";
import { checkImage } from "./image.ts";
import { writeAtomic } from "./install-root.ts";
import { checkManifest, mismatch, signManifest, type ManifestFields } from "./manifest.ts";
import type { ReleaseKeyLists } from "./release-keys.ts";
import { firmwareAsset, type VerifiedIndex } from "./verified.ts";

/**
 * Staging a release's firmware (epic #227, task K; ADR 0015, sections 5 and 6): the images a
 * system update gives the shrimps after the hub, taken from the release's verified index.
 *
 * - **Only what the verified index names:** each board's image is downloaded as a
 *   `VerifiedAsset` (its size and SHA-256 from the signed index, checked before anything reads
 *   it); its 256-byte manifest is fetched beside it and must be for exactly that image, board,
 *   order and first release, and must speak a protocol this hub serves.
 * - **Who signed it decides what the shrimps get:**
 *   - a **stable** release's firmware is signed by a stable release key, which the shrimps trust:
 *     it is staged **as it is**;
 *   - a **pre-release**'s firmware is signed by the pre-release key, which **no shrimp trusts or
 *     contains** (the owner's decision, 2026-12-14; ADR 0015, open point 5): the hub checks it
 *     against the pre-release public key and **signs its fields again with its own firmware key**
 *     (so a shrimp takes it once it said Yes to this hub's key). Nothing else is re-signed: a
 *     stable index's firmware signed by any other key is refused.
 * - **Where:** `<data dir>/firmware/staged/<version>/<board>.bin` and `.manifest`, while the hub
 *   is updated; {@link promoteFirmware} moves them to `<data dir>/firmware/<board>.*` (the hub's
 *   own firmware, what `HubFirmware` offers) only once the new hub proved itself, so a hub that
 *   goes back keeps the firmware that goes with it. `HubFirmware` reads only the files directly
 *   in `firmware/`, never the `staged/` folder.
 */

export const STAGED_DIR = "staged";

export interface StagedBoard {
  board: string;
  /** The image's SHA-256 (hex). */
  sha256: string;
  /** The release the image first shipped in, and its order (the manifest's). */
  version: string;
  order: number;
  /** Who signs what the shrimps get: a release key (stable), or this hub (a pre-release). */
  signer: "release" | "hub";
}

/** `transient`: it did not download (try again later); else the release's files were refused. */
export type StageResult =
  | { ok: true; boards: StagedBoard[] }
  | { ok: false; message: string; transient?: boolean };

export interface StageOptions {
  index: VerifiedIndex;
  /** `<data dir>/firmware`. */
  firmwareDir: string;
  /** The release keys (the same lists the hub checks indexes with). */
  keys: ReleaseKeyLists;
  /** The channel the hub follows now: a pre-release's firmware only on `prerelease`. */
  channel: ReleaseChannel;
  /** This hub's firmware key (made when there is none): needed for a pre-release only. */
  hubKey: () => Promise<FirmwareKey>;
  policy?: FetchPolicy;
  repo?: string;
  /** Tests only: accept the protocol's test keys. */
  testKeys?: boolean;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** The folder a release's firmware is staged in. */
export const stagedDir = (firmwareDir: string, version: string) =>
  join(firmwareDir, STAGED_DIR, version);

/** Downloads, checks and stages every board's firmware of a verified release. */
export async function stageFirmware(o: StageOptions): Promise<StageResult> {
  const index = o.index;
  const dir = stagedDir(o.firmwareDir, index.version);
  const repo = o.repo ?? RELEASE_REPOSITORY;
  const policy: FetchPolicy = { ...o.policy, timeoutMs: o.policy?.timeoutMs ?? 10 * 60_000 };
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const boards: StagedBoard[] = [];
  const fail = (message: string, transient = false): StageResult => {
    rmSync(dir, { recursive: true, force: true });
    return transient ? { ok: false, message, transient } : { ok: false, message };
  };
  if (!channelAllows(o.channel, index.channel))
    return fail(
      `${index.version} is a pre-release and this hub follows the stable channel: its firmware is not taken`,
    );
  // A stable index's firmware is signed by a stable key; a pre-release's by a pre-release key.
  const signers = index.channel === "stable" ? o.keys.stable : o.keys.prerelease;
  for (const [board, f] of Object.entries(index.firmware)) {
    const asset = firmwareAsset(index, board, repo);
    if (!asset) return fail(`the release names no image for ${board}`);
    const bin = join(dir, `${board}.bin`);
    let manifestBytes: Uint8Array;
    try {
      await downloadVerified(asset, bin, policy);
      manifestBytes = await fetchCapped(
        releaseFileUrl(releaseTag(index.version), f.manifest, repo),
        MANIFEST_BYTES,
        `the manifest for ${board}`,
        policy,
      );
    } catch (e) {
      return fail(`the firmware for ${board} did not download: ${(e as Error).message}`, true);
    }
    const checked = checkManifest(manifestBytes, { release: signers });
    if (!checked.ok)
      return fail(
        `the manifest for ${board} is not signed by a ${index.channel === "stable" ? "stable release" : "pre-release"} key this hub trusts (${checked.message})`,
      );
    const m = checked.manifest;
    if (!o.testKeys && TEST_KEY_IDS.includes(hex(m.keyId)))
      return fail(`the manifest for ${board} is signed by a test key: refused`);
    const why = manifestProblem(m, board, f);
    if (why) return fail(`the manifest for ${board} ${why}`);
    const tooNew = understood(m);
    if (tooNew) return fail(`the firmware for ${board}: ${tooNew}`);
    const image = checkImage(new Uint8Array(readFileSync(bin)));
    if (!image.ok) return fail(`the image for ${board} is not one: ${image.error}`);
    const wrong = mismatch(m, image.image);
    if (wrong) return fail(`the image for ${board}: ${wrong}`);
    let out = manifestBytes;
    let signer: StagedBoard["signer"] = "release";
    if (index.channel === "prerelease") {
      // No shrimp trusts the pre-release key: this hub vouches for the image with its own.
      const key = await o.hubKey();
      const { keyId: _k, signature: _s, ...fields } = m;
      out = signManifest(fields satisfies ManifestFields, key.seed);
      signer = "hub";
    }
    writeAtomic(join(dir, `${board}.manifest`), out, 0o600);
    boards.push({ board, sha256: f.sha256, version: m.version, order: m.order, signer });
  }
  return { ok: true, boards };
}

/** Why a manifest is not the one the index names for `board`, or null. */
function manifestProblem(
  m: FirmwareManifest,
  board: string,
  f: VerifiedIndex["firmware"][string],
): string | null {
  if (m.board !== board) return `is for board ${m.board}, not ${board}`;
  if (hex(m.sha256) !== f.sha256 || m.size !== f.size)
    return "is for another image than the release names";
  if (m.order !== f.order || m.version !== f.firstShipped)
    return `names ${m.version} (order ${m.order}), the release ${f.firstShipped} (order ${f.order})`;
  return null;
}

/**
 * The staged firmware of `version` becomes the hub's own (`<data dir>/firmware/<board>.*`):
 * for each board its image first, then its manifest, both renames. **The manifest is the commit
 * point:** until it moved, the old manifest names the old image, which the new image no longer
 * matches, so `HubFirmware` offers nothing for that board (never a wrong pair). A promotion cut
 * short (a crash between the two renames) leaves the manifest in the staged folder without its
 * image; calling this again (at start: {@link finishPromotions}) moves it. Returns the boards
 * moved; the staged folder goes.
 */
export function promoteFirmware(firmwareDir: string, version: string): string[] {
  const dir = stagedDir(firmwareDir, version);
  if (!existsSync(dir)) return [];
  const moved: string[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".manifest")) continue;
    const board = file.slice(0, -".manifest".length);
    const bin = join(dir, `${board}.bin`);
    const there = join(firmwareDir, `${board}.bin`);
    if (existsSync(bin)) {
      if (lstatSync(bin).isSymbolicLink()) continue;
      renameSync(bin, there);
    } else if (!existsSync(there)) continue;
    renameSync(join(dir, file), join(firmwareDir, file));
    moved.push(board);
  }
  dropStaged(firmwareDir, version);
  return moved;
}

/**
 * At start: a promotion a crash cut short (a staged manifest whose image already moved to
 * `firmware/`). For `running`, the release this hub runs, it is finished: that firmware goes
 * with this hub. For any other release (the hub went back, or another was installed since) it is
 * undone: the moved image and the board's old manifest, which no longer names it, are removed
 * with the staged folder, so the hub offers nothing for that board until its next update. Staged
 * folders with both files are left to the run that staged them.
 */
export function finishPromotions(
  firmwareDir: string,
  running: string,
): { finished: string[]; undone: string[] } {
  const out = { finished: [] as string[], undone: [] as string[] };
  const root = join(firmwareDir, STAGED_DIR);
  if (!existsSync(root)) return out;
  for (const version of readdirSync(root)) {
    const dir = join(root, version);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    const half = names
      .filter((f) => f.endsWith(".manifest"))
      .map((f) => f.slice(0, -".manifest".length))
      .filter((board) => !names.includes(`${board}.bin`));
    if (half.length === 0) continue;
    if (version === running) {
      promoteFirmware(firmwareDir, version);
      out.finished.push(version);
    } else {
      for (const board of half) {
        rmSync(join(firmwareDir, `${board}.bin`), { force: true });
        rmSync(join(firmwareDir, `${board}.manifest`), { force: true });
      }
      dropStaged(firmwareDir, version);
      out.undone.push(version);
    }
  }
  return out;
}

/** Removes a release's staged firmware (a run that ended before the shrimps). */
export function dropStaged(firmwareDir: string, version: string): void {
  rmSync(stagedDir(firmwareDir, version), { recursive: true, force: true });
  try {
    const root = join(firmwareDir, STAGED_DIR);
    if (existsSync(root) && readdirSync(root).length === 0) rmSync(root, { recursive: true });
  } catch {
    // Left: harmless, HubFirmware never reads it.
  }
}
