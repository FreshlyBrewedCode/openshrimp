#!/usr/bin/env bun
/**
 * Makes a release or pre-release signing key (docs/agents/releases.md, "Signing"; epic #227):
 *
 *   bun scripts/release/keygen.ts [--kind prerelease|stable-primary|stable-spare] <seed file>
 *
 * The seed (32 random bytes, 64 hex characters) goes only into the file named, made with mode
 * 0600; an existing file is never overwritten, and a file inside a git work tree (this
 * repository or any other) is refused. It
 * prints the public half and the key id, never the seed. The owner runs it, keeps the file (or
 * puts its content into the GitHub secret), and commits only the public half.
 *
 * Every kind is the same Ed25519 key; `--kind` says what this one is for and prints where each
 * half goes (docs/agents/releases.md, "Key setup with the owner"): a **pre-release** key's seed
 * into the `prerelease` environment's secret, its public half into `PRERELEASE_KEYS_HEX`; the
 * **stable primary**'s seed into the `release` environment's secret, its public half into
 * `STABLE_PRIMARY_KEY` and the firmware; the **stable spare**'s seed into no secret at all (kept
 * offline until a rotation), its public half into `STABLE_SPARE_KEY` and the firmware.
 */

import { writeFileSync } from "node:fs";
import { insideWorkTree, keyOf } from "./seed.ts";

type Out = (line: string) => void;

export const KINDS = {
  prerelease: [
    "A pre-release key. Its seed goes into the secret PRERELEASE_SIGNING_KEY of the environment",
    "`prerelease`; its public half into PRERELEASE_KEYS_HEX (packages/hub/src/update/release-keys.ts).",
  ],
  "stable-primary": [
    "The stable primary key. Its seed goes into the secret STABLE_SIGNING_KEY of the environment",
    "`release`; its public half into STABLE_PRIMARY_KEY (release-keys.ts) and the firmware's",
    "RELEASE_KEYS (crates/shrimp-firmware/src/ota.rs).",
  ],
  "stable-spare": [
    "The stable spare key. Its seed goes into NO secret: keep the file offline (and a backup) until",
    "the primary is rotated out; its public half into STABLE_SPARE_KEY (release-keys.ts) and the",
    "firmware's RELEASE_KEYS (ota.rs).",
  ],
} as const;
export type Kind = keyof typeof KINDS;

const USAGE =
  "usage: bun scripts/release/keygen.ts [--kind prerelease|stable-primary|stable-spare] <seed file>   (a new file, outside any git repository)";

export function main(argv: string[], out: Out, err: Out): number {
  let kind: Kind | null = null;
  const args = [...argv];
  if (args[0] === "--kind") {
    const k = args[1];
    if (!k || !(k in KINDS)) return (err(USAGE), 2);
    kind = k as Kind;
    args.splice(0, 2);
  }
  if (args.length !== 1 || args[0]!.startsWith("-")) {
    err(USAGE);
    return 2;
  }
  const file = args[0]!;
  if (insideWorkTree(file)) {
    err(
      `${file} is inside a git repository: a seed is kept outside every repository, never committed`,
    );
    return 1;
  }
  const seed = crypto.getRandomValues(new Uint8Array(32));
  try {
    // wx: never over an existing file (a key once made is not replaced by accident).
    writeFileSync(file, `${Buffer.from(seed).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    err(
      code === "EEXIST"
        ? `${file} exists: a key is never written over another (choose a new file)`
        : `cannot write ${file}: ${(e as Error).message}`,
    );
    return 1;
  }
  const key = keyOf(seed);
  out(`Made a signing key. Its seed is in ${file} (mode 0600): keep it secret, never commit it.`);
  out(`key id ${key.id}`);
  out(`public ${Buffer.from(key.public).toString("hex")}`);
  if (kind) for (const line of KINDS[kind]) out(line);
  return 0;
}

if (import.meta.main)
  process.exit(
    main(
      process.argv.slice(2),
      (l) => console.log(l),
      (l) => console.error(l),
    ),
  );
