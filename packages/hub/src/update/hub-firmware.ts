import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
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
 * understood}). The rest is skipped with a line in the log.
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

export class HubFirmware {
  private warned = new Set<string>();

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
    const out: HubImage[] = [];
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith(".manifest")) continue;
      const board = file.slice(0, -".manifest".length);
      const bin = join(dir, `${board}.bin`);
      const why = (w: string) => {
        const line = `firmware/${file}: not offered: ${w}`;
        if (this.warned.has(line)) return;
        this.warned.add(line);
        this.log(line);
      };
      if (!existsSync(bin)) {
        why(`${board}.bin is missing`);
        continue;
      }
      const manifestBytes = new Uint8Array(readFileSync(join(dir, file)));
      const checked = checkManifest(manifestBytes, this.keys());
      if (!checked.ok) {
        why(checked.message);
        continue;
      }
      const m = checked.manifest;
      if (m.board !== board) {
        why(`the manifest is for board ${m.board}`);
        continue;
      }
      const tooNew = understood(m);
      if (tooNew) {
        why(tooNew);
        continue;
      }
      out.push({
        board,
        manifest: m,
        manifestBytes,
        sha256: hex(m.sha256),
        load: () => {
          const read = checkImage(new Uint8Array(readFileSync(bin)));
          if (!read.ok) return `${board}.bin: ${read.error}`;
          return mismatch(m, read.image) ?? read.image;
        },
      });
    }
    return out;
  }

  /** What a shrimp on the lifeline sees of them. */
  lifelineImages(): LifelineImage[] {
    return this.images().map((i) => ({
      board: i.board,
      version: i.manifest.version.slice(0, 24) || "?",
      order: i.manifest.order,
      image: i.sha256,
    }));
  }

  /** The image whose SHA-256 is `sha256`, if this hub has it. */
  find(sha256: string): HubImage | null {
    return this.images().find((i) => i.sha256 === sha256) ?? null;
  }
}
