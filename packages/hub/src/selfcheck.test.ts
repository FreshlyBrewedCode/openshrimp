import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selfcheck } from "./selfcheck.ts";
import { TEST_RELEASE_KEY } from "./update/manifest.ts";
import { HUB_ROOT } from "./version.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-selfcheck-"));
  dirs.push(d);
  return d;
};
/** A built bundle: a folder with an index.html. */
const built = () => {
  const d = tempDir();
  writeFileSync(join(d, "index.html"), "<!doctype html>");
  return d;
};
/** A root like a release's: the plugin, and a stamp. */
const releaseRoot = (stamp: string | null) => {
  const r = tempDir();
  cpSync(join(HUB_ROOT, ".claude-plugin"), join(r, ".claude-plugin"), { recursive: true });
  mkdirSync(join(r, "integrations"));
  cpSync(join(HUB_ROOT, "integrations/claude-code"), join(r, "integrations/claude-code"), {
    recursive: true,
  });
  if (stamp !== null) writeFileSync(join(r, "RELEASE.json"), stamp);
  return r;
};
const problems = (parts: { problem: string | null }[]) =>
  parts.map((p) => p.problem).filter((p) => p !== null);
const STAMP = JSON.stringify({ version: "0.4.0-pre.1", order: 1, runtime: { bun: Bun.version } });

test("this checkout, with its bundles built: every part is in place", async () => {
  const { version, parts } = await selfcheck({ labDir: built(), appDir: built() });
  expect(problems(parts)).toEqual([]);
  expect(version.kind).toBe("checkout");
  expect(parts.map((p) => p.name)).toEqual([
    "release stamp",
    "runtime",
    "release keys",
    "link",
    "app sandbox",
    "speech",
    "brain adapter",
    "design lab",
    "phone app",
    "Claude Code plugin",
  ]);
});

test("a release root: its version, and a Bun of another version is refused", async () => {
  const root = releaseRoot(STAMP);
  const ok = await selfcheck({ root, labDir: built(), appDir: built(), releaseKeys: [] });
  expect(ok.version).toEqual({ version: "0.4.0-pre.1", order: 1, kind: "release" });
  expect(problems(ok.parts)).toEqual([]);
  const other = await selfcheck({
    root,
    labDir: built(),
    appDir: built(),
    releaseKeys: [],
    bunVersion: "1.0.0",
  });
  expect(problems(other.parts)).toEqual([
    `This hub runs on Bun 1.0.0, but its release is made for Bun ${Bun.version}.`,
  ]);
});

test("any install but a checkout that trusts the TEST key fails", async () => {
  const sentence = (kind: string) =>
    `This hub trusts the TEST release key, which only a checkout may (this is a ${kind} install).`;
  const trusting = async (root: string) =>
    problems(
      (await selfcheck({ root, labDir: built(), appDir: built(), releaseKeys: [TEST_RELEASE_KEY] }))
        .parts,
    );
  // A release; one whose stamp went missing, or a source archive (no .git, no stamp); a Nix package.
  expect(await trusting(releaseRoot(STAMP))).toEqual([sentence("release")]);
  expect(await trusting(releaseRoot(null))).toEqual([sentence("unknown")]);
  expect(await trusting("/nix/store/0000-openshrimp-hub-fake")).toContain(sentence("nix"));
  // A checkout may.
  const checkout = releaseRoot(null);
  mkdirSync(join(checkout, ".git"));
  expect(await trusting(checkout)).toEqual([]);
});

test("a stamp that does not read, missing bundles, no plugin: one sentence each", async () => {
  const root = tempDir();
  writeFileSync(join(root, "RELEASE.json"), "not json");
  const lab = tempDir();
  const r = await selfcheck({ root, labDir: lab, appDir: join(root, "none"), releaseKeys: [] });
  const p = problems(r.parts);
  expect(p).toHaveLength(4);
  expect(p[0]).toStartWith("The release stamp does not read (");
  expect(p[1]).toBe(`The design lab is not built: no index.html in ${lab} (bun run lab:build).`);
  expect(p[2]).toStartWith("The phone app is not built: no index.html in ");
  expect(p[3]).toStartWith(`The Claude Code plugin is not in ${root} `);
  for (const s of p) expect(s).not.toContain("\n");
});

test("no speech addon for another platform", async () => {
  const r = await selfcheck({ labDir: built(), appDir: built(), platform: "plan9", arch: "mips" });
  expect(problems(r.parts)).toEqual([
    "sherpa-onnx-node has no speech addon for plan9-mips: install the dependencies again (bun install --frozen-lockfile --production).",
  ]);
});

test("the CLI: exit 0 with one line, or 1 with the sentences", () => {
  const cli = join(import.meta.dir, "cli.ts");
  const run = (lab: string) =>
    Bun.spawnSync(["bun", cli, "selfcheck"], {
      env: {
        ...process.env,
        OPENSHRIMP_CONFIG_DIR: join(tempDir(), "config"),
        OPENSHRIMP_DATA_DIR: join(tempDir(), "data"),
        OPENSHRIMP_LAB_DIR: lab,
        OPENSHRIMP_APP_DIR: built(),
      },
    });
  const ok = run(built());
  expect(ok.exitCode).toBe(0);
  expect(ok.stdout.toString()).toMatch(
    /^openshrimp \S+ \(checkout\): all 10 parts are in place\.\n$/,
  );
  const lab = tempDir();
  const bad = run(lab);
  expect(bad.exitCode).toBe(1);
  expect(bad.stderr.toString()).toBe(
    `The design lab is not built: no index.html in ${lab} (bun run lab:build).\n`,
  );
});
