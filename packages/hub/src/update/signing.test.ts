import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySecretStore } from "../secrets/memory.ts";
import { firmwareCommand } from "./cli-firmware.ts";
import { buildTestImage } from "./image.ts";
import { OWNER_KEY_SECRET } from "./signing.ts";

// `openshrimp firmware key|sign|verify` (spike #155): the owner's key in the secret store, a
// signed manifest next to the image, and every way a manifest is turned away.

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-fw-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = new MemorySecretStore();
  const lines: string[] = [];
  const run = (action: string, args: string[], extra: Record<string, unknown> = {}) =>
    firmwareCommand(action, args, {
      openStore: async () => store,
      say: (l) => lines.push(l),
      err: (l) => lines.push(`ERR ${l}`),
      ...extra,
    });
  const image = join(dir, "b.bin");
  writeFileSync(image, buildTestImage({ version: "0.1.1+bbbbbbb", body: new Uint8Array(9000) }));
  return { dir, store, lines, run, image };
}

describe("openshrimp firmware", () => {
  test("key --create makes the owner's key once, in the secret store; key shows it", async () => {
    const { run, lines, store } = setup();
    expect(await run("key", [])).toBe(1);
    expect(await run("key", [], { create: true })).toBe(0);
    const first = lines.at(-2);
    expect(first).toMatch(/^Owner key [0-9a-f]{16}: [0-9a-f]{64}$/);
    expect(await store.list()).toEqual([OWNER_KEY_SECRET]);
    expect(await run("key", [], { create: true })).toBe(0);
    expect(lines.at(-2)).toBe(first!);
  });

  test("sign writes <image>.manifest; verify checks it against the image and the keys", async () => {
    const { run, lines, image } = setup();
    await run("key", [], { create: true });
    expect(await run("sign", [image], { epoch: "3", replaces: "0.1.0" })).toBe(0);
    expect(readFileSync(`${image}.manifest`).length).toBe(256);
    expect(await run("verify", [image])).toBe(0);
    expect(lines.at(-1)).toContain("epoch 3), signed by the owner key");
    // Another image under the same manifest.
    writeFileSync(image, buildTestImage({ version: "0.1.1+bbbbbbb", body: new Uint8Array(9001) }));
    expect(await run("verify", [image])).toBe(1);
    expect(lines.at(-1)).toContain("another image");
  });

  test("a changed byte, or a key the hub does not know, fails verify", async () => {
    const { run, lines, image, dir } = setup();
    await run("key", [], { create: true });
    await run("sign", [image]);
    const m = readFileSync(`${image}.manifest`);
    m[200] = m[200]! ^ 1;
    writeFileSync(`${image}.manifest`, m);
    expect(await run("verify", [image])).toBe(1);
    // Signed with an offline key the hub does not know (the vectors' made-up release key):
    // refused, unless its public half is named.
    const release = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../../crates/shrimp-manifest/tests/vectors.json"),
        "utf8",
      ),
    ).release;
    const keyFile = join(dir, "release.key");
    writeFileSync(keyFile, release.seed);
    await run("sign", [image], { keyFile });
    expect(await run("verify", [image])).toBe(1);
    expect(lines.at(-1)).toContain("not by a key this hub knows");
    const pub = release.public;
    expect(await run("verify", [image], { keys: [pub] })).toBe(0);
  });
});

describe("the CLI's arguments", () => {
  test("device update takes --key, --manifest, --unsigned and --allow-downgrade as options", async () => {
    const { spawnSync } = await import("node:child_process");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-cli-"));
    try {
      const r = spawnSync(
        "bun",
        [
          join(import.meta.dir, "../cli.ts"),
          "device",
          "update",
          "desk",
          join(dir, "missing.bin"),
          "--key",
          "ab".repeat(32),
          "--manifest",
          join(dir, "m"),
          "--unsigned",
          "--allow-downgrade",
          "--port",
          "7976",
        ],
        {
          env: {
            ...process.env,
            OPENSHRIMP_CONFIG_DIR: join(dir, "c"),
            OPENSHRIMP_DATA_DIR: join(dir, "d"),
            OPENSHRIMP_STATE_DIR: join(dir, "s"),
          },
          encoding: "utf8",
        },
      );
      // Parsed as the update command (it then finds no file), not the usage.
      expect(r.stderr).toContain("no such file");
      expect(r.stderr).not.toContain("usage:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
