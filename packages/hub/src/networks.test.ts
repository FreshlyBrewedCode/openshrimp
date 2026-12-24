import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkSync } from "@openshrimp/link/bun";
import { OwnerLink, OwnerRequestError } from "@openshrimp/owner-client";
import {
  fromBase64url,
  linkUrl,
  type NetworkState,
  type Networks,
  type OwnerNetworkAction,
  type ShrimpItem,
} from "@openshrimp/protocol";
import { DeviceStore } from "./devices.ts";
import { loadLinkKey } from "./link-key.ts";
import { NETWORKS_BURST, NETWORKS_RATE, NETWORKS_TIMEOUT_MS } from "./networks.ts";
import { serve, type ServeOptions } from "./server.ts";
import type { Tailscale } from "./tailnet.ts";
import { deviceKey, ManualClock, ReferenceDevice, SecureDevice, waitFor } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// Managing a shrimp's networks end to end (#383): the owner client on one real encrypted link,
// a shrimp on another, the hub between them. Nothing here touches a radio or a tailnet.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const SSID = "Harbour Cafe";
const SECRET = "correct horse battery";
const STATE: NetworkState = {
  wifi: [
    { ssid: "Home", current: true, secured: true },
    { ssid: SSID, current: false, secured: true },
  ],
  tailnet: { supported: true, enabled: false, state: "off", route: "lan" },
};
const SAVE: OwnerNetworkAction = { kind: "save", ssid: SSID, password: SECRET };

function start(o: Partial<ServeOptions> = {}) {
  const dirs = ["config", "data"].map((d) => mkdtempSync(join(tmpdir(), `osh-networks-${d}-`)));
  for (const d of dirs) cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  const [config, data] = dirs as [string, string];
  const store = new DeviceStore(config);
  const lines: string[] = [];
  const serving = serve({
    port: 0,
    tokens: new TokenStore(config),
    devices: store,
    linkKey: loadLinkKey(config),
    dataDir: data,
    builtins: false,
    log: (l) => lines.push(l),
    version: "test",
    signInFailDelayMs: 10,
    ...o,
  });
  cleanups.push(() => serving.stop());
  return { serving, store, lines, config, data, origin: `http://127.0.0.1:${serving.port}` };
}
type TestHub = ReturnType<typeof start>;

async function phone(h: TestHub, requestTimeoutMs = 5000) {
  const k = deviceKey();
  const name = `phone-${h.store.list().length}`;
  h.store.enrol(name, k.key, { device: "phone", profile: "phone", firmware: "test" });
  const link = new OwnerLink({
    url: linkUrl(h.origin),
    link: linkSync,
    identity: { key: fromBase64url(k.key)!, sign: async (p) => k.sign(p) },
    pin: { hubId: h.serving.hub.hubId, key: h.serving.linkKey.public, name: "hub" },
    app: "test",
    backoff: [20],
    requestTimeoutMs,
  });
  link.start();
  cleanups.push(() => link.stop());
  await waitFor(() => link.state.get().kind === "connected", "the phone");
  return { link, name };
}

/** A paired shrimp, answering each request with `reply` (undefined: silence). */
async function shrimp(
  h: TestHub,
  reply: (m: Networks) => object | undefined = () => ({ state: STATE }),
  o: { key?: ReturnType<typeof deviceKey>; name?: string; networks?: boolean } = {},
) {
  const key = o.key ?? deviceKey();
  if (!o.key)
    h.store.pair(o.name ?? "desk", key.key, {
      via: "code",
      device: "board",
      profile: "square-240",
      firmware: "1",
    });
  const { device, verdict } = await SecureDevice.connect(
    `ws://127.0.0.1:${h.serving.port}/device`,
    h.serving.linkKey.public,
    key,
    { extra: o.networks === false ? {} : { networks: true } },
  );
  expect(verdict?.t).toBe("welcome");
  cleanups.push(() => device.close());
  const asked = () => device.messages.filter((m): m is Networks => m.t === "networks");
  const send = (m: object) => device.sendFrame(device.link!.sealText(JSON.stringify(m)));
  let answered = 0;
  const timer = setInterval(() => {
    for (const m of asked().slice(answered)) {
      answered++;
      const r = reply(m);
      if (r && !device.closed) send({ t: "networks-result", id: m.id, ...r });
    }
  }, 2);
  cleanups.push(() => clearInterval(timer));
  return { device, key, asked, send };
}

const ask = (link: OwnerLink, action: OwnerNetworkAction, name = "desk") =>
  link.request("networks", { shrimp: name, action });
const failure = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(OwnerRequestError);
  return e as OwnerRequestError;
};

/** Everything the hub wrote or said: neither a password nor a network's name is in it. */
function expectNoTrace(h: TestHub, ...errors: Error[]) {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : [readFileSync(p, "latin1")];
    });
  const all = [
    ...h.lines,
    ...files(h.config),
    ...files(h.data),
    ...errors.map((e) => `${e.message} ${(e as OwnerRequestError).fix} ${e.stack}`),
  ].join("\n");
  expect(all).not.toContain(SECRET);
  expect(all).not.toContain(SSID);
}

describe("a phone manages a shrimp's networks", () => {
  test("each action reaches the shrimp once and its state comes back", async () => {
    const h = start();
    const s = await shrimp(h);
    const { link } = await phone(h);
    expect(link.supportsNetworks).toBe(true);
    const shrimps = link.topic<ShrimpItem[]>("shrimps");
    cleanups.push(shrimps.subscribe(() => {}));
    await waitFor(() => shrimps.get()?.[0]?.networks, "the shrimp's item");

    const actions: OwnerNetworkAction[] = [
      { kind: "list" },
      SAVE,
      { kind: "save", ssid: "Open 🦐", password: "" },
      { kind: "forget", ssid: SSID },
      { kind: "disable" },
      { kind: "logout" },
    ];
    for (const a of actions)
      expect(await ask(link, a)).toEqual({ ...STATE, remoteAvailable: false });
    expect(s.asked().map((m) => m.action as OwnerNetworkAction)).toEqual(actions);
    expect(new Set(s.asked().map((m) => m.id)).size).toBe(actions.length);
    expect(h.lines.some((l) => l.includes("networks: save on desk"))).toBe(true);
    expectNoTrace(h);
  });

  test("the shrimp's refusals become the phone's errors, never its own words", async () => {
    const h = start();
    let error = "";
    await shrimp(h, () => ({ error }));
    const { link } = await phone(h);
    const errors: Error[] = [];
    for (const [code, expected] of [
      ["busy", "conflict"],
      ["full", "conflict"],
      ["active", "conflict"],
      ["invalid", "invalid"],
      ["storage", "unavailable"],
      ["unsupported", "unavailable"],
      ["missing", "not-found"],
    ] as const) {
      error = code;
      const e = await failure(ask(link, SAVE));
      expect([code, e.code, e.message]).toEqual([code, expected, `networks: ${code}`]);
      errors.push(e);
    }
    for (const unknown of ["constructor", "a-newer-code"]) {
      error = unknown;
      const e = await failure(ask(link, SAVE));
      expect([e.code, e.message]).toEqual(["unavailable", "networks: refused"]);
    }
    expectNoTrace(h, ...errors);
  });

  test("an unreadable answer ends the request without quoting it", async () => {
    const h = start();
    const s = await shrimp(h, () => ({
      state: { ...STATE, wifi: [{ ...STATE.wifi[1], password: SECRET }] },
    }));
    const { link } = await phone(h);
    const e = await failure(ask(link, SAVE));
    expect([e.code, e.message]).toEqual(["unavailable", "networks: unreadable answer"]);
    expect(await s.device.until((m) => m.t === "error")).toEqual({
      t: "error",
      code: "invalid",
      message: "invalid networks message",
    });
    expectNoTrace(h, e);
  });

  test("the largest list fits; the ordinary limit holds for everything else", async () => {
    const h = start();
    const wifi = Array.from({ length: 8 }, (_, i) => ({
      ssid: `${"\x01".repeat(31)}${i}`,
      current: false,
      secured: true,
    }));
    const s = await shrimp(h, () => ({ state: { ...STATE, wifi } }));
    const { link } = await phone(h);
    expect((await ask(link, { kind: "list" })).wifi).toEqual(wifi);
    s.send({ t: "event", kind: "say", text: "x".repeat(1200) });
    expect(await s.device.until((m) => m.t === "error")).toMatchObject({
      message: "message too large",
    });
  });
});

describe("nothing is kept for a later link", () => {
  test("a dropped link ends the request; the next one hears nothing of it", async () => {
    const h = start();
    const s = await shrimp(h, () => undefined);
    const { link } = await phone(h);
    const open = failure(ask(link, SAVE));
    await waitFor(() => s.asked().length === 1, "the request");
    // A handover: the same shrimp signs in on another link while the old one is still open.
    const again = await shrimp(h, undefined, { key: s.key });
    const e = await open;
    expect([e.code, e.message]).toEqual(["unavailable", "networks: the link dropped"]);
    // The late answer to the old request, on the new link, answers nothing.
    again.send({ t: "networks-result", id: s.asked()[0]!.id, state: STATE });
    expect(await ask(link, { kind: "list" })).toMatchObject(STATE);
    expect(again.asked().map((m) => m.action)).toEqual([{ kind: "list" }]);
    expectNoTrace(h, e);
  });

  test("away, older firmware, a repaired key, version 2: refused at once, nothing sent", async () => {
    const h = start({ lan: { hostname: "127.0.0.1", port: 0 } });
    const { link } = await phone(h);
    const offline = async (name?: string) =>
      expect((await failure(ask(link, SAVE, name))).message).toBe("networks: offline");
    await offline();
    const old = await shrimp(h, undefined, { networks: false, name: "old" });
    await offline("old");
    const plain = deviceKey();
    h.store.add("plain", plain.key);
    const v2 = await ReferenceDevice.connect(h.serving.lanUrl!, plain, {
      extra: { networks: true },
    });
    cleanups.push(() => v2.device.close());
    expect(v2.verdict?.t).toBe("welcome");
    await offline("plain");
    // A phone is no shrimp.
    await offline("phone-0");
    const s = await shrimp(h);
    expect(await ask(link, { kind: "list" })).toMatchObject(STATE);
    h.store.pair("desk", s.key.key, {
      via: "code",
      device: "board",
      profile: "square-240",
      firmware: "2",
    });
    await offline();
    expect([old, s].map((x) => x.asked().length)).toEqual([0, 1]);
    expect(v2.device.messages.some((m) => m.t === "networks")).toBe(false);
  });

  test("a client that is not connected refuses instead of waiting", async () => {
    const h = start();
    const s = await shrimp(h);
    const { link } = await phone(h);
    h.serving.owner.disconnectAll();
    await waitFor(() => link.state.get().kind !== "connected", "the drop");
    expect((await failure(ask(link, SAVE))).message).toBe("not connected");
    await waitFor(() => link.state.get().kind === "connected", "the reconnect");
    expect(await ask(link, { kind: "list" })).toMatchObject(STATE);
    expect(s.asked().map((m) => m.action.kind)).toEqual(["list"]);
  });

  test("a phone removed while it waits hears nothing of the answer", async () => {
    const h = start();
    const s = await shrimp(h, () => undefined);
    const { link, name } = await phone(h);
    const open = failure(ask(link, { kind: "list" }));
    await waitFor(() => s.asked().length === 1, "the request");
    h.store.remove(name);
    s.send({ t: "networks-result", id: s.asked()[0]!.id, state: STATE });
    expect((await open).code).toBe("refused");
    expect(link.state.get()).toMatchObject({ kind: "refused", code: "not-paired" });
  });
});

describe("limits", () => {
  test("one request at a time; a silent shrimp times out and a late answer is dropped", async () => {
    const clock = new ManualClock(Date.now());
    const h = start({ clock });
    const s = await shrimp(h, () => undefined);
    const { hub } = h.serving;
    const first = hub.networks("desk", { kind: "list" });
    expect(await hub.networks("desk", { kind: "list" })).toEqual({ ok: false, why: "in-use" });
    clock.advance(NETWORKS_TIMEOUT_MS);
    expect(await first).toEqual({ ok: false, why: "timeout" });
    await waitFor(() => s.asked().length === 1, "the first request");
    const second = hub.networks("desk", { kind: "disable" });
    await waitFor(() => s.asked().length === 2, "the second request");
    const [a, b] = s.asked();
    s.send({ t: "networks-result", id: a!.id, error: "full" });
    s.send({ t: "networks-result", id: b!.id, state: STATE });
    expect(await second).toEqual({ ok: true, state: STATE });
  });

  test("the rate is the shrimp's: a reconnect does not refill it, time does", async () => {
    const clock = new ManualClock(Date.now());
    const h = start({ clock });
    const s = await shrimp(h);
    const { hub } = h.serving;
    for (let i = 0; i < NETWORKS_BURST; i++)
      expect((await hub.networks("desk", { kind: "list" })).ok).toBe(true);
    expect(await hub.networks("desk", { kind: "list" })).toEqual({ ok: false, why: "rate" });
    await shrimp(h, undefined, { key: s.key });
    expect(await hub.networks("desk", { kind: "list" })).toEqual({ ok: false, why: "rate" });
    clock.advance(1000 / NETWORKS_RATE);
    expect((await hub.networks("desk", { kind: "list" })).ok).toBe(true);
  });

  test("a phone set to not trusted may look and take away, not add", async () => {
    const h = start();
    const s = await shrimp(h);
    const { link, name } = await phone(h);
    h.store.trust(name, false);
    for (const a of [SAVE, { kind: "enable" } as const])
      expect((await failure(ask(link, a))).code).toBe("refused");
    for (const a of [
      { kind: "list" },
      { kind: "forget", ssid: SSID },
      { kind: "disable" },
      { kind: "logout" },
    ] as const)
      expect(await ask(link, a)).toMatchObject(STATE);
    expect(s.asked().length).toBe(4);
  });
});

describe("the owner client", () => {
  test("a request it cannot send is refused there; the hub never quotes a bad one", async () => {
    const h = start();
    const s = await shrimp(h);
    const { link } = await phone(h);
    const e = await failure(ask(link, { kind: "save", ssid: SSID, password: "sho\u00fcrt-pw" }));
    expect([e.code, e.message]).toEqual(["invalid", "invalid networks request"]);
    // The same past the client's own check: a password as a field's name.
    const raw = link as unknown as {
      transmit(p: object): void;
      pending: Map<number, object>;
    };
    const bad = await failure(
      new Promise((resolve, reject) => {
        const message = {
          t: "req",
          id: 4_000_000,
          op: "networks",
          shrimp: "desk",
          action: { ...SAVE, [SECRET]: 1 },
        };
        const p = { op: "networks", message, resolve, reject, cancel() {}, sent: false };
        raw.pending.set(message.id, p);
        raw.transmit(p);
      }),
    );
    expect([bad.code, bad.message]).toEqual(["invalid", "invalid networks request"]);
    expect(s.asked()).toEqual([]);
    expectNoTrace(h, e, bad);
  });

  test("an answer with anything it does not know is refused whole, unquoted", async () => {
    const h = start();
    const { link } = await phone(h);
    const results: unknown[] = [
      { ...STATE, remoteAvailable: false, password: SECRET },
      { ...STATE },
      { ...STATE, remoteAvailable: false, wifi: [{ ssid: SSID, password: SECRET }] },
      null,
    ];
    const inner = link as unknown as {
      handle(m: object, refuse: () => void): void;
      pending: Map<number, unknown>;
    };
    for (const result of results) {
      const p = failure(ask(link, SAVE));
      inner.handle({ t: "res", id: Math.max(...inner.pending.keys()), ok: true, result }, () => {});
      const e = await p;
      expect([e.code, e.message]).toEqual(["invalid", "invalid networks response"]);
      expectNoTrace(h, e);
    }
  });
});

describe("remote access", () => {
  /** A stand-in for Tailscale: this "machine" has one address and one tagged peer. */
  const OWN = "100.64.0.1";
  const PEER = "100.64.0.9";
  function tailnet() {
    const world = { own: [OWN], shrimps: new Set([PEER]), source: PEER, fails: false };
    const tailscale: Tailscale = {
      addresses: async () => {
        if (world.fails) throw new Error("stopped");
        return world.own;
      },
      isShrimp: async (ip) => {
        if (world.fails) throw new Error("stopped");
        return world.shrimps.has(ip);
      },
    };
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = probe.port!;
    void probe.stop(true);
    const options: Partial<ServeOptions> = {
      tailnet: { hostname: OWN, port },
      tailnetTest: { tailscale, hostname: "127.0.0.1", source: () => world.source },
    };
    return { world, options, port, url: `ws://127.0.0.1:${port}/device` };
  }

  test("the hub names the address; without a listener enable is refused", async () => {
    const none = start();
    await shrimp(none);
    const p = await phone(none);
    expect((await failure(ask(p.link, { kind: "enable" }))).message).toBe(
      "networks: no tailnet listener",
    );
    const t = tailnet();
    const h = start(t.options);
    const s = await shrimp(h);
    const { link } = await phone(h);
    await waitFor(() => h.serving.tailnet!.endpoint, "the listener");
    expect(await ask(link, { kind: "enable" })).toEqual({ ...STATE, remoteAvailable: true });
    expect(s.asked()[0]!.action).toEqual({ kind: "enable", endpoint: `${OWN}:${t.port}` });
  });

  test("a paired shrimp gets in encrypted; pairing, owners and strangers do not", async () => {
    const t = tailnet();
    const h = start(t.options);
    await waitFor(() => h.serving.tailnet!.endpoint, "the listener");
    const k = deviceKey();
    h.store.add("desk", k.key);
    const pin = h.serving.linkKey.public;
    const { device, verdict } = await SecureDevice.connect(t.url, pin, k);
    cleanups.push(() => device.close());
    expect(verdict?.t).toBe("welcome");
    expect(h.lines.some((l) => /device desk .*, tailnet, encrypted\)/.test(l))).toBe(true);

    expect((await SecureDevice.connect(t.url, pin, deviceKey())).verdict).toMatchObject({
      code: "not-paired",
    });
    // Pair mode, even with a window open.
    h.serving.pairing.open({
      secret: () => new Promise(() => {}),
      name: async () => "x",
      report: () => {},
    } as never);
    expect((await SecureDevice.open(t.url, { mode: "pair" })).link).toBeNull();
    // A phone's key in the owner role.
    const ph = deviceKey();
    h.store.enrol("pixel", ph.key, { device: "phone", profile: "phone", firmware: "test" });
    const o = await SecureDevice.open(t.url, { hubKey: pin });
    o.sendFrame(o.link!.sealText(JSON.stringify({ t: "owner-hello", v: 3 })));
    expect(await o.until((m) => m.t === "error")).toMatchObject({ code: "hello-first" });
  });

  test("every other route, version 2 and a browser get an empty 404", async () => {
    const t = tailnet();
    const h = start(t.options);
    await waitFor(() => h.serving.tailnet!.endpoint, "the listener");
    const upgrade = {
      Upgrade: "websocket",
      Connection: "Upgrade",
      "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==",
      "Sec-WebSocket-Version": "13",
    };
    const status = async (path: string, headers: Record<string, string> = upgrade) => {
      const r = await fetch(`http://127.0.0.1:${t.port}${path}`, { headers });
      return [r.status, await r.text()];
    };
    for (const path of [
      "/",
      "/health",
      "/app/",
      "/mcp",
      "/link-key",
      "/api/pair",
      "/device",
      "/device?v=2",
      "/device?v=3&join",
      "/device/?v=3",
    ])
      expect([path, ...(await status(path))]).toEqual([path, 404, ""]);
    expect(await status("/device?v=3", {})).toEqual([404, ""]);
    expect(await status("/device?v=3", { ...upgrade, Origin: "http://192.0.2.1" })).toEqual([
      404,
      "",
    ]);
    // Not tagged, not on the tailnet, the hub itself, or Tailscale gives no answer.
    for (const source of ["100.64.0.10", "192.0.2.4", OWN]) {
      t.world.source = source;
      t.world.shrimps.add(source).delete("100.64.0.10");
      expect([source, ...(await status("/device?v=3"))]).toEqual([source, 404, ""]);
    }
    t.world.source = PEER;
    t.world.fails = true;
    expect(await status("/device?v=3")).toEqual([404, ""]);
  });

  test("a lost tag closes the link; a lost address closes the listener until it is back", async () => {
    const clock = new ManualClock(Date.now());
    const t = tailnet();
    const h = start({ ...t.options, clock });
    const listener = h.serving.tailnet!;
    await waitFor(() => listener.endpoint, "the listener");
    const k = deviceKey();
    h.store.add("desk", k.key);
    const connect = async () =>
      (await SecureDevice.connect(t.url, h.serving.linkKey.public, k)).device;
    const one = await connect();
    await listener.start();
    expect(one.closed).toBe(false);
    t.world.shrimps.clear();
    await listener.start();
    expect(await one.untilClosed()).toBe(true);

    t.world.shrimps.add(PEER);
    const two = await connect();
    t.world.own = ["100.64.0.2"];
    await listener.start();
    expect(listener.endpoint).toBeNull();
    expect(await two.untilClosed()).toBe(true);
    expect(h.lines.some((l) => l.includes("is not this machine's Tailscale address"))).toBe(true);
    t.world.own = [OWN];
    await listener.start();
    expect(listener.endpoint).toBe(`${OWN}:${t.port}`);
  });
});
