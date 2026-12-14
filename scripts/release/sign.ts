#!/usr/bin/env bun
/**
 * Signs a release's files with a release or pre-release key (docs/agents/releases.md,
 * "Signing"; epic #227): the release index (`openshrimp/hub-v1`) and firmware manifests
 * (`openshrimp/fw-v1`, with the hub's `signManifest`).
 *
 *   bun scripts/release/sign.ts key
 *   bun scripts/release/sign.ts release <release.json> [--out <file>]       (default <file>.sig)
 *   bun scripts/release/sign.ts firmware <image.bin> --version <v> --order <n>
 *                                 [--min-order <n>] [--floor <n>] [--out <file>]
 *   bun scripts/release/sign.ts manifest <manifest> --out <file>            (signs its fields again)
 *
 * **The seed** (64 hex characters) comes from the environment variable OPENSHRIMP_SIGNING_SEED,
 * or from stdin with `--seed-stdin`; never from an argument (a process list shows those). The
 * variable is deleted from the tool's environment once read, so no child process inherits it
 * (the tool starts none); like any environment variable it stays in the process's initial
 * environment (`/proc/<pid>/environ`, readable by the same user) while the tool runs. The seed is
 * never printed and never written anywhere: the tool says the key id only (`key`: and the public
 * half). It refuses a test key (one whose seed is published, `TEST_KEY_IDS`), and checks what it
 * signed before it says so.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { sign as ed25519Sign, createPrivateKey } from "node:crypto";
import {
  encodeReleaseSignature,
  readManifest,
  RELEASE_INDEX_MAX,
  releaseSignedBytes,
  verifyRelease,
} from "../../packages/protocol/src/index.ts";
import { readImage } from "../../packages/hub/src/update/cli-firmware.ts";
import {
  checkManifest,
  manifestFor,
  mismatch,
  signManifest,
} from "../../packages/hub/src/update/manifest.ts";
import { isTestKey, keyOf, parseSeed, SEED_ENV, type Key } from "./seed.ts";

type Out = (line: string) => void;

const USAGE = `usage: bun scripts/release/sign.ts key | release <release.json> [--out <file>] | firmware <image.bin> --version <v> --order <n> [--min-order <n>] [--floor <n>] [--out <file>] | manifest <manifest> --out <file>
  the seed (64 hex characters): the environment variable ${SEED_ENV}, or stdin with --seed-stdin`;

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-pre\.[1-9]\d*)?$/;

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
const ed25519 = (seed: Uint8Array, payload: Uint8Array) =>
  new Uint8Array(
    ed25519Sign(
      null,
      payload,
      createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" }),
    ),
  );

/** Signs a release index's exact bytes: the 72-byte signature file. */
export function signRelease(index: Uint8Array, key: Key): Uint8Array {
  return encodeReleaseSignature(
    new Uint8Array(Buffer.from(key.id, "hex")),
    ed25519(key.seed, releaseSignedBytes(index)),
  );
}

const u32 = (v: string | undefined): number | null | undefined =>
  v === undefined ? undefined : /^\d+$/.test(v) && Number(v) <= 0xffffffff ? Number(v) : null;

export interface SignIo {
  env: Record<string, string | undefined>;
  stdin: () => Promise<string>;
  out: Out;
  err: Out;
}

export async function main(argv: string[], io: SignIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: "string" },
        version: { type: "string" },
        order: { type: "string" },
        "min-order": { type: "string" },
        floor: { type: "string" },
        "seed-stdin": { type: "boolean", default: false },
      },
    });
  } catch (e) {
    // parseArgs' message names the option, never a value of the environment.
    io.err(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command, file, ...extra] = positionals;
  const needsFile = command === "release" || command === "firmware" || command === "manifest";
  if (
    !(command === "key" || needsFile) ||
    (needsFile && !file) ||
    (command === "key" && file) ||
    extra.length > 0
  ) {
    io.err(USAGE);
    return 2;
  }

  // The seed: one way only; deleted from the environment once read (no child inherits it).
  const fromEnv = io.env[SEED_ENV];
  delete io.env[SEED_ENV];
  if (values["seed-stdin"] && fromEnv) {
    io.err(`give the seed one way: ${SEED_ENV} or --seed-stdin, not both`);
    return 2;
  }
  const text = values["seed-stdin"] ? await io.stdin() : fromEnv;
  if (!text) {
    io.err(`no seed: set ${SEED_ENV}, or pipe it in with --seed-stdin\n${USAGE}`);
    return 2;
  }
  const seed = parseSeed(text);
  if (typeof seed === "string") {
    io.err(seed);
    return 1;
  }
  const key = keyOf(seed);
  if (isTestKey(key)) {
    io.err(`key ${key.id} is a test key (its seed is published): it never signs a release`);
    return 1;
  }

  if (command === "key") {
    io.out(`key id ${key.id}`);
    io.out(`public ${Buffer.from(key.public).toString("hex")}`);
    return 0;
  }

  if (!existsSync(file!)) {
    io.err(`no such file: ${file}`);
    return 1;
  }

  if (command === "release") {
    const bytes = new Uint8Array(readFileSync(file!));
    if (bytes.length > RELEASE_INDEX_MAX) {
      io.err(
        `${file}: ${bytes.length} bytes, more than the ${RELEASE_INDEX_MAX} an index may have`,
      );
      return 1;
    }
    const sig = signRelease(bytes, key);
    // What a hub will do with it: verify, then read. A file that does not read is not signed.
    // Which channel a key may sign for is the hub's to know; here, that the index is one.
    const check = await verifyRelease(bytes, sig, [
      { public: key.public, channels: ["stable", "prerelease"] },
    ]);
    if (!check.ok) {
      io.err(`${file}: not signed: ${check.message}`);
      return 1;
    }
    const out = values.out ?? `${file}.sig`;
    writeFileSync(out, sig);
    io.out(
      `Signed ${file} (${check.index.version}, order ${check.index.order}, ${check.index.channel}) with key ${key.id}: ${out}`,
    );
    return 0;
  }

  if (command === "manifest") {
    // Never over its input by default: the signed manifest it came with stays as it was.
    if (!values.out) {
      io.err("manifest: say where the new manifest goes (--out <file>)");
      return 2;
    }
    const r = readManifest(new Uint8Array(readFileSync(file!)));
    if (!r.ok) {
      io.err(`${file}: not a firmware manifest (${r.error})`);
      return 1;
    }
    const { keyId: _id, signature: _sig, ...fields } = r.manifest;
    return writeManifest(signManifest(fields, key.seed), key, values.out, io);
  }

  // firmware: a new manifest for an image.
  const image = readImage(file!, io.err);
  if (!image) return 1;
  const version = values.version;
  if (!version || !VERSION.test(version)) {
    io.err("--version is the release's version (x.y.z or x.y.z-pre.N)");
    return 1;
  }
  const order = u32(values.order);
  const minOrder = u32(values["min-order"]);
  const floor = u32(values.floor);
  if (order == null || order < 1 || minOrder === null || floor === null) {
    io.err("--order (1 or more), --min-order and --floor are whole numbers up to 4294967295");
    return 1;
  }
  const fields = manifestFor(image, {
    version,
    order,
    ...(minOrder !== undefined ? { minOrder } : {}),
    ...(floor !== undefined ? { floor } : {}),
  });
  if (!fields.ok) {
    io.err(fields.error);
    return 1;
  }
  const bytes = signManifest(fields.fields, key.seed);
  const c = checkManifest(bytes, { release: [key.public] });
  const wrong = c.ok ? mismatch(c.manifest, image) : c.message;
  if (wrong) {
    io.err(`${file}: not signed: ${wrong}`);
    return 1;
  }
  return writeManifest(bytes, key, values.out ?? `${file}.manifest`, io);
}

function writeManifest(bytes: Uint8Array, key: Key, out: string, io: SignIo): number {
  const c = checkManifest(bytes, { release: [key.public] });
  if (!c.ok) {
    io.err(`not signed: ${c.message}`);
    return 1;
  }
  writeFileSync(out, bytes);
  const m = c.manifest;
  io.out(
    `Signed the firmware manifest (${m.board}, ${m.version}, order ${m.order}, floor ${m.floor}) with key ${key.id}: ${out}`,
  );
  return 0;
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
