#!/usr/bin/env bun
/**
 * Makes a release or pre-release signing key (docs/agents/releases.md, "Signing"; epic #227):
 *
 *   bun scripts/release/keygen.ts <seed file>
 *
 * The seed (32 random bytes, 64 hex characters) goes only into the file named, made with mode
 * 0600; an existing file is never overwritten, and a file inside a git work tree (this
 * repository or any other) is refused. It
 * prints the public half and the key id, never the seed. The owner runs it, keeps the file (or
 * puts its content into the GitHub secret), and commits only the public half.
 */

import { writeFileSync } from "node:fs";
import { insideWorkTree, keyOf } from "./seed.ts";

type Out = (line: string) => void;

export function main(argv: string[], out: Out, err: Out): number {
  if (argv.length !== 1 || argv[0]!.startsWith("-")) {
    err(
      "usage: bun scripts/release/keygen.ts <seed file>   (a new file, outside any git repository)",
    );
    return 2;
  }
  const file = argv[0]!;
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
