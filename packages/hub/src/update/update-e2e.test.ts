import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeImageChunk,
  decodeManifest,
  fromBase64url,
  type HubMessage,
  type UpdateOffer,
} from "@openshrimp/protocol";
import { MemorySecretStore } from "../secrets/memory.ts";
import { DeviceStore } from "../devices.ts";
import { loadLinkKey } from "../link-key.ts";
import { serve } from "../server.ts";
import { deviceKey, SecureDevice, type DeviceKey } from "../test-kit.ts";
import { TokenStore } from "../tokens.ts";
import { updateCommand } from "./cli-update.ts";
import { buildTestImage } from "./image.ts";
import { keyFromText, manifestFor, ownerKey, signManifest } from "./signing.ts";
import { checkImage } from "./image.ts";

// `openshrimp device update` end to end (spike #155): the CLI hands the image to a real hub over
// loopback with the local key; the hub offers it to a paired device on the encrypted link
// (Bun.serve, real WebSockets, the WebAssembly link on both ends); a fake board pulls the chunks,
// drops off once and resumes, checks the SHA-256, restarts and reports. Ports are 0: nothing real.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function start() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-ota-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const devices = new DeviceStore(dir);
  const lines: string[] = [];
  const secrets = new MemorySecretStore();
  const serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(dir),
    devices,
    linkKey: loadLinkKey(dir),
    dataDir: join(dir, "data"),
    log: (l) => lines.push(l),
    version: "test",
    lan: { hostname: "127.0.0.1", port: 0 },
    signInFailDelayMs: 20,
    secrets,
  });
  cleanups.push(() => serving.stop());
  const openStore = async () => secrets;
  return {
    serving,
    devices,
    dir,
    lines,
    secrets,
    openStore,
    hubKey: serving.linkKey.public,
    url: serving.lanUrl!,
  };
}

/**
 * The board's side as the firmware does it: on `update`, pull from what it has; write each chunk
 * at its offset; pull again every half window; at the end check the hash, say verifying, done.
 * What it has survives a dropped link (the same boot), not a restart.
 */
class FakeBoard {
  have = 0;
  image: Uint8Array | null = null;
  offer: UpdateOffer | null = null;
  device: SecureDevice | null = null;
  /** Drop the link once after this many bytes (a Wi-Fi drop). */
  dropAt: number | null = null;
  done = false;
  constructor(
    readonly key: DeviceKey,
    readonly hubKey: Uint8Array,
    readonly url: string,
  ) {}

  async boot(firmware: string, onWelcome?: (d: SecureDevice) => void) {
    const r = await SecureDevice.connect(this.url, this.hubKey, this.key, { extra: { firmware } });
    cleanups.push(() => r.device.close());
    expect(r.verdict?.t).toBe("welcome");
    this.device = r.device;
    r.device.onBinary = (bytes) => this.chunk(bytes);
    onWelcome?.(r.device);
    void this.watch(r.device);
  }

  private async watch(d: SecureDevice) {
    let seen = 0;
    while (!d.closed) {
      const m = await d.until((x: HubMessage) => x.t === "update", 10_000).catch(() => null);
      const offers = d.messages.filter((x) => x.t === "update") as UpdateOffer[];
      for (const o of offers.slice(seen)) this.onOffer(o);
      seen = offers.length;
      if (!m) return;
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  size = 0;
  sha256 = "";

  private onOffer(o: UpdateOffer) {
    if (this.offer?.id !== o.id || !this.image) {
      // The real board checks the signature against its keys first (shrimp_core::update).
      const m = decodeManifest(fromBase64url(o.manifest)!)!;
      this.offer = o;
      this.size = m.size;
      this.sha256 = Buffer.from(m.sha256).toString("hex");
      this.image = new Uint8Array(m.size);
      this.have = 0;
    }
    this.pull();
  }

  private pull() {
    this.device!.send({
      t: "update-state",
      id: this.offer!.id,
      state: "pull",
      offset: this.have,
      credit: 8,
    });
  }

  private chunk(bytes: Uint8Array) {
    const c = decodeImageChunk(bytes);
    if (!c || !this.offer || c.id !== this.offer.id || c.offset !== this.have) return;
    this.image!.set(c.data, c.offset);
    this.have += c.data.length;
    if (this.have === this.size) {
      const sha = createHash("sha256").update(this.image!).digest("hex");
      this.device!.send({ t: "update-state", id: this.offer.id, state: "verifying" });
      if (sha === this.sha256) {
        this.device!.send({ t: "update-state", id: this.offer.id, state: "done" });
        this.done = true;
        void this.device!.close();
      } else
        this.device!.send({
          t: "update-state",
          id: this.offer.id,
          state: "failed",
          reason: "hash",
        });
      return;
    }
    if (this.dropAt !== null && this.have >= this.dropAt) {
      this.dropAt = null;
      void this.device!.close().then(() => this.boot(this.firmwareNow));
      return;
    }
    if ((this.have / this.offer.chunk) % 4 === 0) this.pull();
  }

  firmwareNow = "0.1.0+aaaaaaa";
}

describe("openshrimp device update, end to end", () => {
  test("offered, pulled, dropped and resumed, verified, restarted, proven", async () => {
    const { serving, devices, dir, hubKey, url, lines, secrets, openStore } = start();
    await ownerKey(secrets, true);
    const desk = deviceKey();
    devices.add("desk", desk.key);
    const board = new FakeBoard(desk, hubKey, url);
    board.dropAt = 40 * 4096;
    await board.boot("0.1.0+aaaaaaa");

    const img = buildTestImage({
      version: "0.1.1+bbbbbbb",
      body: new Uint8Array(100 * 4096 + 777).map((_, i) => i % 251),
    });
    const file = join(dir, "b.bin");
    writeFileSync(file, img);
    const out: string[] = [];
    const cli = updateCommand({
      port: serving.port,
      dataDir: join(dir, "data"),
      name: "desk",
      file,
      out: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
      pollMs: 200,
      openStore,
    });
    // The board restarts into the new image once it has it, and proves itself.
    for (let i = 0; i < 200 && !board.done; i++) await new Promise((r) => setTimeout(r, 25));
    expect(board.done).toBe(true);
    expect(createHash("sha256").update(board.image!).digest("hex")).toBe(
      createHash("sha256").update(img).digest("hex"),
    );
    await board.boot("0.1.1+bbbbbbb", (d) =>
      d.send({ t: "update-state", state: "proven", firmware: "0.1.1+bbbbbbb" }),
    );
    expect(await cli).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Updating desk from 0.1.0+aaaaaaa to 0.1.1+bbbbbbb");
    expect(text).toContain("signed by the owner key");
    expect(text).toContain("went away at");
    expect(text).toContain("Resuming at");
    expect(text).toContain("Done: desk runs 0.1.1+bbbbbbb");
    expect(lines.some((l) => l.includes("proven"))).toBe(true);
  });

  test("an image the hub refuses never reaches the device", async () => {
    const { serving, devices, dir, hubKey, url, secrets, openStore } = start();
    await ownerKey(secrets, true);
    const desk = deviceKey();
    devices.add("desk", desk.key);
    const board = new FakeBoard(desk, hubKey, url);
    await board.boot("0.1.0+aaaaaaa");
    const file = join(dir, "old.bin");
    writeFileSync(file, buildTestImage({ version: "0.0.9+0000000" }));
    const out: string[] = [];
    const code = await updateCommand({
      port: serving.port,
      dataDir: join(dir, "data"),
      name: "desk",
      file,
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      openStore,
    });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("--allow-downgrade");
    expect(board.offer).toBeNull();
  });

  test("a manifest by a key the hub does not know, or none and no owner key, is never offered", async () => {
    const { serving, devices, dir, hubKey, url, openStore } = start();
    const desk = deviceKey();
    devices.add("desk", desk.key);
    const board = new FakeBoard(desk, hubKey, url);
    await board.boot("0.1.0+aaaaaaa");
    const bytes = buildTestImage({ version: "0.1.1+bbbbbbb" });
    const file = join(dir, "b.bin");
    writeFileSync(file, bytes);
    const run = async (extra: { manifest?: string; unsigned?: boolean } = {}) => {
      const out: string[] = [];
      const code = await updateCommand({
        port: serving.port,
        dataDir: join(dir, "data"),
        name: "desk",
        file,
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        noWait: true,
        openStore,
        ...extra,
      });
      return { code, text: out.join("\n") };
    };
    // No owner key yet, no manifest: says how to make one.
    expect(await run()).toMatchObject({
      code: 1,
      text: expect.stringContaining("firmware key --create"),
    });
    // Signed by a stranger's key.
    const img = checkImage(bytes);
    if (!img.ok) throw new Error(img.error);
    const stranger = signManifest(manifestFor(img.image), keyFromText("66".repeat(32)));
    writeFileSync(join(dir, "b.bin.manifest"), stranger);
    expect(await run()).toMatchObject({
      code: 1,
      text: expect.stringContaining("not by a key this hub knows"),
    });
    expect(board.offer).toBeNull();
    // Unsigned on purpose: offered (the device decides: developer mode only).
    rmSync(join(dir, "b.bin.manifest"));
    expect(await run({ unsigned: true })).toMatchObject({
      code: 0,
      text: expect.stringContaining("unsigned"),
    });
  });

  test("the API wants the local key, from this machine", async () => {
    const { serving } = start();
    const r = await fetch(`http://127.0.0.1:${serving.port}/api/device-update?device=desk`, {
      method: "POST",
      body: new Uint8Array(10),
    });
    expect(r.status).toBe(403);
  });
});
