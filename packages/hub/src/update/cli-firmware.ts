import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { FirmwareManifest } from "@openshrimp/protocol";
import type { SecretStore } from "../secrets/store.ts";
import { describeKey, firmwareKey, type FirmwareKey } from "./firmware-key.ts";
import { checkImage, type FirmwareImage } from "./image.ts";
import { checkManifest, manifestFor, mismatch, RELEASE_KEYS, signManifest } from "./manifest.ts";
import { shortHash } from "./updates.ts";

/**
 * `openshrimp firmware …` (ADR 0015): this hub's firmware key, and signing and checking an
 * image's manifest with it.
 *
 *   firmware key [--create]                                   the key id and public key
 *   firmware sign <image.bin> [--out <file>] [--release <v>] [--order <n>] [--min-order <n>]
 *   firmware verify <image.bin> <manifest>
 */

export const FIRMWARE_HELP = `  firmware key [--create]        This hub's firmware key: its key id and public key. Made in the
                                 secret store on first use (--create makes it now); the private
                                 key is never shown
  firmware sign <image.bin> [--out <file>] [--release <version>] [--order <n>] [--min-order <n>]
                                 Write the image's manifest (<image.bin>.manifest), signed with
                                 this hub's firmware key. --order: the order of the release the
                                 build is based on (0 until there are releases); a build has no
                                 floor (only a release raises a shrimp's floor)
  firmware verify <image.bin> <manifest>
                                 Check a manifest against its image, and who signed it
`;
export const FIRMWARE_USAGE =
  "usage: openshrimp firmware key [--create] | sign <image.bin> [--out <file>] [--release <version>] [--order <n>] [--min-order <n>] | verify <image.bin> <manifest>";

type Out = (line: string) => void;

export interface FirmwareOptions {
  openStore: () => Promise<SecretStore>;
  /** The lock file that makes the firmware key once, whoever asks first (firmware-key.ts). */
  keyLock?: string;
  create?: boolean;
  out?: string;
  /** The release the image belongs to (`--release`); else `defaultVersion`. */
  release?: string;
  defaultVersion: string;
  order?: string;
  floor?: string;
  minOrder?: string;
  say: Out;
  err: Out;
}

export const manifestPath = (image: string) => `${image}.manifest`;

/** An image file, checked; null (and said why) when it is not one. */
export function readImage(file: string, err: Out): FirmwareImage | null {
  if (!existsSync(file)) {
    err(`no such file: ${file}`);
    return null;
  }
  const r = checkImage(new Uint8Array(readFileSync(file)));
  if (!r.ok) {
    err(`${file}: ${r.error}`);
    return null;
  }
  return r.image;
}

/** A `--order`-like flag: a whole number from 0 to 2³²−1. */
export function parseU32(flag: string, v: string | undefined): number | undefined | null {
  if (v === undefined) return undefined;
  if (!/^\d{1,10}$/.test(v) || Number(v) > 0xffffffff) return null;
  return Number(v);
}

/** The made-on-first-use line, said once. */
export const madeKeyLine = (k: FirmwareKey) =>
  `Made this hub's firmware key (${describeKey(k)}); it is kept in the secret store. A shrimp takes images signed with it once its owner says Yes to the key on the shrimp.`;

/** What a manifest says, in one line. */
export function describeManifest(m: FirmwareManifest, signer: "release" | "hub"): string {
  const by =
    signer === "release"
      ? `a release key (${Buffer.from(m.keyId).toString("hex")})`
      : `this hub's firmware key (${Buffer.from(m.keyId).toString("hex")})`;
  // A shrimp raises its floor only from a release: a build's floor field counts for nothing.
  const floor = signer === "release" ? `floor ${m.floor}` : "no floor (a build)";
  return `${m.version} · firmware ${shortHash(Buffer.from(m.sha256).toString("hex"))} for ${m.board} (${m.layout}; order ${m.order}, ${floor}, replaces order ${m.minOrder} and later, protocol ${m.protocol}), signed by ${by}`;
}

export async function firmwareCommand(
  action: string | undefined,
  args: string[],
  o: FirmwareOptions,
): Promise<number | null> {
  if (action === "key" && args.length === 0) {
    const got = await firmwareKey(await o.openStore(), {
      create: o.create === true,
      ...(o.keyLock ? { lock: o.keyLock } : {}),
    });
    if (!got) {
      o.say(
        "This hub has no firmware key yet. Make it: openshrimp firmware key --create (firmware sign and device update make it on first use).",
      );
      return 0;
    }
    if (got.created) o.say(madeKeyLine(got.key));
    else o.say(`This hub's firmware key: ${describeKey(got.key)}`);
    return 0;
  }

  if (action === "sign" && args.length === 1) {
    if (o.floor !== undefined) {
      // The floor is the releases' anti-rollback (ADR 0015): a shrimp raises it only from a
      // release, and a build that could raise it (a typo, a test) could lock every release out.
      o.err(
        "a build signed by this hub has no floor: only a release raises a shrimp's floor (leave out --floor)",
      );
      return 1;
    }
    const image = readImage(args[0]!, o.err);
    if (!image) return 1;
    const order = parseU32("--order", o.order);
    const minOrder = parseU32("--min-order", o.minOrder);
    for (const [flag, v] of [
      ["--order", order],
      ["--min-order", minOrder],
    ] as const)
      if (v === null) {
        o.err(`${flag} is a whole number from 0 to 4294967295`);
        return 1;
      }
    const fields = manifestFor(image, {
      version: o.release ?? o.defaultVersion,
      ...(order != null ? { order } : {}),
      ...(minOrder != null ? { minOrder } : {}),
    });
    if (!fields.ok) {
      o.err(fields.error);
      return 1;
    }
    const got = await firmwareKey(await o.openStore(), {
      create: true,
      ...(o.keyLock ? { lock: o.keyLock } : {}),
    });
    if (!got) return 1;
    if (got.created) o.say(madeKeyLine(got.key));
    const bytes = signManifest(fields.fields, got.key.seed);
    const out = o.out ?? manifestPath(args[0]!);
    writeFileSync(out, bytes);
    o.say(`Signed: ${out}`);
    const c = checkManifest(bytes, { release: RELEASE_KEYS, hub: got.key.public });
    if (c.ok) o.say(`  ${describeManifest(c.manifest, c.signer)}`);
    return 0;
  }

  if (action === "verify" && args.length === 2) {
    const image = readImage(args[0]!, o.err);
    if (!image) return 1;
    const path = args[1]!;
    if (!existsSync(path)) {
      o.err(`no such file: ${path}`);
      return 1;
    }
    const hub = await firmwareKey(await o.openStore()).catch(() => null);
    const c = checkManifest(new Uint8Array(readFileSync(path)), {
      release: RELEASE_KEYS,
      hub: hub?.key.public ?? null,
    });
    if (!c.ok) {
      o.err(`${path}: ${c.message}`);
      return 1;
    }
    const wrong = mismatch(c.manifest, image);
    if (wrong) {
      o.err(`${path}: ${wrong}`);
      return 1;
    }
    o.say(`${path}: good. ${describeManifest(c.manifest, c.signer)}`);
    return 0;
  }
  return null;
}
