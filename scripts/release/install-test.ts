#!/usr/bin/env bun
/**
 * The hub tarball's install test (docs/agents/releases.md, "The hub's release tarball"): what a
 * target does with a release, in a temp dir, then a look at the result.
 *
 *   bun scripts/release/install-test.ts <openshrimp-hub-<version>.tar.gz> [--port <n>] [--keep]
 *
 * 1. checks the tarball's size and SHA-256 against `openshrimp-hub-<version>.json` next to it
 *    (what pack-hub.ts wrote; a hub checks the signed index's) before it reads it, then unpacks
 *    it (with `Bun.Archive`, as a hub will);
 * 2. installs its dependencies with this Bun from the lockfile it carries:
 *    `bun install --frozen-lockfile --production --ignore-scripts --filter @openshrimp/hub`;
 * 3. runs the unpacked hub's `selfcheck`;
 * 4. starts the unpacked hub's `serve` on 127.0.0.1 (`--port`, default any free port) and fetches
 *    `/health`, `/` and `/app/`; then stops it.
 *
 * Every run of the hub gets temp config, data and state dirs (it never sees the user's), no
 * brain and no speech model. It prints the sizes and the install time, removes the temp dir
 * (unless `--keep`) and exits 0, or 1 with the step that failed.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

class Failed extends Error {}

/** The bytes of the regular files under a folder (a hard-linked file counts each time). */
function bytesUnder(dir: string): number {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) n += bytesUnder(p);
    else if (e.isFile()) n += lstatSync(p).size;
  }
  return n;
}

const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { port: { type: "string", default: "0" }, keep: { type: "boolean", default: false } },
    allowPositionals: true,
  });
  const [tarball] = positionals;
  if (!tarball || positionals.length !== 1 || !/^\d+$/.test(values.port)) {
    console.error(
      "usage: bun scripts/release/install-test.ts <openshrimp-hub-<version>.tar.gz> [--port <n>] [--keep]",
    );
    return 2;
  }
  const temp = mkdtempSync(join(tmpdir(), "openshrimp-install-"));
  const say = (line: string) => console.error(`install-test: ${line}`);
  try {
    // 1. Check, then unpack.
    const partFile = tarball.replace(/\.tar\.gz$/, ".json");
    if (partFile === tarball || !existsSync(partFile))
      throw new Failed(`no ${basename(partFile)} next to the tarball to check it against`);
    const want = (
      JSON.parse(readFileSync(partFile, "utf8")) as {
        hub?: { file?: string; size?: number; sha256?: string };
      }
    ).hub;
    const bytes = await Bun.file(tarball).bytes();
    const got = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    if (want?.file !== basename(tarball) || want.size !== bytes.length || want.sha256 !== got)
      throw new Failed(
        `the tarball is not the one ${basename(partFile)} names (${bytes.length} bytes, sha256 ${got})`,
      );
    say(`the tarball matches ${basename(partFile)} (sha256 ${got})`);
    const release = join(temp, "release");
    await new Bun.Archive(bytes).extract(release);
    const [top, ...more] = readdirSync(release);
    if (!top || more.length) throw new Failed("the tarball holds more than one folder at its top");
    const tree = join(release, top);
    const unpacked = bytesUnder(tree);
    say(`unpacked ${top}: ${mb(bytes.length)} packed, ${mb(unpacked)} unpacked`);

    // 2. Install, as a target would: this Bun, the tarball's lockfile, nothing else.
    const t0 = performance.now();
    const install = Bun.spawnSync(
      [
        process.execPath,
        "install",
        "--frozen-lockfile",
        "--production",
        "--ignore-scripts",
        "--filter",
        "@openshrimp/hub",
      ],
      { cwd: tree, stdout: "pipe", stderr: "pipe" },
    );
    const seconds = ((performance.now() - t0) / 1000).toFixed(1);
    if (install.exitCode !== 0)
      throw new Failed(
        `bun install failed (exit ${install.exitCode}):\n${install.stderr.toString()}${install.stdout.toString()}`,
      );
    say(
      `installed the dependencies in ${seconds} s: ${mb(bytesUnder(tree) - unpacked)} of node_modules`,
    );

    // The hub's own runs: temp dirs only, none of the caller's OPENSHRIMP_ settings.
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env))
      if (v !== undefined && !k.startsWith("OPENSHRIMP_")) env[k] = v;
    for (const d of ["CONFIG", "DATA", "STATE"]) {
      env[`OPENSHRIMP_${d}_DIR`] = join(temp, d.toLowerCase());
      mkdirSync(env[`OPENSHRIMP_${d}_DIR`]!);
    }
    const cli = join(tree, "packages/hub/src/cli.ts");

    // 3. selfcheck.
    const check = Bun.spawnSync([process.execPath, cli, "selfcheck"], {
      cwd: tree,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const checked = check.stdout.toString().trim();
    if (check.exitCode !== 0)
      throw new Failed(`selfcheck failed:\n${check.stderr.toString()}${checked}`);
    if (!checked.includes("(release)"))
      throw new Failed(`selfcheck does not see a release: ${checked}`);
    say(`selfcheck: ${checked}`);

    // 4. serve, and the pages a user opens first.
    const hub = Bun.spawn(
      [process.execPath, cli, "serve", "--port", values.port, "--secrets", "file"],
      { cwd: tree, env, stdout: "pipe", stderr: "pipe" },
    );
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let seen = "";
        const timer = setTimeout(
          () => reject(new Failed(`serve did not say its address in 30 s:\n${seen}`)),
          30_000,
        );
        void (async () => {
          for await (const chunk of hub.stdout) {
            seen += new TextDecoder().decode(chunk);
            const m = /openshrimp hub \S+ on (http:\/\/127\.0\.0\.1:\d+)/.exec(seen);
            if (m) {
              clearTimeout(timer);
              resolve(m[1]!);
              return;
            }
          }
          clearTimeout(timer);
          reject(
            new Failed(
              `serve stopped (exit ${await hub.exited}):\n${seen}\n${await new Response(hub.stderr).text()}`,
            ),
          );
        })();
      });
      const health = (await (await fetch(`${url}/health`)).json()) as {
        ok?: unknown;
        version?: unknown;
      };
      const version = top.replace(/^openshrimp-hub-/, "");
      if (health.ok !== true || health.version !== version)
        throw new Failed(`serve: /health says ${JSON.stringify(health)}, not ok at ${version}`);
      for (const [path, want] of [
        ["/", "<!doctype html>"],
        ["/app/", "<!doctype html>"],
      ] as const) {
        const r = await fetch(`${url}${path}`);
        const body = await r.text();
        if (r.status !== 200 || !body.toLowerCase().includes(want))
          throw new Failed(`serve: GET ${path} answered ${r.status}: ${body.slice(0, 200)}`);
      }
      say(`serve answered /health, / and /app/ on ${url}`);
    } finally {
      hub.kill("SIGTERM");
      await hub.exited;
    }
    say(`passed${values.keep ? `; kept in ${temp}` : ""}`);
    return 0;
  } finally {
    if (!values.keep) rmSync(temp, { recursive: true, force: true });
  }
}

main(Bun.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`install-test: ${e instanceof Failed ? "" : "error: "}${(e as Error).message}`);
    process.exit(1);
  },
);
