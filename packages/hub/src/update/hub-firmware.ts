import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs";
import { join } from "node:path";
import {
  IMAGE_MAX_BYTES,
  MANIFEST_BYTES,
  OLDEST_FULL_VERSION,
  PROTOCOL_VERSION,
  type FirmwareManifest,
  type LifelineImage,
} from "@openshrimp/protocol";
import { checkImage, type FirmwareImage } from "./image.ts";
import { checkManifest, mismatch, type ManifestKeys } from "./manifest.ts";

/**
 * **The hub's own firmware** (ADR 0015, section 5: "the hub leads, the firmware follows"): the
 * image for each board that goes with this hub, which a shrimp newer than the hub may go back to
 * ("Your hub is older", an explicit Yes on the shrimp). A release of the hub will carry it (epic
 * #174's tasks 7 and 10); until then it is what the owner puts in `<data dir>/firmware/`:
 * `<board>.bin` (the image, `espflash save-image`) and `<board>.manifest` (its signed 256
 * bytes), e.g. `c6-amoled-2.16.bin` and `c6-amoled-2.16.manifest`.
 *
 * Only an image whose manifest is signed by a release key or this hub's firmware key, matches
 * the image, is for the board its name says, and speaks a protocol version this hub serves fully
 * (N or N−1) is offered: **the hub never offers firmware newer than it understands** ({@link
 * understood}). The rest is skipped with a line in the log. Both files must be regular files (a
 * symbolic link is not followed), the manifest exactly 256 bytes, the image at most 16 MB; each
 * is checked by its size before a byte is read. What was read is kept by the files' size and
 * modification time: a lifeline `hello` reads the folder's entries, not the files.
 */

/** Why the hub would not offer an image of this manifest's protocol version, or null. */
export function understood(m: Pick<FirmwareManifest, "protocol">): string | null {
  if (m.protocol > PROTOCOL_VERSION)
    return `the image speaks protocol version ${m.protocol}, newer than this hub understands (${PROTOCOL_VERSION}): update the hub first (the hub leads, the firmware follows)`;
  if (m.protocol < OLDEST_FULL_VERSION)
    return `the image speaks protocol version ${m.protocol}, older than this hub serves (${OLDEST_FULL_VERSION} and ${PROTOCOL_VERSION}): it could not prove itself here, and would go back by itself`;
  return null;
}

export interface HubImage {
  board: string;
  manifest: FirmwareManifest;
  manifestBytes: Uint8Array;
  /** The image's SHA-256, hex (the manifest's). */
  sha256: string;
  /** The image itself, read and checked against the manifest when it is offered. */
  load(): FirmwareImage | string;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** What a shrimp on the lifeline sees of one image. */
export const lifelineImage = (i: HubImage): LifelineImage => ({
  board: i.board,
  version: i.manifest.version.slice(0, 24) || "?",
  order: i.manifest.order,
  image: i.sha256,
});

/** A regular file's size and modification time, never through a link; or why not. */
function fileStamp(path: string): { size: number; stamp: string } | string {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return "is missing";
  }
  if (st.isSymbolicLink()) return "is a symbolic link (the hub does not follow links here)";
  if (!st.isFile()) return "is not a file";
  return { size: st.size, stamp: `${st.size}:${st.mtimeMs}:${st.ino}` };
}

export class HubFirmware {
  private warned = new Set<string>();
  /** The images read so far, by manifest file, with the stamps of the two files they came from:
   * a `hello` or a request reads the folder's entries, not the files, while nothing changed. */
  private cache = new Map<string, { stamp: string; image: HubImage | null }>();

  constructor(
    /** `<data dir>/firmware`; null: none (a hub without a data dir). */
    private readonly dir: string | null,
    /** The keys a manifest may be signed by (the hub's firmware key once it is known). */
    private readonly keys: () => ManifestKeys,
    private readonly log: (line: string) => void = () => {},
  ) {}

  /** The images this hub can offer now, one per board. */
  images(): HubImage[] {
    const dir = this.dir;
    if (!dir || !existsSync(dir)) return [];
    const keys = this.keys();
    const keysStamp = [...keys.release, keys.hub ?? new Uint8Array()].map(hex).join(",");
    const out: HubImage[] = [];
    const seen = new Set<string>();
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith(".manifest")) continue;
      seen.add(file);
      const board = file.slice(0, -".manifest".length);
      const why = (w: string) => {
        const line = `firmware/${file}: not offered: ${w}`;
        if (this.warned.has(line)) return;
        this.warned.add(line);
        this.log(line);
      };
      const mf = fileStamp(join(dir, file));
      if (typeof mf === "string") {
        why(`${file} ${mf}`);
        continue;
      }
      const bf = fileStamp(join(dir, `${board}.bin`));
      if (typeof bf === "string") {
        why(`${board}.bin ${bf}`);
        continue;
      }
      const stamp = `${mf.stamp}/${bf.stamp}/${keysStamp}`;
      const cached = this.cache.get(file);
      if (cached?.stamp === stamp) {
        if (cached.image) out.push(cached.image);
        continue;
      }
      const image = this.read(dir, file, board, mf.size, bf.size, why);
      this.cache.set(file, { stamp, image });
      if (image) out.push(image);
    }
    for (const file of this.cache.keys()) if (!seen.has(file)) this.cache.delete(file);
    return out;
  }

  /** One board's image: its manifest read and checked, the image itself only when offered. */
  private read(
    dir: string,
    file: string,
    board: string,
    manifestSize: number,
    binSize: number,
    why: (w: string) => void,
  ): HubImage | null {
    // Its size before its bytes: a manifest is exactly 256 bytes, nothing else is read whole.
    if (manifestSize !== MANIFEST_BYTES) {
      why(`${file} has ${manifestSize} bytes, not the ${MANIFEST_BYTES} of a manifest`);
      return null;
    }
    if (binSize > IMAGE_MAX_BYTES) {
      why(`${board}.bin has ${binSize} bytes, more than an image can (${IMAGE_MAX_BYTES})`);
      return null;
    }
    const manifestBytes = readRegular(join(dir, file), MANIFEST_BYTES);
    if (typeof manifestBytes === "string") {
      why(`${file} ${manifestBytes}`);
      return null;
    }
    const checked = checkManifest(manifestBytes, this.keys());
    if (!checked.ok) {
      why(checked.message);
      return null;
    }
    const m = checked.manifest;
    if (m.board !== board) {
      why(`the manifest is for board ${m.board}`);
      return null;
    }
    const tooNew = understood(m);
    if (tooNew) {
      why(tooNew);
      return null;
    }
    const bin = join(dir, `${board}.bin`);
    return {
      board,
      manifest: m,
      manifestBytes,
      sha256: hex(m.sha256),
      load: () => {
        const bytes = readRegular(bin, IMAGE_MAX_BYTES);
        if (typeof bytes === "string") return `${board}.bin ${bytes}`;
        const read = checkImage(bytes);
        if (!read.ok) return `${board}.bin: ${read.error}`;
        return mismatch(m, read.image) ?? read.image;
      },
    };
  }

  /** What a shrimp on the lifeline sees of them (every board's; the hub filters per shrimp). */
  lifelineImages(): LifelineImage[] {
    return this.images().map(lifelineImage);
  }

  /** The image whose SHA-256 is `sha256`, if this hub has it. */
  find(sha256: string): HubImage | null {
    return this.images().find((i) => i.sha256 === sha256) ?? null;
  }
}

/** A regular file's bytes, at most `max`, never through a link (`O_NOFOLLOW`); or why not. */
function readRegular(path: string, max: number): Uint8Array | string {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return "does not open (missing, or a symbolic link)";
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return "is not a file";
    if (st.size > max) return `has ${st.size} bytes, more than ${max}`;
    const b = new Uint8Array(st.size);
    let at = 0;
    while (at < b.length) {
      const n = readSync(fd, b, at, b.length - at, at);
      if (n === 0) break;
      at += n;
    }
    return at === b.length ? b : "changed while it was read";
  } finally {
    closeSync(fd);
  }
}
