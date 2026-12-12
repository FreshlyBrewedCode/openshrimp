import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore } from "./devices.ts";
import { serve, type ServeOptions, type Serving } from "./server.ts";
import { deviceKey, ReferenceDevice } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// The sign-in and the LAN listener for real: Bun.serve, real WebSockets, the device store in a
// temp config dir. The "LAN" listener binds 127.0.0.1 on a port of its own (port 0) here: the
// hub never listens on a real network address in tests.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function start(opts: Partial<ServeOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-lan-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const tokens = new TokenStore(dir);
  const devices = new DeviceStore(dir);
  const lines: string[] = [];
  const serving: Serving = serve({
    dev: true,
    port: 0,
    tokens,
    devices,
    log: (l) => lines.push(l),
    version: "test",
    lan: { hostname: "127.0.0.1", port: 0 },
    signInFailDelayMs: 20,
    ...opts,
  });
  cleanups.push(() => serving.stop());
  const { token } = tokens.create("test");
  return { serving, devices, dir, lines, token, lanUrl: serving.lanUrl! };
}

async function connect(...args: Parameters<typeof ReferenceDevice.connect>) {
  const r = await ReferenceDevice.connect(...args);
  cleanups.push(() => r.device.close());
  return r;
}

const desk = deviceKey();

describe("the LAN listener", () => {
  test("only /device exists there: MCP, the API, health and the lab get an empty 404", async () => {
    const { lanUrl, token, serving } = start();
    const http = lanUrl.replace(/^ws/, "http").replace(/\/device$/, "");
    expect(http).not.toBe(serving.url);
    const auth = { Authorization: `Bearer ${token}` };
    for (const [method, path] of [
      ["GET", "/health"],
      ["GET", "/"],
      ["GET", "/index.html"],
      ["POST", "/mcp"],
      ["PUT", "/api/agents/x"],
      ["GET", "/device"], // no upgrade
      ["POST", "/device"],
    ] as const) {
      const r = await fetch(`${http}${path}`, {
        method,
        headers: auth,
        body: method === "GET" ? undefined : "{}",
      });
      expect([path, r.status]).toEqual([path, 404]);
      expect(await r.text()).toBe("");
    }
    // The same token works on loopback, so the 404 above is the listener, not the token.
    const health = await fetch(`${serving.url}/health`);
    expect(health.status).toBe(200);
  });

  test("a paired device signs in; the store notes when it was last seen", async () => {
    const { lanUrl, devices, lines, serving } = start();
    devices.add("desk", desk.key);
    const { verdict, device } = await connect(lanUrl, desk);
    expect(verdict).toMatchObject({ t: "welcome" });
    expect(await device.until((m) => m.t === "scene")).toMatchObject({ t: "scene" });
    expect(serving.hub.connectedDevices()).toEqual([
      expect.objectContaining({ name: "desk", via: "lan" }),
    ]);
    expect(devices.list()[0]!.lastSeen).not.toBeNull();
    expect(lines.some((l) => l.includes(`device desk (${desk.fingerprint}) connected`))).toBe(true);
    expect(lines.some((l) => l.includes("not encrypted"))).toBe(true);
  });

  test("an unknown key, a bad signature, a replay and an unsigned hello are refused", async () => {
    const { lanUrl, devices, lines } = start();
    devices.add("desk", desk.key);
    const stranger = deviceKey();
    const unknown = await connect(lanUrl, stranger);
    expect(unknown.verdict).toEqual({
      t: "error",
      code: "not-paired",
      message: `not paired: key ${stranger.fingerprint}`,
      fatal: true,
    });
    const forged = await connect(lanUrl, desk, {
      tamper: (h) => ({ ...h, sig: h.sig!.replace(/^./, (c) => (c === "A" ? "B" : "A")) }),
    });
    expect(forged.verdict).toMatchObject({ code: "sign-in", message: "bad signature" });
    // Record a good hello and send it again on a new connection.
    let recorded: unknown;
    const good = await connect(lanUrl, desk, { tamper: (h) => (recorded = h) as typeof h });
    // #147: the welcome names the device as the hub knows it (its corner of the control centre).
    expect(good.verdict).toMatchObject({ t: "welcome", name: "desk" });
    const ws = new WebSocket(lanUrl);
    const replay = await new Promise<string[]>((resolve) => {
      const got: string[] = [];
      ws.onmessage = (e) => {
        got.push(String(e.data));
        if (got.length === 1) ws.send(JSON.stringify(recorded));
      };
      ws.onclose = () => resolve(got);
    });
    expect(JSON.parse(replay.at(-1)!)).toMatchObject({ code: "sign-in", fatal: true });
    const unsigned = await connect(lanUrl, null);
    expect(unsigned.verdict).toMatchObject({ code: "sign-in", fatal: true });
    for (const r of [unknown, forged, unsigned]) {
      await r.device.until(() => false, 1000).catch(() => null);
      expect(r.device.closed).toBe(true);
    }
    const log = lines.join("\n");
    expect(log).toContain("sign-in refused (LAN");
    expect(log).not.toContain(desk.key);
    expect(log).not.toContain(stranger.key);
  });

  test("a browser (Origin header) is refused before any sign-in", async () => {
    const { lanUrl, devices } = start();
    devices.add("desk", desk.key);
    const { verdict, device } = await connect(lanUrl, desk, {
      headers: { Origin: "http://192.0.2.50" },
    });
    expect(verdict).toBeNull();
    expect(device.closed).toBe(true);
  });

  test("--lan-allow-unsigned lets an unsigned device in, with a warning", async () => {
    const { lanUrl, lines } = start({ lanAllowUnsigned: true });
    expect(lines.some((l) => l.includes("WARNING: --lan-allow-unsigned"))).toBe(true);
    const { verdict } = await connect(lanUrl, null);
    expect(verdict).toMatchObject({ t: "welcome" });
  });

  test("removing a device closes its live connection", async () => {
    const { lanUrl, devices } = start();
    devices.add("desk", desk.key);
    const { verdict, device } = await connect(lanUrl, desk);
    expect(verdict).toMatchObject({ t: "welcome" });
    devices.remove("desk");
    expect(await device.until((m) => m.t === "error", 4000)).toMatchObject({
      code: "not-paired",
    });
    await device.until(() => false, 2000).catch(() => null);
    expect(device.closed).toBe(true);
  });

  test("by default it shares the hub's port (on another address)", async () => {
    if (process.platform !== "linux") return; // 127.0.0.2 is a loopback alias on Linux only
    const { serving } = start({ lan: { hostname: "127.0.0.2" } });
    expect(serving.lanUrl).toBe(`ws://127.0.0.2:${serving.port}/device`);
    const { verdict } = await connect(serving.lanUrl!, null);
    expect(verdict).toMatchObject({ code: "sign-in" });
  });

  test("a wildcard address can't take the loopback listener's port", () => {
    expect(() => start({ lan: { hostname: "0.0.0.0" } })).toThrow(/port of its own/);
  });
});

describe("loopback", () => {
  test("the unsigned simulator still gets in; a signed device is checked there too", async () => {
    const { serving, devices } = start({ lan: null });
    expect(serving.lanUrl).toBeNull();
    const url = `${serving.url.replace(/^http/, "ws")}/device`;
    expect((await connect(url, null)).verdict).toMatchObject({ t: "welcome" });
    expect((await connect(url, desk)).verdict).toMatchObject({ code: "not-paired" });
    devices.add("desk", desk.key);
    expect((await connect(url, desk)).verdict).toMatchObject({ t: "welcome" });
  });
});

describe("the device store", () => {
  test("devices.json: 0600, keys only, unique names and keys; hub.json keeps the hub id", () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-devices-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DeviceStore(dir);
    const d = store.add("desk", desk.key, new Date("2026-12-07T09:00:00Z"));
    expect(d).toEqual({
      name: "desk",
      key: desk.key,
      fingerprint: desk.fingerprint,
      added: "2026-12-07T09:00:00.000Z",
      lastSeen: null,
    });
    expect(JSON.parse(readFileSync(store.file, "utf8")).devices[0]).not.toHaveProperty("lastSeen");
    expect(statSync(store.file).mode & 0o777).toBe(0o600);
    expect(() => store.add("desk", deviceKey().key)).toThrow(/exists/);
    expect(() => store.add("other", desk.key)).toThrow(/already paired as "desk"/);
    expect(() => store.add("bad name", deviceKey().key)).toThrow(/device name/);
    expect(() => store.add("x", "AAAA")).toThrow(/32 bytes/);
    // An all-zero key (a firmware printing an empty buffer) is a small-order point: refused.
    expect(() => store.add("x", "A".repeat(43))).toThrow(/small-order/);
    expect(store.lookup(desk.key)).toMatchObject({ name: "desk" });
    store.seen(desk.key, Date.UTC(2026, 11, 7, 10));
    expect(store.list()[0]!.lastSeen).toBe("2026-12-07T10:00:00.000Z");
    const id = store.hubId;
    expect(id.length).toBe(16);
    expect(new DeviceStore(dir).hubId).toEqual(id);
    expect(statSync(join(dir, "hub.json")).mode & 0o777).toBe(0o600);
    expect(store.remove("desk")).toMatchObject({ name: "desk" });
    expect(store.remove("desk")).toBeNull();
    expect(store.lookup(desk.key)).toBeNull();
    expect(JSON.parse(readFileSync(store.file, "utf8"))).toEqual({ version: 1, devices: [] });
  });
});
