import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { TEST_KEY_IDS } from "../../packages/protocol/src/index.ts";
import { keyIdOf, publicKeyOf } from "../../packages/hub/src/update/manifest.ts";

/**
 * A signing key's seed as the release tools keep it: 64 hex characters (32 bytes), a newline
 * allowed. Never printed, never an argument (docs/agents/releases.md, "Signing").
 */

export const SEED_ENV = "OPENSHRIMP_SIGNING_SEED";
export const REPO_ROOT = resolve(import.meta.dir, "../..");

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** The seed from its text, or why not (the reason never repeats the text). */
export function parseSeed(text: string): Uint8Array | string {
  const t = text.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(t)) return "a seed is 64 hex characters (32 bytes)";
  return new Uint8Array(Buffer.from(t, "hex"));
}

export interface Key {
  seed: Uint8Array;
  public: Uint8Array;
  /** The key id in hex. */
  id: string;
}

export function keyOf(seed: Uint8Array): Key {
  const pub = publicKeyOf(seed);
  return { seed, public: pub, id: hex(keyIdOf(pub)) };
}

/** Whether a key's seed is published or it is for tests only: it never signs a release. */
export const isTestKey = (k: Key): boolean => TEST_KEY_IDS.includes(k.id);

/** Whether a path is inside this repository (a seed must never be written there). */
export function insideRepo(path: string): boolean {
  const want = resolve(dirname(path));
  // Follow links where the folders exist, so a link into the repository is caught too.
  let existing = want;
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  const real = join(realpathSync(existing), relative(existing, want));
  const rel = relative(realpathSync(REPO_ROOT), real);
  return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}
