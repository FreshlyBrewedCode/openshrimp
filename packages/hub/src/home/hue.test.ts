import { afterEach, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionCommand } from "../connections/cli.ts";
import { Connections } from "../connections/proxy.ts";
import { readConnections, updateConnections } from "../connections/store.ts";
import { MemorySecretStore, type SecretStore } from "../secrets/index.ts";
import { HUE_PROVIDER, hueAdapter, parseAddress, parseAnswer } from "./hue.ts";
import { HomeUpstream } from "./plugin.ts";

// A bridge made here answers over real TLS on loopback. With HUESIM=<the huesim program> the last
// test runs the same steps against that simulator (docs/agents/home.md). Never a real bridge.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const BRIDGE = "001788fffe000001";
const KEY = "test-key-0123456789-abcdefghij";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [DESK, HALL, PORCH] = [id(1), id(2), id(3)];
const [MOTION, WARMTH, LEVEL, CONTACT] = [id(11), id(12), id(13), id(14)];
const [HALLWAY, BALCONY] = [id(21), id(22)];

/** A self-signed P-256 certificate for `cn`, as a bridge makes its own. */
function certificate(cn: string) {
  const der = (tag: number, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    const n = body.length;
    const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
    return Buffer.concat([Buffer.from([tag, ...len]), body]);
  };
  const seq = (...p: Buffer[]) => der(0x30, ...p);
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecdsaSha256 = seq(Buffer.from("06082a8648ce3d040302", "hex"));
  const oidCn = Buffer.from("0603550403", "hex");
  const name = seq(der(0x31, seq(oidCn, der(0x0c, Buffer.from(cn)))));
  const time = (s: string) => der(0x17, Buffer.from(s));
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    ecdsaSha256,
    name,
    seq(time("200101000000Z"), time("491231000000Z")),
    name,
    publicKey.export({ type: "spki", format: "der" }),
  );
  const signature = sign("sha256", tbs, privateKey);
  const raw = seq(tbs, ecdsaSha256, der(0x03, Buffer.from([0]), signature));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${raw.toString("base64")}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    fingerprint: createHash("sha256")
      .update(raw)
      .digest("hex")
      .toUpperCase()
      .match(/../g)!
      .join(":"),
  };
}

type Answer = (path: string, req: Request) => Response | Promise<Response> | undefined;

class FakeBridge {
  tls = certificate(BRIDGE);
  /** Tries to pair before the button counts as pressed. */
  early = 1;
  /** Devices without power. */
  unreachable = new Set<string>();
  /** Takes over an answer; undefined: the usual one. */
  instead: Answer = () => undefined;
  /** Each request: method, path and the key it carried. */
  seen: { line: string; key: string | null; body: unknown }[] = [];
  lights = [
    this.light(DESK, "Desk", 40.4),
    this.light(HALL, "Hall", 0.2),
    this.light(PORCH, "Porch", null),
  ];
  /** One device with a motion sensor's three resources, and a contact sensor. */
  sensors: Record<string, any>[] = [
    this.sensor(MOTION, "motion", { motion: { motion_report: { motion: true } } }),
    this.sensor(WARMTH, "temperature", {
      temperature: { temperature: 21.5, temperature_valid: true },
    }),
    this.sensor(LEVEL, "light_level", { light: { light_level_report: { light_level: 23980 } } }),
    this.sensor(CONTACT, "contact", { contact_report: { state: "no_contact" } }),
  ];
  private server = this.listen(0);

  private light(lid: string, name: string, brightness: number | null) {
    return {
      id: lid,
      type: "light",
      owner: { rid: `device-${lid}`, rtype: "device" },
      metadata: { name, archetype: "x" },
      on: { on: true },
      ...(brightness === null ? {} : { dimming: { brightness, min_dim_level: 0.2 } }),
    };
  }

  private sensor(sid: string, type: string, state: object) {
    const owner = { rid: type === "contact" ? BALCONY : HALLWAY, rtype: "device" };
    return { id: sid, type, owner, enabled: true, ...state };
  }

  get address() {
    return `127.0.0.1:${this.server.port}`;
  }
  get writes() {
    return this.seen.filter((s) => s.line.startsWith("PUT"));
  }
  stop() {
    return this.server.stop(true);
  }
  /** The same address, another certificate. */
  async replace(tls = certificate(BRIDGE)) {
    const port = this.server.port!;
    await this.stop();
    this.tls = tls;
    this.server = this.listen(port);
  }

  private listen(port: number) {
    const { cert, key } = this.tls;
    return Bun.serve({
      hostname: "127.0.0.1",
      port,
      tls: { cert, key },
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        const text = await req.text();
        const auth = req.headers.get("hue-application-key");
        const body = text ? JSON.parse(text) : null;
        this.seen.push({ line: `${req.method} ${path}`, key: auth, body });
        return (await this.instead(path, req)) ?? this.answer(req.method, path, auth, body);
      },
    });
  }

  private answer(method: string, path: string, auth: string | null, body: any): Response {
    if (path === "/api/0/config")
      return Response.json({ name: "Study bridge", bridgeid: BRIDGE.toUpperCase() });
    if (path === "/api")
      return Response.json(
        this.early-- > 0
          ? [{ error: { type: 101, address: "", description: "link button not pressed" } }]
          : [{ success: { username: KEY } }],
      );
    if (auth !== KEY) return new Response("<html>no</html>", { status: 403 });
    const ok = (data: unknown[]) => Response.json({ errors: [], data });
    const [, kind, lid] = /^\/clip\/v2\/resource\/(\w+)(?:\/(.+))?$/.exec(path) ?? [];
    if (kind === "zigbee_connectivity")
      return ok(
        [...this.lights, ...this.sensors].map((l) => ({
          owner: l.owner,
          status: this.unreachable.has(l.owner.rid) ? "connectivity_issue" : "connected",
        })),
      );
    if (kind === "device")
      return ok([
        { id: HALLWAY, type: "device", metadata: { name: "Hallway sensor", archetype: "x" } },
        { id: BALCONY, type: "device", metadata: { name: "Balcony door", archetype: "x" } },
      ]);
    const sensors = this.sensors.filter((x) => x.type === kind);
    if (sensors.length && method === "GET")
      return ok(lid ? sensors.filter((x) => x.id === lid) : sensors);
    if (kind !== "light") return new Response("", { status: 404 });
    if (!lid) return ok(this.lights);
    const light = this.lights.find((l) => l.id === lid);
    if (!light) return Response.json({ errors: [{ description: "gone" }] }, { status: 404 });
    if (method === "GET") return ok([light]);
    light.on = body.on;
    if (body.dimming) Object.assign(light.dimming!, body.dimming);
    return ok([{ rid: lid, rtype: "light" }]);
  }
}

function setup(o: { secrets?: SecretStore } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "osh-hue-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = o.secrets ?? new MemorySecretStore();
  const dirs = { configDir: join(dir, "config"), dataDir: join(dir, "data") };
  const all: string[] = [];
  const cli = async (action: string, args: string[], more: Record<string, unknown> = {}) => {
    const out: string[] = [];
    const say = (l: string) => void (out.push(l), all.push(l));
    const io = { ...dirs, stateDir: join(dir, "state"), secrets, out: say, err: say };
    const huePair = { waitMs: 2_000, pauseMs: 5 };
    const code = await connectionCommand(action, args, {
      ...io,
      huePair,
      ask: async () => "y",
      ...more,
    });
    return { code, out: out.join("\n") };
  };
  const conn = () => {
    const c = readConnections(dirs.configDir).connections.hue;
    return c?.transport === "home" ? c : undefined;
  };
  /** A running hub's connections: they pick up the CLI's changes. */
  const log: string[] = [];
  const conns = new Connections({
    ...dirs,
    secrets,
    log: (l) => log.push(l),
    home: { [HUE_PROVIDER]: hueAdapter },
  });
  cleanups.push(() => conns.stop());
  const tool = async (title: string) =>
    (await conns.tools("hue", true)).find((t) => t.title === title)?.name;
  const call = async (name: string, args = {}, signal?: AbortSignal) =>
    (await conns.callForApp("hue", name, args, signal)).structuredContent;
  return { dir, ...dirs, secrets, cli, conn, tool, call, log, all };
}

async function linked() {
  const bridge = new FakeBridge();
  cleanups.push(() => bridge.stop());
  const s = setup();
  const r = await s.cli("add", ["hue"], { hue: bridge.address });
  expect(r.code, r.out).toBe(0);
  bridge.seen = [];
  return { bridge, ...s };
}

describe("setting up a bridge", () => {
  test("shows who it is, waits for the button, keeps the key in the secret store only", async () => {
    const bridge = new FakeBridge();
    cleanups.push(() => bridge.stop());
    const s = setup();
    const r = await s.cli("add", ["hue"], { hue: bridge.address });
    expect(r.code).toBe(0);
    expect(r.out).toContain(BRIDGE);
    expect(r.out).toContain(bridge.tls.fingerprint);
    expect(bridge.seen.map((x) => x.line)).toEqual(["GET /api/0/config", "POST /api", "POST /api"]);
    const conn = s.conn()!;
    expect(conn.settings).toEqual({
      address: bridge.address,
      bridge: BRIDGE,
      fingerprint: bridge.tls.fingerprint,
      entities: [],
    });
    expect(conn.secrets).toEqual({ key: `home/hue/${conn.source}` });
    expect(await s.secrets.get(conn.secrets.key!)).toBe(KEY);
    await s.cli("share", ["hue", DESK], { control: true });
    await s.cli("tools", ["hue"]);
    for (const f of readdirSync(s.dir, { recursive: true, encoding: "utf8" })) {
      const path = join(s.dir, f);
      if (statSync(path).isFile()) expect(readFileSync(path, "utf8")).not.toContain(KEY);
    }
    expect(s.all.join("\n")).not.toContain(KEY);

    expect((await s.cli("add", ["hue"], { hue: bridge.address })).out).toContain("already");
    const both = { hue: bridge.address, url: "https://example.com" };
    expect((await s.cli("add", ["other"], both)).code).toBe(1);
  });

  test("nothing is kept without a yes, a button or the bridge's own certificate", async () => {
    const bridge = new FakeBridge();
    cleanups.push(() => bridge.stop());
    const s = setup();
    const add = (more = {}) => s.cli("add", ["hue"], { hue: bridge.address, ...more });
    for (const answer of [null, "", "no"])
      expect((await add({ ask: async () => answer })).code).toBe(1);
    expect(bridge.seen.some((x) => x.line === "POST /api")).toBe(false);

    bridge.early = 1_000;
    const late = await add({ huePair: { waitMs: 30, pauseMs: 5 } });
    expect(late.out).toContain("not pressed in time");

    // Another bridge at that address between the question and the button.
    bridge.seen = [];
    const swapped = await add({ ask: async () => (await bridge.replace(), "y") });
    expect(swapped.out).toContain("another certificate");
    expect(bridge.seen.map((x) => x.line)).toEqual(["GET /api/0/config"]);

    await bridge.replace(certificate("001788fffe000002"));
    expect((await add()).out).toContain("does not name its id");
    expect((await add({ hue: "https://127.0.0.1/x" })).out).toContain("no https://");

    expect(s.conn()).toBeUndefined();
    expect(await s.secrets.list()).toEqual([]);
  });

  test("a key is not left behind when the connection can't be written", async () => {
    const bridge = new FakeBridge();
    cleanups.push(() => bridge.stop());
    const s = setup();
    bridge.instead = (path) => {
      // Somebody else takes the name while this one waits for the button.
      if (path === "/api") void s.cli("add", ["hue"], { homeAssistant: true });
      return undefined;
    };
    bridge.early = 20;
    expect((await s.cli("add", ["hue"], { hue: bridge.address })).out).toContain("already");
    expect(await s.secrets.list()).toEqual([]);
  });

  test("addresses", () => {
    expect(parseAddress("192.0.2.7")).toBe("192.0.2.7");
    expect(parseAddress("bridge.lan:8443")).toBe("bridge.lan:8443");
    expect(parseAddress("[2001:db8::7]:444")).toBe("[2001:db8::7]:444");
    for (const bad of ["", "https://192.0.2.7", "a/b", "u@h", "a b", "h:99999", "h?x", "h\r\nx"])
      expect(parseAddress(bad)).toBeNull();
  });
});

describe("what is shared", () => {
  test("a plug is a switch: power only", async () => {
    const { bridge, cli, tool, call } = await linked();
    bridge.lights[2] = { ...bridge.lights[0]!, id: PORCH };
    bridge.lights[2]!.metadata = { name: "Kettle", archetype: "plug" };
    expect((await cli("entities", ["hue"])).out).toContain(
      `${PORCH}  -        plug         Kettle`,
    );
    await cli("share", ["hue", PORCH], { control: true });
    const set = (await tool("Set Kettle"))!;
    expect(set).toStartWith("switch_");
    expect(await call(set, { on: false })).toEqual({ accepted: true });
    expect(bridge.writes.map((w) => w.body)).toEqual([{ on: { on: false } }]);
    await call(set, { on: true });
    // The bridge gives a brightness; a switch has none.
    expect(await call((await tool("Read Kettle"))!)).toEqual({ on: true });
  });

  test("a light that turns into a plug, or back, has to be shared again", async () => {
    const { bridge, cli, conn, tool, call } = await linked();
    await cli("share", ["hue", DESK], { control: true });
    const set = (await tool("Set Desk"))!;
    const meta = bridge.lights[0]!.metadata;
    meta.archetype = "plug";
    await expect(call(set, { on: true })).rejects.toThrow("not shared");
    expect(await tool("Read Desk")).toBeUndefined();
    expect((await cli("entities", ["hue"])).out).toContain(
      "-        plug         Desk (was shared as a light: share it again)",
    );
    const before = conn()!.settings.entities as { export: string }[];
    await cli("share", ["hue", DESK], { control: true });
    const after = conn()!.settings.entities as { export: string }[];
    expect(after).toHaveLength(1);
    expect(after[0]!.export).not.toBe(before[0]!.export);
    const plug = (await tool("Set Desk"))!;
    meta.archetype = "x";
    await expect(call(plug, { on: true })).rejects.toThrow("not shared");
    await expect(call(set, { on: true })).rejects.toThrow("not shared");
    expect(bridge.writes).toEqual([]);
  });

  test("sensors are read with their unit and meaning, and never set", async () => {
    const { bridge, cli, conn, tool, call, configDir } = await linked();
    const list = (await cli("entities", ["hue"])).out;
    expect(list).toContain(`${MOTION}  -        motion       Hallway sensor motion`);
    expect(list).toContain(`${LEVEL}  -        light level  Hallway sensor light level`);
    const no = await cli("share", ["hue", WARMTH], { control: true });
    expect(no).toMatchObject({ code: 1 });
    expect(no.out).toContain("can only be read");
    for (const s of [MOTION, WARMTH, LEVEL, CONTACT])
      expect((await cli("share", ["hue", s])).code).toBe(0);
    expect(await cli("tools", ["hue"])).toMatchObject({
      out: expect.not.stringContaining("changes things"),
    });

    const read = async (title: string) => call((await tool(title))!);
    const motion = { value: true, deviceClass: "motion", meaning: "motion detected" };
    expect(await read("Read Hallway sensor motion")).toEqual(motion);
    const warmth = { value: 21.5, unit: "°C", deviceClass: "temperature" };
    expect(await read("Read Hallway sensor temperature")).toEqual(warmth);
    const level = { value: 249.98, unit: "lx", deviceClass: "illuminance" };
    expect(await read("Read Hallway sensor light level")).toEqual(level);
    const contact = { value: true, deviceClass: "opening", meaning: "open" };
    expect(await read("Read Balcony door contact")).toEqual(contact);
    bridge.sensors[3]!.contact_report.state = "contact";
    expect(await read("Read Balcony door contact")).toEqual({
      ...contact,
      value: false,
      meaning: "closed",
    });

    // No reading: said so, never a stale or made up one.
    const temperature = bridge.sensors[1]!;
    for (const change of [
      { temperature: { temperature: 21.5, temperature_valid: false } },
      { temperature: {} },
      { temperature: { temperature: 21.5, temperature_valid: true }, enabled: false },
    ]) {
      Object.assign(temperature, change);
      await expect(read("Read Hallway sensor temperature")).rejects.toThrow("no reading now");
    }
    bridge.unreachable.add(HALLWAY);
    await expect(read("Read Hallway sensor motion")).rejects.toThrow("state is unknown");

    // Neither the adapter nor the settings know a sensor that can be set.
    const adapter = hueAdapter({
      connection: "hue",
      source: "x",
      settings: conn()!.settings,
      secret: async () => KEY,
      log: () => {},
    });
    const signal = AbortSignal.timeout(1_000);
    const [shared] = conn()!.settings.entities as Record<string, unknown>[];
    await expect(adapter.set(shared!.export as string, { on: true }, signal)).rejects.toThrow(
      "for reading only",
    );
    await updateConnections(configDir, (f) => {
      const c = f.connections.hue as { settings: Record<string, unknown> };
      c.settings = { ...c.settings, entities: [{ ...shared, writable: true }] };
    });
    await expect(tool("Read Hallway sensor motion")).rejects.toThrow("settings are damaged");
    expect(bridge.writes).toEqual([]);
  });

  test("lights shared before there were other kinds keep their tools", async () => {
    const { cli, conn, tool, call, configDir } = await linked();
    await cli("share", ["hue", DESK], { control: true });
    await cli("share", ["hue", HALL]);
    const tools = async () => [await tool("Set Desk"), await tool("Read Hall")];
    const now = await tools();
    const settings = structuredClone(conn()!.settings) as any;
    const { entities, ...at } = settings;
    const lights = entities.map((e: any) => ({
      export: e.export,
      light: e.id,
      writable: e.writable,
    }));
    await updateConnections(configDir, (f) => {
      (f.connections.hue as any).settings = { ...at, lights };
    });
    expect(await tools()).toEqual(now);
    expect(await call(now[0]!, { on: true })).toEqual({ accepted: true });
    // The next change writes the new form, the exports unchanged.
    await cli("share", ["hue", WARMTH]);
    expect(conn()!.settings.lights).toBeUndefined();
    expect((conn()!.settings.entities as unknown[]).slice(0, 2)).toEqual(entities);
  });

  test("only shared ones, with the access the owner chose", async () => {
    const { bridge, cli, conn, tool, call } = await linked();
    expect(await tool("Read Desk")).toBeUndefined();
    expect(bridge.seen).toEqual([]);

    expect((await cli("lights", ["hue"])).out).toContain(`${DESK}  -`);
    expect((await cli("share", ["hue", id(9)])).code).toBe(1);
    await cli("share", ["hue", DESK], { control: true });
    await cli("share", ["hue", HALL]);
    await cli("share", ["hue", PORCH], { control: true });
    const list = (await cli("lights", ["hue"])).out;
    expect(list).toContain(`${DESK}  control  light        Desk`);
    expect(list).toContain(`${HALL}  read     light        Hall`);
    expect(list).toContain("Porch (on and off only)");
    // Its own ids, never the bridge's.
    expect(JSON.stringify((await cli("tools", ["hue"])).out)).not.toContain(DESK);
    expect(await tool("Set Hall")).toBeUndefined();

    expect(await call((await tool("Read Desk"))!)).toEqual({ on: true, brightness: 40 });
    expect(await call((await tool("Read Hall"))!)).toEqual({ on: true, brightness: 1 });
    expect(await call((await tool("Read Porch"))!)).toEqual({ on: true });
    const set = (await tool("Set Desk"))!;
    expect(await call(set, { on: true, brightness: 30 })).toEqual({ accepted: true });
    expect(await call(set, { on: false })).toEqual({ accepted: true });
    expect(bridge.writes).toEqual([
      {
        line: `PUT /clip/v2/resource/light/${DESK}`,
        key: KEY,
        body: { on: { on: true }, dimming: { brightness: 30 } },
      },
      { line: `PUT /clip/v2/resource/light/${DESK}`, key: KEY, body: { on: { on: false } } },
    ]);
    // Off: no brightness, though the bridge remembers one.
    expect(await call((await tool("Read Desk"))!)).toEqual({ on: false });
    expect(conn()!.settings.entities).toHaveLength(3);
  });

  test("a new name keeps the tools; other access, a new share or a new light gets new ones", async () => {
    const { bridge, cli, tool, call } = await linked();
    await cli("share", ["hue", DESK]);
    const read = (await tool("Read Desk"))!;
    expect((await cli("share", ["hue", DESK])).out).toContain("already");
    bridge.lights[0]!.metadata.name = "Reading lamp";
    expect(await tool("Read Reading lamp")).toBe(read);

    await cli("share", ["hue", DESK], { control: true });
    const second = (await tool("Read Reading lamp"))!;
    const set = (await tool("Set Reading lamp"))!;
    expect(second).not.toBe(read);
    await expect(call(read)).rejects.toThrow("not shared");

    await cli("share", ["hue", DESK]);
    await expect(call(set, { on: true })).rejects.toThrow("not shared");
    await expect(call(second)).rejects.toThrow("not shared");
    const third = (await tool("Read Reading lamp"))!;

    // Another lamp under the old name is not that light.
    bridge.lights[0]!.id = id(7);
    await expect(call(third)).rejects.toThrow("not shared");
    expect((await cli("lights", ["hue"])).out).toContain("(not on the bridge any more)");
    bridge.lights[0]!.id = DESK;

    // Taking it back works without the bridge.
    await bridge.stop();
    expect((await cli("unshare", ["hue", DESK])).out).toContain("Not shared any more");
    await expect(call(third)).rejects.toThrow("not shared");
    expect(bridge.writes).toEqual([]);
  });

  test("removing the bridge ends its tools and deletes the key; adding it again starts new", async () => {
    const { bridge, cli, conn, tool, call, secrets } = await linked();
    await cli("share", ["hue", DESK]);
    const read = (await tool("Read Desk"))!;
    const old = conn()!.source;
    expect((await cli("remove", ["hue"])).code).toBe(0);
    expect(await secrets.list()).toEqual([]);
    await expect(call(read)).rejects.toThrow("no connection");
    await cli("add", ["hue"], { hue: bridge.address });
    expect(conn()!.source).not.toBe(old);
    await cli("share", ["hue", DESK]);
    await expect(call(read)).rejects.toThrow("not shared");
  });

  test("a key that can't be deleted is said, and the connection is gone all the same", async () => {
    const { cli, conn, secrets } = await linked();
    secrets.remove = () => Promise.reject(new Error("locked"));
    const r = await cli("remove", ["hue"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("openshrimp secret remove home/hue/");
    expect(conn()).toBeUndefined();
  });

  test("other connections have nothing to choose here", async () => {
    const { cli } = setup();
    await cli("add", ["study"], { homeAssistant: true });
    expect((await cli("share", ["study", DESK])).out).toContain("not a Hue bridge");
    expect((await cli("lights", ["none"])).out).toContain('no connection "none"');
  });
});

describe("failures", () => {
  async function shared() {
    const s = await linked();
    await s.cli("share", ["hue", DESK], { control: true });
    const read = (await s.tool("Read Desk"))!;
    const set = (await s.tool("Set Desk"))!;
    s.bridge.seen = [];
    return { ...s, read, set };
  }
  const put =
    (answer: () => Response | Promise<Response>): Answer =>
    (_, req) =>
      req.method === "PUT" ? answer() : undefined;

  test("another certificate gets nothing, the key least of all", async () => {
    const { bridge, call, read, set, cli } = await shared();
    await bridge.replace();
    await expect(call(read)).rejects.toThrow("another certificate");
    await expect(call(set, { on: true })).rejects.toThrow("another certificate");
    expect((await cli("lights", ["hue"])).out).toContain("another certificate");
    expect(bridge.seen).toEqual([]);
    await bridge.stop();
    await expect(call(read)).rejects.toThrow("can't be reached");
  });

  test("a redirect is not followed", async () => {
    const { bridge, call, read } = await shared();
    const other = new FakeBridge();
    cleanups.push(() => other.stop());
    bridge.instead = () => Response.redirect(`https://${other.address}/x`, 307);
    await expect(call(read)).rejects.toThrow("unexpected answer");
    expect(other.seen).toEqual([]);
    expect(bridge.seen).toHaveLength(1);
  });

  test("a light without power has no state", async () => {
    const { bridge, call, read } = await shared();
    bridge.unreachable.add(`device-${DESK}`);
    await expect(call(read)).rejects.toThrow("state is unknown");
  });

  test("a refused or doubtful command fails, and is sent once", async () => {
    const { bridge, call, set } = await shared();
    const doubt = { errors: [{ description: "may not have effect" }], data: [{ rid: DESK }] };
    const cases: [() => Response, string][] = [
      [() => Response.json(doubt, { status: 207 }), "may still have changed"],
      [() => Response.json({ errors: [], data: [] }), "unexpected"],
      [() => new Response("not json"), "unexpected"],
      [() => new Response("", { status: 429 }), "busy"],
      [() => new Response("", { status: 403 }), "does not accept the hub's key"],
      [() => new Response("", { status: 500 }), "unexpected"],
      [() => new Response("x".repeat(3 * 1024 * 1024)), "unexpected"],
    ];
    for (const [answer, words] of cases) {
      bridge.seen = [];
      bridge.instead = put(answer);
      await expect(call(set, { on: true })).rejects.toThrow(words);
      expect(bridge.writes).toHaveLength(1);
    }
  });

  test("a bridge that does not answer: the call ends on time, nothing is sent again", async () => {
    const { bridge, conn, secrets, set, call } = await shared();
    bridge.instead = put(() => new Promise<Response>(() => {}));
    const up = new HomeUpstream("hue", conn()!, {
      providers: { [HUE_PROVIDER]: hueAdapter },
      secrets,
      log: () => {},
      timeoutMs: 300,
    });
    cleanups.push(() => up.close());
    await expect(up.call(set, { on: true })).rejects.toThrow("may still have changed");
    expect(bridge.writes).toHaveLength(1);
    const stop = new AbortController();
    stop.abort();
    await expect(call(set, { on: true }, stop.signal)).rejects.toThrow();
    expect(bridge.writes).toHaveLength(1);
  });

  test("answers in pieces, chunked, cut off or not HTTP", () => {
    const parse = (s: string, ended = false) => parseAnswer(Buffer.from(s), ended);
    const chunked =
      'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{"a"\r\n3;x\r\n:1}\r\n0\r\n';
    expect(parse(`${chunked}\r\n`)).toEqual({ status: 200, json: { a: 1 } });
    expect(parse(chunked, true)).toBeNull();
    expect(() => parse(chunked + "xx")).toThrow();
    for (let n = 0; n < chunked.length - 4; n++)
      expect(parse(chunked.slice(0, n), true)).toBeNull();
    const sized = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n";
    expect(parse(`${sized}{`, true)).toBeNull();
    expect(parse(`${sized}{}`)).toEqual({ status: 200, json: {} });
    expect(parse("HTTP/1.1 200 OK\r\n\r\n{}")).toBeNull();
    expect(parse("HTTP/1.1 200 OK\r\n\r\n{}", true)).toEqual({ status: 200, json: {} });
    for (const bad of [
      "SSH-2.0-x\r\n\r\n",
      "HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n",
      "x".repeat(20_000),
    ])
      expect(() => parse(bad)).toThrow();
  });
});

const HUESIM = process.env.HUESIM;
test.skipIf(!HUESIM)("the huesim simulator", async () => {
  const sim = Bun.spawn([HUESIM!, "-press"], { stdout: "pipe" });
  cleanups.push(async () => {
    sim.kill();
    await sim.exited;
  });
  let said = "";
  for await (const chunk of sim.stdout.values({ preventCancel: true })) {
    said += Buffer.from(chunk).toString();
    if (said.includes("\n")) break;
  }
  const hue = new URL(/https:\S+/.exec(said)![0]).host;
  const { cli, tool, call, secrets, log } = setup();
  expect((await cli("add", ["hue"], { hue })).code).toBe(0);
  // The button counted once.
  const again = await cli("add", ["two"], { hue, huePair: { waitMs: 20, pauseMs: 5 } });
  expect(again.out).toContain("not pressed in time");
  const lights = (await cli("lights", ["hue"])).out;
  const found = (type: string) =>
    new RegExp(`^ {2}([0-9a-f-]{36}) {2}- +${type} +(\\S.*)$`, "m").exec(lights)?.slice(1) ?? [];
  const [light, name] = found("light");
  expect(light, lights).toBeDefined();
  await cli("share", ["hue", light!], { control: true });
  const set = (await tool(`Set ${name}`))!;
  const read = (await tool(`Read ${name}`))!;
  await call(set, { on: true, brightness: 30 });
  expect(await call(read)).toEqual({ on: true, brightness: 30 });
  await call(set, { on: false });
  expect(await call(read)).toEqual({ on: false });

  const [plug, kettle] = found("plug");
  await cli("share", ["hue", plug!], { control: true });
  await call((await tool(`Set ${kettle}`))!, { on: true });
  expect(await call((await tool(`Read ${kettle}`))!)).toEqual({ on: true });
  for (const [type, reading] of [
    ["motion", { value: false, deviceClass: "motion", meaning: "no motion" }],
    ["contact", { value: false, deviceClass: "opening", meaning: "closed" }],
    ["temperature", { value: 24.5, unit: "°C", deviceClass: "temperature" }],
    ["light level", { value: 249.98, unit: "lx", deviceClass: "illuminance" }],
  ] as const) {
    const [sensor, title] = found(type);
    expect((await cli("share", ["hue", sensor!], { control: true })).code).toBe(1);
    await cli("share", ["hue", sensor!]);
    expect(await call((await tool(`Read ${title}`))!)).toEqual(reading);
  }
  await cli("remove", ["hue"]);
  await expect(call(read)).rejects.toThrow("no connection");
  expect(await secrets.list()).toEqual([]);
  expect(log.join("\n")).not.toContain("source failed");
});
