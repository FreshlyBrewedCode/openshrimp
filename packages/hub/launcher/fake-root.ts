import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { entriesOf, tar } from "../../../scripts/release/pack-hub.ts";
import { pointLink } from "../src/update/install-root.ts";
import { crc32 } from "../src/update/zip.ts";

/**
 * Tests only: fake install roots for the launcher and the installer. A fake release is a folder
 * with `RELEASE.json`, `behavior.json` (fake-hub.ts) and a `packages/hub/src/cli.ts` that imports
 * fake-hub.ts; a fake runtime is a shell script that answers `--version` and runs everything else
 * with the Bun that runs the tests.
 */

export const LAUNCHER = join(import.meta.dir, "launcher.sh");
const FAKE_HUB = join(import.meta.dir, "fake-hub.ts");

export interface Behavior {
  mode: "healthy" | "crash" | "never" | "switch" | "exit75" | "healthy75";
  afterMs?: number;
  to?: string;
  probe?: boolean;
}

/** The files of a fake release (relative paths → text), as a tarball or a folder holds them. */
export function fakeReleaseFiles(
  version: string,
  order: number,
  behavior: Behavior,
  o: { bun?: string; selfcheck?: "ok" | "fail" } = {},
): Record<string, string> {
  return {
    "RELEASE.json": `${JSON.stringify(
      {
        version,
        order,
        channel: "prerelease",
        commit: "c0ffee".padEnd(40, "0"),
        protocol: 3,
        runtime: { bun: o.bun ?? "1.4.2" },
      },
      null,
      2,
    )}\n`,
    "behavior.json": JSON.stringify(behavior),
    // The installer runs `cli.ts selfcheck` before it switches: this one answers as a release.
    "packages/hub/src/cli.ts": `if (process.argv[2] === "selfcheck") {\n  require("node:fs").writeFileSync("selfcheck-env.json", JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("OPENSHRIMP_")))));\n  ${
      o.selfcheck === "fail"
        ? 'console.error("The speech addon is missing."); process.exit(1);'
        : `console.log("openshrimp ${version} (release): all 10 parts are in place."); process.exit(0);`
    }\n}\nawait import(${JSON.stringify(FAKE_HUB)});\n`,
    "packages/hub/launcher/launcher.sh": readFileSync(LAUNCHER, "utf8"),
    "package.json": '{"name":"fake","private":true}\n',
  };
}

/** A fake release, unpacked and installed under `<root>/releases/<version>`. */
export function fakeRelease(
  root: string,
  version: string,
  order: number,
  behavior: Behavior,
  o: { bun?: string } = {},
): void {
  const dir = join(root, "releases", version);
  for (const [p, text] of Object.entries(fakeReleaseFiles(version, order, behavior, o))) {
    mkdirSync(join(dir, p, ".."), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
}

export interface FakeBun {
  installFails?: boolean;
  /** Seconds `--version` takes (a slow runtime check). */
  slowVersion?: number;
  /** Shell run at `--version`, before it answers. */
  onVersion?: string;
}

/** The text of a fake Bun: says `says` to `--version`, runs the rest with the tests' Bun. */
export function fakeBunScript(says: string, o: FakeBun = {}): string {
  return [
    "#!/bin/sh",
    `if [ "$1" = --version ]; then ${o.slowVersion ? `sleep ${o.slowVersion}; ` : ""}${o.onVersion ? `${o.onVersion}; ` : ""}echo ${says}; exit 0; fi`,
    // `bun install …`: a stand-in that installs nothing (or fails, like a registry that is down);
    // it notes the OPENSHRIMP_ environment it saw.
    o.installFails
      ? 'if [ "$1" = install ]; then echo "error: GET https://registry.npmjs.org/x - 503" >&2; exit 1; fi'
      : 'if [ "$1" = install ]; then mkdir -p node_modules && echo "$*" > node_modules/.installed-with && env | grep "^OPENSHRIMP_" | sort > node_modules/.env-seen; exit 0; fi',
    `exec ${JSON.stringify(process.execPath)} "$@"`,
    "",
  ].join("\n");
}

/** A fake runtime at `<root>/runtimes/bun-<version>/bun` (or at `file`). */
export function fakeRuntime(
  root: string,
  version = "1.4.2",
  says = version,
  file?: string,
  o: FakeBun = {},
) {
  const bin = file ?? join(root, "runtimes", `bun-${version}`, "bun");
  mkdirSync(join(bin, ".."), { recursive: true });
  writeFileSync(bin, fakeBunScript(says, o));
  chmodSync(bin, 0o755);
  return bin;
}

export const link = (root: string, name: string, version: string) => pointLink(root, name, version);

/** `<root>/hub.log`, line by line. */
export const hubLog = (root: string): string[] =>
  existsSync(join(root, "hub.log"))
    ? readFileSync(join(root, "hub.log"), "utf8").trim().split("\n").filter(Boolean)
    : [];

/** Waits until `pred` holds (or throws after `ms`). */
export async function until(
  pred: () => boolean,
  ms = 10_000,
  what = "the condition",
): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

/** A release's tarball, as pack-hub.ts makes one: `openshrimp-hub-<version>/…`, gzipped. */
export function tarball(
  version: string,
  files: Record<string, string | Uint8Array>,
  o: { top?: string; raw?: { path: string; data: Uint8Array }[] } = {},
): Uint8Array {
  const map = new Map(
    Object.entries(files).map(([p, t]) => [
      p,
      { data: typeof t === "string" ? new TextEncoder().encode(t) : t, mode: 0o644 },
    ]),
  );
  const entries = [
    ...entriesOf(map, o.top ?? `openshrimp-hub-${version}`),
    ...(o.raw ?? []).map((r) => ({ path: r.path, mode: 0o644, data: r.data })),
  ];
  return Bun.gzipSync(tar(entries, 1_700_000_000));
}

/** A zip of files (deflated), as Bun's release zips are. */
export function zip(files: Record<string, string | Uint8Array>): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, t] of Object.entries(files)) {
    const data = typeof t === "string" ? new TextEncoder().encode(t) : t;
    const packed = new Uint8Array(deflateRawSync(data));
    const n = new TextEncoder().encode(name);
    const crc = crc32(data);
    const local = new Uint8Array(30 + n.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, packed.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, n.length, true);
    local.set(n, 30);
    const central = new Uint8Array(46 + n.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, packed.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, offset, true);
    central.set(n, 46);
    locals.push(local, packed);
    centrals.push(central);
    offset += local.length + packed.length;
  }
  const cdSize = centrals.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}

/**
 * A folder of stand-ins for commands the launcher runs (put first on its PATH): each is a shell
 * script; `$REAL` in it is the real command's path.
 */
export function shims(dir: string, scripts: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(scripts)) {
    const real = Bun.which(name) ?? `/bin/${name}`;
    writeFileSync(join(dir, name), `#!/bin/sh\nREAL=${JSON.stringify(real)}\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}
