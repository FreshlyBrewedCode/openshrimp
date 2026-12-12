import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeManifest } from "@openshrimp/protocol";
import { encryptedFileStore } from "../secrets/file.ts";
import { MemorySecretStore } from "../secrets/memory.ts";
import type { SecretStore } from "../secrets/store.ts";
import { firmwareCommand, type FirmwareOptions } from "./cli-firmware.ts";
import { FIRMWARE_KEY_SECRET, firmwareKey } from "./firmware-key.ts";
import { buildTestImage } from "./image.ts";

// `openshrimp firmware key|sign|verify`, in process: the secret store is the encrypted file in
// temp dirs (or memory), never the machine's.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-fw-"));
  dirs.push(d);
  return d;
};

function cli(store: SecretStore) {
  const out: string[] = [];
  const run = (action: string, args: string[], o: Partial<FirmwareOptions> = {}) =>
    firmwareCommand(action, args, {
      openStore: async () => store,
      defaultVersion: "0.0.0-dev",
      say: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
      ...o,
    });
  return { out, run };
}

describe("the hub's firmware key", () => {
  test("made on --create (or first use) in the encrypted file, kept, never printed", async () => {
    const root = tempDir();
    const dirsFor = { configDir: join(root, "config"), stateDir: join(root, "state"), env: {} };
    const store = encryptedFileStore(dirsFor);
    const { out, run } = cli(store);
    expect(await run("key", [])).toBe(0);
    expect(out.at(-1)).toContain("This hub has no firmware key yet");
    expect(await store.list()).toEqual([]);
    expect(await run("key", [], { create: true })).toBe(0);
    expect(out.at(-1)).toStartWith("Made this hub's firmware key (key id ");
    const seed = (await store.get(FIRMWARE_KEY_SECRET))!;
    expect(seed).toHaveLength(43);
    // A second store over the same files: the same key, not a new one.
    const again = cli(encryptedFileStore(dirsFor));
    expect(await again.run("key", [], { create: true })).toBe(0);
    const id = /key id ([0-9a-f]{16})/.exec(out.at(-1)!)![1];
    expect(again.out.at(-1)).toContain(`This hub's firmware key: key id ${id}, public key `);
    for (const line of [...out, ...again.out]) expect(line).not.toContain(seed);
  });

  test("two first uses at once make one key (made under a lock, read again inside it)", async () => {
    const store = new MemorySecretStore();
    const lock = join(tempDir(), "state", "firmware-key.lock");
    const got = await Promise.all([1, 2, 3].map(() => firmwareKey(store, { create: true, lock })));
    expect(new Set(got.map((g) => g!.key.id)).size).toBe(1);
    expect(got.filter((g) => g!.created)).toHaveLength(1);
    expect(existsSync(lock)).toBe(false);
    // Without the lock the same race makes three keys, each overwriting the last: the reason.
    const bare = new MemorySecretStore();
    const raced = await Promise.all([1, 2].map(() => firmwareKey(bare, { create: true })));
    expect(raced.every((g) => g!.created)).toBe(true);
  });

  test("a lock left by a process that died is taken over", async () => {
    const lock = join(tempDir(), "firmware-key.lock");
    writeFileSync(lock, "");
    const old = new Date(Date.now() - 120_000);
    utimesSync(lock, old, old);
    const got = await firmwareKey(new MemorySecretStore(), { create: true, lock });
    expect(got!.created).toBe(true);
  });

  test("a secret under its name that is not a key is an error, not replaced", async () => {
    const store = new MemorySecretStore();
    await store.set(FIRMWARE_KEY_SECRET, "not-a-key");
    await expect(firmwareKey(store, { create: true })).rejects.toThrow("not a 32-byte key");
    expect(await store.get(FIRMWARE_KEY_SECRET)).toBe("not-a-key");
  });
});

describe("firmware sign and verify", () => {
  test("sign writes <image>.manifest with the hub's key; verify says good", async () => {
    const dir = tempDir();
    const file = join(dir, "shrimp.bin");
    writeFileSync(file, buildTestImage({ body: new Uint8Array(3000).fill(3) }));
    const store = new MemorySecretStore();
    const { out, run } = cli(store);
    expect(await run("sign", [file], { order: "4", minOrder: "1" })).toBe(0);
    expect(out[0]).toStartWith("Made this hub's firmware key");
    expect(out).toContain(`Signed: ${file}.manifest`);
    const m = decodeManifest(new Uint8Array(readFileSync(`${file}.manifest`)))!;
    expect(m).toMatchObject({
      version: "0.0.0-dev",
      order: 4,
      floor: 0,
      minOrder: 1,
      protocol: 3,
      board: "c6-amoled-2.16",
      layout: "ota-7m-v1",
    });
    expect(out.at(-1)).toContain("order 4, no floor (a build), replaces order 1 and later");
    expect(await run("verify", [file, `${file}.manifest`])).toBe(0);
    expect(out.at(-1)).toContain("good. 0.0.0-dev · firmware ");
    expect(out.at(-1)).toContain("signed by this hub's firmware key");
  });

  test("defaults: the hub's version, order 0, no floor; --release and --out", async () => {
    const dir = tempDir();
    const file = join(dir, "shrimp.bin");
    writeFileSync(file, buildTestImage());
    const { run } = cli(new MemorySecretStore());
    expect(await run("sign", [file], { release: "0.3.0", out: join(dir, "m") })).toBe(0);
    expect(existsSync(`${file}.manifest`)).toBe(false);
    const m = decodeManifest(new Uint8Array(readFileSync(join(dir, "m"))))!;
    expect(m).toMatchObject({ version: "0.3.0", order: 0, floor: 0, minOrder: 0 });
  });

  test("refused in words: a bad number, any floor (only a release has one), not an image", async () => {
    const dir = tempDir();
    const file = join(dir, "shrimp.bin");
    writeFileSync(file, buildTestImage());
    const { out, run } = cli(new MemorySecretStore());
    expect(await run("sign", [file], { order: "-1" })).toBe(1);
    expect(out.at(-1)).toBe("ERR --order is a whole number from 0 to 4294967295");
    // A build that could raise a shrimp's floor (a typo, a test) could lock every release out.
    expect(await run("sign", [file], { order: "4294967295", floor: "4294967295" })).toBe(1);
    expect(out.at(-1)).toContain("has no floor: only a release raises a shrimp's floor");
    expect(existsSync(`${file}.manifest`)).toBe(false);
    writeFileSync(join(dir, "app.elf"), new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1]));
    expect(await run("sign", [join(dir, "app.elf")])).toBe(1);
    expect(out.at(-1)).toContain("espflash save-image");
    expect(await run("sign", [join(dir, "missing.bin")])).toBe(1);
    expect(out.at(-1)).toContain("no such file");
  });

  test("verify: another image, a changed byte, another hub's key", async () => {
    const dir = tempDir();
    const file = join(dir, "shrimp.bin");
    const other = join(dir, "other.bin");
    writeFileSync(file, buildTestImage({ body: new Uint8Array(10).fill(1) }));
    writeFileSync(other, buildTestImage({ body: new Uint8Array(10).fill(2) }));
    const store = new MemorySecretStore();
    const { out, run } = cli(store);
    expect(await run("sign", [file])).toBe(0);
    expect(await run("verify", [other, `${file}.manifest`])).toBe(1);
    expect(out.at(-1)).toContain("for another image");
    const bytes = new Uint8Array(readFileSync(`${file}.manifest`));
    bytes[80] = bytes[80]! ^ 1;
    writeFileSync(join(dir, "changed"), bytes);
    expect(await run("verify", [file, join(dir, "changed")])).toBe(1);
    expect(out.at(-1)).toContain("does not verify");
    // Another hub (another store) does not know this hub's key.
    const elsewhere = cli(new MemorySecretStore());
    expect(await elsewhere.run("verify", [file, `${file}.manifest`])).toBe(1);
    expect(elsewhere.out.at(-1)).toContain("neither a release key nor this hub's");
    expect(await run("verify", [file])).toBeNull(); // the manifest is a positional: usage
  });
});
