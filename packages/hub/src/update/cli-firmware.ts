import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { SecretStore } from "../secrets/store.ts";
import { checkImage, type FirmwareImage } from "./image.ts";
import {
  checkManifest,
  keyFromText,
  manifestFor,
  ownerKey,
  releaseKeys,
  signManifest,
  type Checked,
} from "./signing.ts";
import { encodeManifest } from "@openshrimp/protocol";

/**
 * `openshrimp firmware …` (spike #155, ADR 0015): the owner's signing key, and signing and
 * checking an image's manifest.
 *
 *   firmware key [--create]                      the owner's key (made in the secret store)
 *   firmware sign <image.bin> [--out <file>] [--key-file <file>] [--epoch <n>] [--replaces <v>]
 *   firmware verify <image.bin> [--manifest <file>] [--key <public hex>]…
 */

export const FIRMWARE_HELP = `  firmware key [--create]        The owner's firmware signing key (kept in the secret store); its
                                 public half goes onto a shrimp over USB: firmware-key add <hex>
  firmware sign <image.bin> [--out <file>] [--key-file <file>] [--epoch <n>] [--replaces <v>]
                                 Write the image's signed manifest (<image>.manifest): with the
                                 owner's key, or an offline key (a release)
  firmware verify <image.bin> [--manifest <file>] [--key <hex>]
                                 Check a manifest against its image and the keys the hub knows
`;
export const FIRMWARE_USAGE =
  "usage: openshrimp firmware key [--create] | sign <image.bin> [--out <file>] [--key-file <file>] [--epoch <n>] [--replaces <v>] | verify <image.bin> [--manifest <file>] [--key <hex>]";

type Out = (line: string) => void;

export interface FirmwareOptions {
  openStore: () => Promise<SecretStore>;
  create?: boolean;
  out?: string;
  keyFile?: string;
  epoch?: string;
  replaces?: string;
  manifest?: string;
  keys?: string[];
  say: Out;
  err: Out;
}

export const manifestPath = (image: string) => `${image}.manifest`;

function readImage(file: string, err: Out): FirmwareImage | null {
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

/** What `verify` and `device update` say about a checked manifest. */
export function describeSigner(c: Extract<Checked, { ok: true }>): string {
  if (c.signer === "unsigned") return "unsigned (a shrimp takes it only in developer mode)";
  if (c.signer === "unknown") return `signed by key ${c.keyId}, which this hub does not know`;
  return `signed by the ${c.signer} key ${c.keyId}`;
}

export async function firmwareCommand(
  action: string | undefined,
  args: string[],
  o: FirmwareOptions,
): Promise<number | null> {
  if (action === "key" && args.length === 0) {
    const k = await ownerKey(await o.openStore(), o.create === true);
    if (!k) {
      o.err("No owner key yet. Make one: openshrimp firmware key --create");
      return 1;
    }
    o.say(`Owner key ${k.id}: ${Buffer.from(k.public).toString("hex")}`);
    o.say(
      "A shrimp trusts it once it is added there, over USB: firmware-key add <the hex above> (on its serial console)",
    );
    return 0;
  }
  if (action === "sign" && args.length === 1) {
    const image = readImage(args[0]!, o.err);
    if (!image) return 1;
    const key = o.keyFile
      ? keyFromText(readFileSync(o.keyFile, "utf8"))
      : await ownerKey(await o.openStore());
    if (!key) {
      o.err("No owner key yet. Make one: openshrimp firmware key --create (or pass --key-file)");
      return 1;
    }
    const epoch = o.epoch === undefined ? 1 : Number(o.epoch);
    if (!Number.isInteger(epoch) || epoch < 0 || epoch > 65535) {
      o.err("--epoch is 0 to 65535");
      return 1;
    }
    const bytes = signManifest(
      manifestFor(image, { epoch, ...(o.replaces ? { replaces: o.replaces } : {}) }),
      key,
    );
    const out = o.out ?? manifestPath(args[0]!);
    writeFileSync(out, bytes);
    o.say(`Signed ${image.version} (${image.size} bytes) with key ${key.id}: ${out}`);
    return 0;
  }
  if (action === "verify" && args.length === 1) {
    const image = readImage(args[0]!, o.err);
    if (!image) return 1;
    const path = o.manifest ?? manifestPath(args[0]!);
    if (!existsSync(path)) {
      o.err(`no manifest: ${path}`);
      return 1;
    }
    const owner = await ownerKey(await o.openStore()).catch(() => null);
    const extra = (o.keys ?? []).map((h) => new Uint8Array(Buffer.from(h, "hex")));
    const c = checkManifest(new Uint8Array(readFileSync(path)), image, {
      release: releaseKeys(),
      owner: [...(owner ? [owner.public] : []), ...extra],
    });
    if (!c.ok) {
      o.err(`${path}: ${c.error}`);
      return 1;
    }
    o.say(
      `${path}: ${image.version} for ${c.manifest.board} (${c.manifest.layout}, epoch ${c.manifest.epoch}), ${describeSigner(c)}`,
    );
    return 0;
  }
  return null;
}

/**
 * The manifest `device update` sends: the one next to the image (or `--manifest`), else one made
 * now and signed with the owner's key, else (`unsigned`) an unsigned one. Checked against the
 * image and the known keys before anything is offered.
 */
export async function manifestForUpdate(
  file: string,
  image: FirmwareImage,
  o: {
    manifest?: string;
    unsigned?: boolean;
    /** More public keys (hex) the owner vouches for: an offline key, a test key. */
    keys?: string[];
    openStore: () => Promise<SecretStore>;
  },
): Promise<
  | { ok: true; bytes: Uint8Array; checked: Extract<Checked, { ok: true }> }
  | { ok: false; error: string }
> {
  const owner = await o
    .openStore()
    .then((s) => ownerKey(s))
    .catch(() => null);
  const extra = (o.keys ?? []).map((h) => new Uint8Array(Buffer.from(h, "hex")));
  const keys = { release: releaseKeys(), owner: [...(owner ? [owner.public] : []), ...extra] };
  let bytes: Uint8Array;
  const path = o.manifest ?? manifestPath(file);
  if (o.manifest || existsSync(path)) {
    if (!existsSync(path)) return { ok: false, error: `no manifest: ${path}` };
    bytes = new Uint8Array(readFileSync(path));
  } else if (o.unsigned) {
    bytes = encodeManifest(manifestFor(image));
  } else if (owner) {
    bytes = signManifest(manifestFor(image), owner);
  } else
    return {
      ok: false,
      error:
        "no manifest next to the image and no owner key: openshrimp firmware key --create (and add it to the shrimp over USB), or --unsigned for a shrimp in developer mode",
    };
  const checked = checkManifest(bytes, image, keys);
  if (!checked.ok) return { ok: false, error: `${path}: ${checked.error}` };
  return { ok: true, bytes, checked };
}
