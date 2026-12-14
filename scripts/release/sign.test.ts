import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeManifest, verifyRelease } from "../../packages/protocol/src/index.ts";
import { buildTestImage } from "../../packages/hub/src/update/image.ts";
import { checkManifest } from "../../packages/hub/src/update/manifest.ts";
import { insideRepo, insideWorkTree, keyOf, parseSeed, REPO_ROOT, SEED_ENV } from "./seed.ts";

// The release tools as the release workflow and the owner run them: real processes, their
// whole output kept, so a test can look for the seed in it.

const dir = mkdtempSync(join(tmpdir(), "openshrimp-sign-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SIGN = join(import.meta.dir, "sign.ts");
const KEYGEN = join(import.meta.dir, "keygen.ts");
const said: string[] = [];
function run(script: string, args: string[], o: { seed?: string; stdin?: string } = {}) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env[SEED_ENV];
  if (o.seed !== undefined) env[SEED_ENV] = o.seed;
  const p = Bun.spawnSync(["bun", script, ...args], {
    env,
    stdin: o.stdin !== undefined ? Buffer.from(o.stdin) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const r = { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  said.push(r.out, r.err);
  return r;
}

const seedHex = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const key = keyOf(parseSeed(seedHex) as Uint8Array);
const testVectors = JSON.parse(
  readFileSync(join(import.meta.dir, "../../packages/protocol/release-vectors.json"), "utf8"),
);

const INDEX = (version = "0.4.0-pre.1", order = 1) =>
  JSON.stringify({
    format: "openshrimp/hub-v1",
    version,
    order,
    channel: "prerelease",
    commit: "ab".repeat(20),
    protocol: 3,
    minHubOrder: 0,
    hub: { file: `openshrimp-hub-${version}.tar.gz`, size: 1000, sha256: "11".repeat(32) },
    runtime: { bun: "1.4.2", targets: {} },
    firmware: {},
  });

describe("sign.ts", () => {
  test("key: the key id and the public half", () => {
    const r = run(SIGN, ["key"], { seed: seedHex });
    expect(r).toEqual({
      code: 0,
      out: `key id ${key.id}\npublic ${Buffer.from(key.public).toString("hex")}\n`,
      err: "",
    });
  });

  test("release: the index signed as a hub checks it", async () => {
    const file = join(dir, "release.json");
    writeFileSync(file, INDEX());
    const r = run(SIGN, ["release", file], { seed: seedHex });
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      `Signed ${file} (0.4.0-pre.1, order 1, prerelease) with key ${key.id}: ${file}.sig\n`,
    );
    const sig = new Uint8Array(readFileSync(`${file}.sig`));
    expect(sig.length).toBe(72);
    const check = await verifyRelease(new Uint8Array(readFileSync(file)), sig, [
      { public: key.public, channels: ["prerelease"] },
    ]);
    expect(check.ok && check.keyId).toBe(key.id);
  });

  test("the seed from stdin, with --out", async () => {
    const file = join(dir, "release2.json");
    writeFileSync(file, INDEX("0.4.0-pre.2", 2));
    const r = run(SIGN, ["release", file, "--seed-stdin", "--out", join(dir, "x.sig")], {
      stdin: `${seedHex}\n`,
    });
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, "x.sig"))).toBe(true);
  });

  test("an index that does not read is not signed", () => {
    const file = join(dir, "bad.json");
    writeFileSync(file, INDEX().replace('"channel":"prerelease"', '"channel":"nightly"'));
    const r = run(SIGN, ["release", file], { seed: seedHex });
    expect(r.code).toBe(1);
    expect(r.err).toContain("not signed: the release index is signed, but it is not an");
    expect(existsSync(`${file}.sig`)).toBe(false);
  });

  test("an index over 64 KB is not signed", () => {
    const file = join(dir, "big.json");
    writeFileSync(file, " ".repeat(64 * 1024 + 1));
    expect(run(SIGN, ["release", file], { seed: seedHex })).toMatchObject({
      code: 1,
      err: `${file}: 65537 bytes, more than the 65536 an index may have\n`,
    });
  });

  test("firmware: a new manifest for an image, signed by the key", () => {
    const image = join(dir, "shrimp.bin");
    writeFileSync(image, buildTestImage());
    const r = run(
      SIGN,
      ["firmware", image, "--version", "0.4.0-pre.3", "--order", "3", "--floor", "2"],
      { seed: seedHex },
    );
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      `Signed the firmware manifest (c6-amoled-2.16, 0.4.0-pre.3, order 3, floor 2) with key ${key.id}: ${image}.manifest\n`,
    );
    const c = checkManifest(new Uint8Array(readFileSync(`${image}.manifest`)), {
      release: [key.public],
    });
    expect(c.ok && c.signer).toBe("release");
  });

  test("manifest: its fields signed again by this key", () => {
    // The firmware manifest vectors' release-signed manifest (by a test key), signed again.
    const fw = JSON.parse(
      readFileSync(join(REPO_ROOT, "crates/shrimp-manifest/tests/vectors.json"), "utf8"),
    );
    const file = join(dir, "old.manifest");
    writeFileSync(file, Buffer.from(fw.signedByRelease, "hex"));
    const r = run(SIGN, ["manifest", file, "--out", join(dir, "new.manifest")], { seed: seedHex });
    expect(r.code).toBe(0);
    const before = decodeManifest(new Uint8Array(readFileSync(file)))!;
    const after = new Uint8Array(readFileSync(join(dir, "new.manifest")));
    const c = checkManifest(after, { release: [key.public] });
    expect(c.ok && { ...c.manifest, keyId: null, signature: null }).toEqual({
      ...before,
      keyId: null,
      signature: null,
    });
  });

  test("manifest never signs over its input: --out is required", () => {
    const fw = JSON.parse(
      readFileSync(join(REPO_ROOT, "crates/shrimp-manifest/tests/vectors.json"), "utf8"),
    );
    const file = join(dir, "keep.manifest");
    writeFileSync(file, Buffer.from(fw.signedByRelease, "hex"));
    expect(run(SIGN, ["manifest", file], { seed: seedHex })).toMatchObject({
      code: 2,
      err: "manifest: say where the new manifest goes (--out <file>)\n",
    });
    expect(readFileSync(file).toString("hex")).toBe(fw.signedByRelease);
  });

  test("refusals, in words", () => {
    const file = join(dir, "release.json");
    expect(run(SIGN, ["release", file]).err).toContain(`no seed: set ${SEED_ENV}`);
    expect(run(SIGN, ["release", file], { seed: "not a seed" })).toMatchObject({
      code: 1,
      err: "a seed is 64 hex characters (32 bytes)\n",
    });
    expect(
      run(SIGN, ["release", file, "--seed-stdin"], { seed: seedHex, stdin: seedHex }).err,
    ).toContain("give the seed one way");
    expect(run(SIGN, [seedHex], { seed: seedHex }).code).toBe(2);
    expect(run(SIGN, ["release", join(dir, "nothing.json")], { seed: seedHex }).err).toBe(
      `no such file: ${join(dir, "nothing.json")}\n`,
    );
  });

  test("a test key never signs, whatever it is asked", () => {
    for (const seed of [testVectors.keys["01"].seed, testVectors.keys["02"].seed]) {
      const r = run(SIGN, ["release", join(dir, "release.json")], { seed });
      expect(r.code).toBe(1);
      expect(r.err).toContain("is a test key (its seed is published): it never signs a release");
    }
    const fw = JSON.parse(
      readFileSync(join(REPO_ROOT, "crates/shrimp-manifest/tests/vectors.json"), "utf8"),
    );
    expect(run(SIGN, ["key"], { seed: fw.release.seed }).code).toBe(1);
  });
});

describe("keygen.ts", () => {
  test("a seed into a new file (0600), the public half and the key id out", () => {
    const file = join(dir, "prerelease.seed");
    const r = run(KEYGEN, [file]);
    expect(r.code).toBe(0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const seed = parseSeed(readFileSync(file, "utf8"));
    expect(seed).toBeInstanceOf(Uint8Array);
    const made = keyOf(seed as Uint8Array);
    expect(r.out).toBe(
      `Made a signing key. Its seed is in ${file} (mode 0600): keep it secret, never commit it.\nkey id ${made.id}\npublic ${Buffer.from(made.public).toString("hex")}\n`,
    );
    // The seed the file holds is in no output.
    expect(r.out + r.err).not.toContain(readFileSync(file, "utf8").trim());
    // And sign.ts takes it as it is.
    expect(run(SIGN, ["key", "--seed-stdin"], { stdin: readFileSync(file, "utf8") }).out).toContain(
      `key id ${made.id}`,
    );
  });

  test("--kind says where each half goes; the key is the same kind of key", () => {
    for (const kind of ["prerelease", "stable-primary", "stable-spare"]) {
      const file = join(dir, `kind-${kind}.seed`);
      const r = run(KEYGEN, ["--kind", kind, file]);
      expect(r.code).toBe(0);
      const made = keyOf(parseSeed(readFileSync(file, "utf8")) as Uint8Array);
      expect(r.out).toContain(
        `key id ${made.id}\npublic ${Buffer.from(made.public).toString("hex")}\n`,
      );
      expect(r.out).toContain(
        {
          prerelease: "PRERELEASE_SIGNING_KEY",
          "stable-primary": "STABLE_SIGNING_KEY",
          "stable-spare": "goes into NO secret",
        }[kind]!,
      );
    }
    expect(run(KEYGEN, ["--kind", "nightly", join(dir, "n.seed")]).code).toBe(2);
    expect(run(KEYGEN, ["--kind"]).code).toBe(2);
    expect(existsSync(join(dir, "n.seed"))).toBe(false);
  });

  test("never over an existing file", () => {
    const file = join(dir, "taken.seed");
    writeFileSync(file, "keep me\n");
    const r = run(KEYGEN, [file]);
    expect(r).toMatchObject({ code: 1 });
    expect(r.err).toBe(`${file} exists: a key is never written over another (choose a new file)\n`);
    expect(readFileSync(file, "utf8")).toBe("keep me\n");
  });

  test("never inside a repository: this one, or any other", () => {
    const file = join(REPO_ROOT, "scripts/release/never.seed");
    const r = run(KEYGEN, [file]);
    expect(r.code).toBe(1);
    expect(r.err).toBe(
      `${file} is inside a git repository: a seed is kept outside every repository, never committed\n`,
    );
    expect(existsSync(file)).toBe(false);
    expect(insideRepo(join(REPO_ROOT, "x"))).toBe(true);
    expect(insideRepo(join(REPO_ROOT, "..", "elsewhere", "x"))).toBe(false);
    expect(insideRepo(join(dir, "x"))).toBe(false);
    // Another repository, and a folder in it that does not exist yet.
    const other = join(dir, "other-repo");
    Bun.spawnSync(["git", "init", "-q", other]);
    for (const f of [join(other, "k.seed"), join(other, "deep", "er", "k.seed")]) {
      expect(insideWorkTree(f)).toBe(true);
      expect(run(KEYGEN, [f]).code).toBe(1);
      expect(existsSync(f)).toBe(false);
    }
    expect(insideWorkTree(join(dir, "k.seed"))).toBe(false);
  });

  test("the repository ignores seed files", () => {
    const p = Bun.spawnSync(["git", "-C", REPO_ROOT, "check-ignore", "-q", "somewhere/key.seed"]);
    expect(p.exitCode).toBe(0);
  });

  test("a seed as an argument is refused", () => {
    expect(run(KEYGEN, []).code).toBe(2);
    expect(run(KEYGEN, ["a", "b"]).code).toBe(2);
  });
});

describe("the seed never appears in any output", () => {
  test("in no form, in nothing the tools said or wrote", () => {
    // Runs last (bun runs a file's tests in order): every run above is in `said`.
    expect(said.length).toBeGreaterThan(20);
    const seed = Buffer.from(seedHex, "hex");
    const forms = [
      seedHex,
      seedHex.toUpperCase(),
      seed.toString("base64"),
      seed.toString("base64url"),
      seedHex.slice(0, 16),
      seedHex.slice(-16),
    ];
    const all = said.join("\n");
    for (const f of forms) expect(all).not.toContain(f);
    // Nor in the files sign.ts wrote (signatures and manifests).
    for (const f of ["release.json.sig", "x.sig", "shrimp.bin.manifest", "new.manifest"]) {
      const bytes = readFileSync(join(dir, f));
      expect(bytes.includes(seed)).toBe(false);
      expect(bytes.toString("latin1")).not.toContain(seedHex);
    }
  });
});
