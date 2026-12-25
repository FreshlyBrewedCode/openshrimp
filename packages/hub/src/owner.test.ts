import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkSync } from "@openshrimp/link/bun";
import {
  enrol,
  EnrolError,
  identityOf,
  newPhoneKey,
  OwnerLink,
  OwnerRequestError,
  type HubPin,
  type OwnerIdentity,
} from "@openshrimp/owner-client";
import {
  enrolUrl,
  fromBase64url,
  JOIN_SECRET_BYTES,
  linkUrl,
  parseJoin,
  type AskItem,
  type ConnectionItem,
  type HubState,
  type OwnerEvent,
  type ScreenState,
  type PlaybackState,
  type SettingsState,
  type ShrimpItem,
  type AppItem,
} from "@openshrimp/protocol";
import type { Page } from "@openshrimp/schema";
import { BRAIN_OWNER } from "./brain/index.ts";
import { systemClock } from "./hub.ts";
import { FakeBrain } from "./brain/fake.ts";
import { phoneCommand } from "./cli-phone.ts";
import { deviceCommand } from "./device-cli.ts";
import { DeviceStore } from "./devices.ts";
import { loadLinkKey } from "./link-key.ts";
import { MemorySecretStore } from "./secrets/index.ts";
import { serve, type ServeOptions, type Serving } from "./server.ts";
import { cpuSpec, deviceKey, SecureDevice, type DeviceKey } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";
import { writeTools } from "./connections/tools.ts";
import { JoinFlow, PHONE_WINDOW_MS } from "./phone-api.ts";
import { entitiesLine, firmwareOf, storeWords } from "./owner/state.ts";
import { gridWidget } from "./agents.ts";
import { ManualClock } from "./test-kit.ts";
import { OWNER_TICK_MS, withProgress } from "./owner/service.ts";
import { toolQuestion } from "./question.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./update/fake-github.ts";
import { FakePushService } from "./push/fake-push.ts";
import { PUSH_FILE } from "./push/service.ts";
import type { UpdatesState } from "@openshrimp/protocol";

/**
 * The phone and the hub (ADR 0014, #156) end to end: a real hub (`serve`, temp dirs, port 0),
 * `openshrimp device invite`'s own code for the enrolment window, and the owner client
 * (`@openshrimp/owner-client`, what the phone app runs) over real sockets and the real link.
 */

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function temp(what: string) {
  const dir = mkdtempSync(join(tmpdir(), `osh-owner-${what}-`));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const BRAIN = { assistant: { acp: { agent: "claude-code", model: "sonnet" } } };

async function hub(o: Partial<ServeOptions> & { brain?: FakeBrain } = {}) {
  const config = temp("config");
  const data = temp("data");
  writeFileSync(join(config, "brain.json"), JSON.stringify(BRAIN));
  const lines: string[] = [];
  const store = new DeviceStore(config);
  const secrets = new MemorySecretStore();
  const brains: FakeBrain[] = [];
  const serving: Serving = serve({
    port: 0,
    tokens: new TokenStore(config),
    devices: store,
    linkKey: loadLinkKey(config),
    dataDir: data,
    builtins: false,
    log: (l) => lines.push(l),
    version: "test",
    signInFailDelayMs: 10,
    secrets,
    makeBrain: () => {
      const b = o.brain ?? new FakeBrain([]);
      brains.push(b);
      return b;
    },
    ...o,
  });
  cleanups.push(() => serving.stop());
  const origin = `http://127.0.0.1:${serving.port}`;
  return { serving, store, lines, config, data, origin, brains, secrets };
}
type TestHub = Awaited<ReturnType<typeof hub>>;

/** A phone key the way the app makes one: WebCrypto Ed25519, not extractable. */
async function webCryptoPhone(): Promise<OwnerIdentity> {
  return identityOf(await newPhoneKey());
}

/** A phone key from a seed (so a test can also sign a device's `hello` with it). */
function seededPhone(k: DeviceKey = deviceKey()): OwnerIdentity & { device: DeviceKey } {
  return { key: fromBase64url(k.key)!, sign: async (p) => k.sign(p), device: k };
}

/** `openshrimp device invite`, its own code: returns the link it printed and the command's end. */
async function openPhoneWindow(h: TestHub, name = "pixel") {
  const out: string[] = [];
  const errs: string[] = [];
  const done = phoneCommand({
    port: h.serving.port,
    dataDir: h.data,
    store: h.store,
    name,
    qr: false,
    pollMs: 200,
    ask: async () => name,
    out: (l) => out.push(l),
    err: (l) => errs.push(l),
  });
  for (let i = 0; i < 200 && !out.some((l) => l.includes("#join=")); i++) await Bun.sleep(10);
  const link = out.find((l) => l.includes("#join="))!.trim();
  const code = /type this code in the app: (\S+)/.exec(out.join("\n"))![1]!;
  return { link, code, out, errs, done };
}

async function enrolWith(
  h: TestHub,
  secret: Uint8Array,
  identity: OwnerIdentity,
  hubId?: Uint8Array,
) {
  return enrol({
    url: enrolUrl(h.origin),
    link: linkSync,
    identity,
    secret,
    ...(hubId ? { hubId } : {}),
    app: "openshrimp-app/test",
    timeoutMs: 8000,
  });
}

function ownerLink(h: TestHub, identity: OwnerIdentity, pin: HubPin, requestTimeoutMs = 15_000) {
  const link = new OwnerLink({
    url: linkUrl(h.origin),
    link: linkSync,
    identity,
    pin,
    app: "openshrimp-app/test",
    backoff: [50],
    requestTimeoutMs,
  });
  link.start();
  cleanups.push(() => link.stop());
  return link;
}

async function until(what: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

/** A connected, enrolled phone: the link, its identity, and its name. */
async function phone(h: TestHub, identity?: OwnerIdentity, name?: string) {
  const id = identity ?? (await webCryptoPhone());
  const w = await openPhoneWindow(h, name);
  const j = parseJoin(w.link)!;
  const r = await enrolWith(h, j.secret, id, j.hubId);
  expect(await w.done).toBe(0);
  const link = ownerLink(h, id, r.pin);
  await until(() => link.state.get().kind === "connected");
  return { link, identity: id, pin: r.pin, name: r.name };
}

/** A live topic's value once `ok` holds. */
async function topic<T>(
  link: OwnerLink,
  name: Parameters<OwnerLink["topic"]>[0],
  ok: (v: T) => boolean = () => true,
) {
  const live = link.topic<T>(name);
  const stop = live.subscribe(() => {});
  cleanups.push(stop);
  await until(() => live.get() !== null && ok(live.get() as T));
  return live;
}

/** A shrimp paired by code (devices.json) and connected over version 3. */
/** A shrimp signs in (paired first; `again`: the same shrimp, its key, once more). */
async function shrimp(
  h: TestHub,
  name = "desk",
  firmware?: string,
  again?: ReturnType<typeof deviceKey>,
) {
  const k = again ?? deviceKey();
  if (!again)
    h.store.pair(name, k.key, {
      via: "code",
      device: "board",
      profile: "square-240",
      firmware: "1.0",
    });
  const { device, verdict } = await SecureDevice.connect(
    `ws://127.0.0.1:${h.serving.port}/device`,
    h.serving.linkKey.public,
    k,
    firmware ? { extra: { firmware } } : {},
  );
  expect(verdict?.t).toBe("welcome");
  cleanups.push(() => device.close());
  return { device, key: k };
}

const ASK = {
  schemaVersion: 2,
  root: "w",
  elements: {
    w: {
      type: "Widget",
      props: { status: "needs-you", kind: "agent" },
      children: ["q", "c", "l"],
    },
    q: { type: "Headline", props: { text: "Deploy to production?" } },
    c: {
      type: "Choice",
      props: {
        options: [
          { label: "No", value: "no" },
          { label: "Yes", value: "yes" },
        ],
      },
    },
    l: { type: "Label", props: { text: "api" } },
  },
};

// ---------- enrolment ----------

describe("enrolling a phone (openshrimp device invite)", () => {
  test("the link and the typed code enrol a phone of kind phone, which pins the hub", async () => {
    const h = await hub();
    const w = await openPhoneWindow(h);
    // The link carries the origin, the one-time secret and the hub's id; never the hub's key.
    const j = parseJoin(w.link)!;
    expect(j.origin).toBe(h.origin);
    expect(j.secret.length).toBe(JOIN_SECRET_BYTES);
    expect(w.link).toStartWith(`${h.origin}/app/#join=`);
    expect(w.link).not.toContain(Buffer.from(h.serving.linkKey.public).toString("base64url"));
    // The typed code is the same secret.
    expect(parseJoin(w.code)!.secret).toEqual(j.secret);
    expect(w.out.join("\n")).toContain("inside the installed OpenShrimp app");

    const id = await webCryptoPhone();
    const r = await enrolWith(h, parseJoin(w.code)!.secret, id, j.hubId);
    expect(r.name).toBe("pixel");
    expect(r.pin.key).toEqual(h.serving.linkKey.public);
    expect(r.pin.hubId).toEqual(h.serving.hub.hubId);
    expect(await w.done).toBe(0);
    expect(w.out.some((l) => l.startsWith("Paired: pixel ("))).toBe(true);

    // devices.json: kind phone, no `via` (an earlier hub's schema must still read the file).
    const file = JSON.parse(readFileSync(h.store.file, "utf8"));
    expect(file.devices[0]).toMatchObject({ name: "pixel", kind: "phone", device: "phone" });
    expect(file.devices[0].via).toBeUndefined();
    const listed: string[] = [];
    deviceCommand(h.store, "list", undefined, [], (l) => listed.push(l));
    expect(listed[0]).toContain("  phone  enrolled ");
    // The hub logs the window, never the secret.
    const secretText = Buffer.from(j.secret).toString("base64url");
    expect(h.lines.join("\n")).not.toContain(secretText);
    expect(h.lines.join("\n")).toContain("phone: window open for 10 min");
  });

  test("the secret works once: used twice, the second phone finds no window", async () => {
    const h = await hub();
    const w = await openPhoneWindow(h);
    const j = parseJoin(w.link)!;
    await enrolWith(h, j.secret, await webCryptoPhone());
    expect(await w.done).toBe(0);
    const again = await enrolWith(h, j.secret, await webCryptoPhone()).catch((e) => e);
    expect(again).toBeInstanceOf(EnrolError);
    expect((again as EnrolError).reason).toBe("closed");
    expect(h.store.list().length).toBe(1);
  });

  test("a wrong secret fails (and counts); three close the window; the right one before that works", async () => {
    const h = await hub();
    const w = await openPhoneWindow(h);
    const j = parseJoin(w.link)!;
    const wrong = new Uint8Array(JOIN_SECRET_BYTES).fill(7);
    const e1 = await enrolWith(h, wrong, await webCryptoPhone()).catch((e) => e);
    expect((e1 as EnrolError).reason).toBe("wrong-secret");
    expect(h.store.list().length).toBe(0);
    // The right secret still works after one wrong attempt.
    await enrolWith(h, j.secret, await webCryptoPhone());
    expect(await w.done).toBe(0);

    const w2 = await openPhoneWindow(h, "second");
    for (let i = 0; i < 3; i++) {
      const e = await enrolWith(h, wrong, await webCryptoPhone()).catch((x) => x);
      expect((e as EnrolError).reason).toBe("wrong-secret");
    }
    expect(await w2.done).toBe(1);
    expect(w2.errs.join("\n")).toContain("without the right secret");
    const late = await enrolWith(h, parseJoin(w2.link)!.secret, await webCryptoPhone()).catch(
      (x) => x,
    );
    expect((late as EnrolError).reason).toBe("closed");
  });

  test("after ten minutes the link has run out", async () => {
    const clock = new ManualClock(Date.now());
    const h = await hub({ clock });
    const secret = new Uint8Array(JOIN_SECRET_BYTES).fill(3);
    const events: string[] = [];
    const flow = new JoinFlow(clock, () => {}, secret);
    const orig = flow.report.bind(flow);
    flow.report = (e) => {
      events.push(e.kind === "closed" ? `closed:${e.reason}` : e.kind);
      orig(e);
    };
    expect(h.serving.phonePairing.open(flow, { ms: PHONE_WINDOW_MS }).ok).toBe(true);
    clock.advance(PHONE_WINDOW_MS);
    expect(events).toContain("closed:time");
    const e = await enrolWith(h, secret, await webCryptoPhone()).catch((x) => x);
    expect((e as EnrolError).reason).toBe("closed");
  });

  test("a shrimp asking to pair never takes the phone's window, and a phone never a shrimp's", async () => {
    const h = await hub();
    const w = await openPhoneWindow(h);
    // A shrimp in pair mode while only the phone's window is open: refused without a word.
    const s = await SecureDevice.open(`ws://127.0.0.1:${h.serving.port}/device`, { mode: "pair" });
    expect(s.link).toBeNull();
    // The phone still enrols.
    await enrolWith(h, parseJoin(w.link)!.secret, await webCryptoPhone());
    expect(await w.done).toBe(0);
  });

  test("only the hub's shell opens the window: not without the local key, not through a proxy", async () => {
    const h = await hub({ allowHosts: ["hub.example.ts.net"] });
    const key = readFileSync(join(h.data, "brain", "say.key"), "utf8").trim();
    const r1 = await fetch(`${h.origin}/api/phone`, { method: "POST" });
    expect(r1.status).toBe(403);
    const r2 = await fetch(`${h.origin}/api/phone`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "X-Forwarded-For": "100.64.0.9" },
    });
    expect(r2.status).toBe(403);
    // The default address is the one --allow-host name, over HTTPS.
    const r3 = await fetch(`${h.origin}/api/phone`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
    });
    expect(((await r3.json()) as { origin: string }).origin).toBe("https://hub.example.ts.net");
    await fetch(`${h.origin}/api/phone`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${key}` },
    });
  });
});

// ---------- who may speak the owner role ----------

describe("the owner role: who may speak it", () => {
  test("a phone connects; its welcome names it; it is logged by name", async () => {
    const h = await hub();
    const p = await phone(h);
    const st = p.link.state.get();
    expect(st.kind).toBe("connected");
    if (st.kind !== "connected") return;
    expect(st.welcome.phone.name).toBe("pixel");
    expect(st.welcome.ops).toContain("answer");
    expect(h.lines.some((l) => /owner: phone pixel \(.+\) connected/.test(l))).toBe(true);
  });

  test("a shrimp's key, an unknown key and a bad signature are refused in the owner role", async () => {
    const h = await hub();
    const pin: HubPin = { hubId: h.serving.hub.hubId, key: h.serving.linkKey.public, name: "x" };
    // A paired shrimp's key.
    const k = deviceKey();
    h.store.pair("desk", k.key, {
      via: "code",
      device: "board",
      profile: "square-240",
      firmware: "1",
    });
    const asShrimp = ownerLink(h, seededPhone(k), pin);
    await until(() => asShrimp.state.get().kind === "refused");
    expect(asShrimp.state.get()).toMatchObject({ kind: "refused", code: "not-a-phone" });
    // A simulator's key (paired through the lab).
    const sim = deviceKey();
    h.store.pair("simulator", sim.key, {
      via: "code",
      device: "lab",
      profile: "square-240",
      firmware: "lab-1",
    });
    const asSim = ownerLink(h, seededPhone(sim), pin);
    await until(() => asSim.state.get().kind === "refused");
    expect(asSim.state.get()).toMatchObject({ code: "not-a-phone" });
    // A key nobody paired.
    const stranger = ownerLink(h, await webCryptoPhone(), pin);
    await until(() => stranger.state.get().kind === "refused");
    expect(stranger.state.get()).toMatchObject({ code: "not-paired" });
    // A signature by another key than the one named.
    const real = await webCryptoPhone();
    const liar = ownerLink(h, { key: seededPhone().key, sign: real.sign }, pin);
    await until(() => liar.state.get().kind === "refused");
    expect(liar.state.get()).toMatchObject({ code: "sign-in" });
  });

  test("a phone's key is refused in the device role (it can't pose as a shrimp)", async () => {
    const h = await hub();
    const id = seededPhone();
    await phone(h, id);
    const { verdict } = await SecureDevice.connect(
      `ws://127.0.0.1:${h.serving.port}/device`,
      h.serving.linkKey.public,
      id.device,
    );
    expect(verdict).toMatchObject({ t: "error", code: "not-paired" });
    expect(h.lines.join("\n")).toContain("pixel is a phone");
  });

  test("a phone removed with device remove is closed at once and refused after", async () => {
    const h = await hub();
    const p = await phone(h);
    const code = deviceCommand(h.store, "remove", "pixel", [], () => {});
    expect(code).toBe(0);
    await until(() => p.link.state.get().kind === "refused", 5000);
    expect(p.link.state.get()).toMatchObject({ code: "not-paired" });
  });
});

// ---------- the state ----------

describe("the owner role: the state it pushes", () => {
  test("hub, shrimps, a shrimp's screen while subscribed, settings: snapshots, then changes", async () => {
    const h = await hub();
    const p = await phone(h);
    const hubTopic = await topic<HubState>(p.link, "hub");
    expect(hubTopic.get()).toMatchObject({
      name: "OpenShrimp hub",
      phone: "pixel",
      version: "test",
    });

    const shrimps = await topic<ShrimpItem[]>(p.link, "shrimps");
    expect(shrimps.get()).toEqual([]);
    const s = await shrimp(h);
    await until(() => shrimps.get()?.[0]?.online === true);
    expect(shrimps.get()![0]).toMatchObject({
      id: "desk",
      name: "desk",
      where: "A shrimp",
      asks: false,
    });
    // The phone never sees itself among the shrimps.
    expect(shrimps.get()!.some((x) => x.name === "pixel")).toBe(false);

    const screen = await topic<ScreenState>(p.link, "screen:desk");
    const shown = h.serving.hub.show(ASK, { owner: "token:test" });
    expect(shown.ok).toBe(true);
    const id = shown.ok ? shown.id : "";
    await until(() => Object.keys(screen.get()?.widgets ?? {}).includes(id));
    expect(screen.get()!.scene.panes.map((x) => x.widget)).toContain(id);
    await until(() => shrimps.get()![0]!.asks === true);
    expect(shrimps.get()![0]!.showing).toContain("Deploy to production?");

    const settings = await topic<SettingsState>(p.link, "settings");
    expect(settings.get()!.roles[0]).toMatchObject({
      id: "assistant",
      provider: "claude-code",
      model: "sonnet",
    });
    expect(settings.get()!.secrets.store).toBe(h.secrets.info.summary);
    // No secret anywhere in what the phone gets.
    await h.secrets.set("mcp/mail/key", "super-secret-value-123");
    const all = JSON.stringify([hubTopic.get(), shrimps.get(), screen.get(), settings.get()]);
    expect(all).not.toContain("super-secret-value-123");
    void s;
  });

  test("private widget contents stay out of the phone's screen and shrimp summaries", async () => {
    const h = await hub();
    const p = await phone(h);
    const { device } = await shrimp(h);
    const spec = cpuSpec();
    spec.elements.label.props.text = "canary";
    const shown = h.serving.hub.showPrivate(spec);
    if (!shown.ok) throw Error(shown.error);
    const definition = await device.until((m) => m.t === "define" && m.id === shown.id);
    expect(JSON.stringify(definition)).toContain("canary");
    const screen = await topic<ScreenState>(p.link, "screen:desk");
    const shrimps = await topic<ShrimpItem[]>(p.link, "shrimps");
    expect(JSON.stringify(screen.get()?.widgets[shown.id])).toContain("Private widget");
    expect(shrimps.get()?.[0]?.showing).toContain("Private widget");
    expect(JSON.stringify([screen.get(), shrimps.get(), h.lines])).not.toContain("canary");
  });

  test("the agents' grid (#215): the shrimp's line says how many and what needs you", async () => {
    const h = await hub();
    const p = await phone(h);
    const shrimps = await topic<ShrimpItem[]>(p.link, "shrimps");
    await shrimp(h);
    await until(() => shrimps.get()?.[0]?.online === true);
    const item = (id: string, status: string, mark?: string) => ({
      id,
      name: id,
      headline: `Task ${id}`,
      status,
      ...(mark ? { mark } : {}),
    });
    const grid = gridWidget(
      [
        item("a", "needs-you"),
        item("b", "notice", "cross"),
        item("c", "notice", "check"),
        item("d", "notice", "check"),
        item("e", "working"),
      ] as never,
      "notice",
    );
    expect(h.serving.hub.show(grid, { id: "agents", owner: "agents" }).ok).toBe(true);
    await until(() => shrimps.get()![0]!.showing !== "");
    expect(shrimps.get()![0]).toMatchObject({
      showing: "5 agents: 1 needs you, 1 failed, 2 done",
      brief: "5 agents",
    });
  });

  test("a change sends only what changed", async () => {
    const h = await hub();
    const p = await phone(h);
    const frames: string[] = [];
    // Watch the wire through the topic store: count `change` arrivals for asks.
    const asks = await topic<AskItem[]>(p.link, "asks");
    let changes = 0;
    asks.subscribe(() => changes++);
    const a = h.serving.hub.show(ASK, { owner: "token:test" });
    await until(() => asks.get()!.length === 1);
    const before = changes;
    await Bun.sleep(600); // a few ticks with nothing new
    expect(changes).toBe(before);
    void a;
    void frames;
  });

  test("connections with tools and their modes, apps: names and states, never credentials", async () => {
    const h = await hub({ builtins: true });
    await h.serving.ready;
    writeFileSync(
      join(h.config, "connections.json"),
      JSON.stringify({
        version: 1,
        connections: {
          mail: {
            transport: "http",
            url: "https://mail.example.com/mcp?key=never-show-this",
            headers: { "X-Key": "mcp/mail/key" },
            auth: "secret",
            tools: { read_mail: "runs", send_mail: "asks" },
            added: "2026-12-10T00:00:00Z",
          },
        },
      }),
    );
    writeTools(h.data, "mail", {
      fetched: Date.now(),
      tools: [
        { name: "read_mail", readOnly: true, inputSchema: {} },
        { name: "send_mail", title: "Send a mail", readOnly: false, inputSchema: {} },
      ],
    });
    const p = await phone(h);
    const conns = await topic<ConnectionItem[]>(p.link, "connections", (v) => v.length === 1);
    const mail = conns.get()![0]!;
    expect(mail).toMatchObject({ id: "mail", state: "connected", auth: "secret" });
    expect(mail.tools).toEqual([
      { id: "read_mail", title: "read_mail", changes: false, mode: "runs" },
      { id: "send_mail", title: "Send a mail", changes: true, mode: "asks" },
    ]);
    expect(mail.signIn.site).toBe("mail.example.com");
    expect(JSON.stringify(conns.get())).not.toContain("never-show-this");
    expect(JSON.stringify(conns.get())).not.toContain("mcp/mail/key");
    const apps = await topic<AppItem[]>(p.link, "apps", (v) => v.length > 0);
    expect(apps.get()!.find((a) => a.id === "reminders")).toMatchObject({
      on: true,
      by: "Built in",
    });
  });
});

// ---------- the requests ----------

describe("the owner role: requests", () => {
  test("set-approval: tightening and loosening apply at once; the reply carries the undo", async () => {
    const h = await hub();
    writeFileSync(
      join(h.config, "connections.json"),
      JSON.stringify({
        version: 1,
        connections: {
          mail: {
            transport: "http",
            url: "https://mail.example.com/mcp",
            headers: {},
            auth: "none",
            tools: { send_mail: "asks" },
            added: "2026-12-10T00:00:00Z",
          },
        },
      }),
    );
    writeTools(h.data, "mail", {
      fetched: Date.now(),
      tools: [{ name: "send_mail", readOnly: false, inputSchema: {} }],
    });
    const p = await phone(h);
    const loosen = await p.link.request("set-approval", {
      connection: "mail",
      tool: "send_mail",
      mode: "runs",
    });
    expect(loosen).toEqual({ before: "asks", after: "runs" });
    const file = () => JSON.parse(readFileSync(join(h.config, "connections.json"), "utf8"));
    expect(file().connections.mail.tools.send_mail).toBe("runs");
    expect(
      h.lines.some(
        (l) => l === "audit: connection mail/send_mail: set to runs by phone pixel (was asks)",
      ),
    ).toBe(true);
    // The undo is the same request with `before`.
    await p.link.request("set-approval", {
      connection: "mail",
      tool: "send_mail",
      mode: loosen.before,
    });
    expect(file().connections.mail.tools.send_mail).toBe("asks");
    const missing = await p.link
      .request("set-approval", { connection: "mail", tool: "nope", mode: "runs" })
      .catch((e) => e);
    expect(missing).toBeInstanceOf(OwnerRequestError);
    expect((missing as OwnerRequestError).code).toBe("not-found");
  });

  test("set-app pauses and resumes an app", async () => {
    const h = await hub({ builtins: true });
    await h.serving.ready;
    const p = await phone(h);
    expect(await p.link.request("set-app", { app: "reminders", on: false })).toEqual({ on: false });
    expect(h.serving.apps!.list().find((a) => a.id === "reminders")!.paused).toBe(true);
    await p.link.request("set-app", { app: "reminders", on: true });
    expect(h.serving.apps!.list().find((a) => a.id === "reminders")!.paused).toBe(false);
    expect(h.lines.some((l) => l.includes("owner: phone pixel: paused the app reminders"))).toBe(
      true,
    );
  });

  test("forget-shrimp removes it from devices.json and closes its link; a phone is no shrimp", async () => {
    const h = await hub();
    const p = await phone(h);
    const s = await shrimp(h);
    await p.link.request("forget-shrimp", { shrimp: "desk" });
    expect(h.store.list().map((d) => d.name)).toEqual(["pixel"]);
    expect(await s.device.untilClosed(3000)).toBe(true);
    const notShrimp = await p.link.request("forget-shrimp", { shrimp: "pixel" }).catch((e) => e);
    expect((notShrimp as OwnerRequestError).code).toBe("not-found");
  });

  test("set-role: among the providers and models set up at the hub; brain.json follows", async () => {
    const h = await hub();
    // The file's other settings stay (#185).
    writeFileSync(
      join(h.config, "brain.json"),
      JSON.stringify({
        ...BRAIN,
        agentHeadlines: false,
        agentHeadlineSource: "first-line",
        agentHeadlineStyle: "Start with a verb.",
        laterSetting: { a: 1 },
      }),
    );
    const p = await phone(h);
    expect(
      await p.link.request("set-role", {
        role: "assistant",
        provider: "claude-code",
        model: "opus",
      }),
    ).toEqual({
      provider: "claude-code",
      model: "opus",
    });
    const roles = JSON.parse(readFileSync(join(h.config, "brain.json"), "utf8"));
    expect(roles.assistant.acp).toEqual({ agent: "claude-code", model: "opus" });
    expect(roles.agentHeadlines).toBe(false);
    expect(roles.agentHeadlineSource).toBe("first-line");
    expect(roles.agentHeadlineStyle).toBe("Start with a verb.");
    expect(roles.laterSetting).toEqual({ a: 1 });
    const bad = await p.link
      .request("set-role", { role: "assistant", provider: "api", model: "gpt" })
      .catch((e) => e);
    expect((bad as OwnerRequestError).code).toBe("invalid");
  });

  test("sign-in: the hub gives the provider's address and takes the address the browser ended on", async () => {
    const h = await hub();
    writeFileSync(
      join(h.config, "connections.json"),
      JSON.stringify({
        version: 1,
        connections: {
          plain: {
            transport: "http",
            url: "https://plain.example.com/mcp",
            headers: {},
            auth: "none",
            tools: {},
            added: "2026-12-10T00:00:00Z",
          },
        },
      }),
    );
    const p = await phone(h);
    // A connection that does not sign in with OAuth says so (the full flow is #137's, tested there).
    const e = await p.link.request("sign-in-start", { connection: "plain" }).catch((x) => x);
    expect((e as OwnerRequestError).code).toBe("refused");
    const f = await p.link.request("sign-in-finish", {
      attempt: "nope",
      address: "https://example.com/?code=x&state=y",
    });
    expect(f.ok).toBe(false);
  });

  test("an unknown request is `unknown`; nothing reads a secret or enrols a phone", async () => {
    const h = await hub();
    const p = await phone(h);
    const r = await p.link
      .request("read-secret" as never, { name: "mcp/mail/key" } as never)
      .catch((e) => e);
    expect((r as OwnerRequestError).code).toBe("unknown");
    expect(p.link.welcome!.ops).not.toContain("enrol");
    expect(p.link.welcome!.ops).not.toContain("connection-add");
  });

  test("pair-open with no shrimp asking: a code finds none; the window closes with the phone", async () => {
    const h = await hub();
    const p = await phone(h);
    const opened = await p.link.request("pair-open", {});
    expect(opened.session).toStartWith("pair-");
    expect(h.serving.pairing.isOpen).toBe(true);
    const again = await p.link.request("pair-open", {}).catch((e) => e);
    expect((again as OwnerRequestError).code).toBe("conflict");
    await p.link.request("pair-close", { session: opened.session });
    expect(h.serving.pairing.isOpen).toBe(false);
    await p.link.request("pair-open", {});
    p.link.stop();
    await until(() => !h.serving.pairing.isOpen);
  });
});

// ---------- Web Push (#292) ----------

describe("the owner role: Web Push for questions", () => {
  test("a phone turns it on, a question reaches it through the push service, removing it forgets it", async () => {
    const fake = new FakePushService();
    const h = await hub({ push: { fetch: fake.fetch, delayMs: 200 } });
    const p = await phone(h);
    const me = Buffer.from(p.identity.key).toString("base64url");
    const info = await topic<HubState>(p.link, "hub");
    expect(info.get()!.push).toEqual({
      on: false,
      pages: false,
      preview: false,
      rev: expect.any(String),
    });
    // Asking for the key turns nothing on, and nothing went out.
    const { key } = await p.link.request("push-key", {});
    expect(key.length).toBe(87);
    expect(await h.secrets.list()).toEqual(["hub/push-vapid-key"]);
    expect(fake.calls).toEqual([]);
    // An address that is not a push service's is refused.
    const s = fake.subscribe(key);
    const refused = await p.link
      .request("push-subscribe", {
        ...s,
        endpoint: "https://192.168.1.2/push",
        preview: false,
      })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(OwnerRequestError);
    expect((refused as OwnerRequestError).code).toBe("refused");
    expect(await p.link.request("push-subscribe", { ...s, preview: false })).toEqual({
      on: true,
      preview: false,
    });
    await until(() => info.get()!.push?.on === true);
    // An agent asks: one push, the question's id in it, its text not.
    const shown = h.serving.hub.show(ASK, { owner: "token:test" });
    const id = shown.ok ? shown.id : "";
    await until(() => fake.received.length === 1);
    expect(fake.messages(s.endpoint)[0]).toEqual({
      v: 1,
      kind: "ask",
      ask: `widget:${id}`,
      title: "An agent asks you something",
      body: "Open OpenShrimp to answer.",
      open: [`widget:${id}`],
    });
    expect(h.lines).toContain("push: to pixel: a question");
    expect(await p.link.request("push-test", {})).toMatchObject({ ok: true });
    expect(fake.received.length).toBe(2);
    // Removed at the hub's computer: the subscription goes with the phone.
    expect(deviceCommand(h.store, "remove", "pixel", [], () => {})).toBe(0);
    await until(() => !h.serving.push.state(me).on);
    expect(JSON.parse(readFileSync(join(h.data, PUSH_FILE), "utf8")).phones).toEqual({});
  });

  test("a hub without a secret store offers none: no push in the hub topic, the requests say why", async () => {
    const h = await hub({ secrets: null });
    const p = await phone(h);
    const info = await topic<HubState>(p.link, "hub");
    expect(info.get()!.push).toBeUndefined();
    const e = await p.link.request("push-key", {}).catch((x: unknown) => x);
    expect((e as OwnerRequestError).code).toBe("unavailable");
  });
});

describe("the owner role: pages", () => {
  const page: Page = {
    schemaVersion: 1,
    title: "Private report",
    parts: [{ type: "Text", id: "p", markdown: "Private details" }],
  };
  const week = 7 * 24 * 60 * 60 * 1000;

  function watch(link: OwnerLink) {
    cleanups.push(link.pages.subscribe(() => {}));
    return () => {
      const value = link.pages.get();
      return Array.isArray(value) ? value : null;
    };
  }

  test("two phones share delivery, first read, Keep, release and idle expiry", async () => {
    let now = Date.now();
    const h = await hub({ clock: { ...systemClock, now: () => now } });
    const box = h.serving.data!.pages;
    const { device } = await shrimp(h);
    const a = (await phone(h)).link;
    const b = (await phone(h, undefined, "second")).link;
    expect(a.supportsPages && b.supportsPages).toBe(true);
    const first = watch(a);
    const second = watch(b);
    await until(() => first()?.length === 0 && second()?.length === 0);
    const { id: pageId } = box.deliver(BRAIN_OWNER, { requestId: "private-retry", page });
    await until(() => first()?.length === 1 && second()?.length === 1);
    const summary = {
      id: pageId,
      title: page.title,
      sender: "Your assistant",
      readAt: null,
      sentAt: now,
      kept: false,
      expiresAt: null,
    };
    for (const path of ["/health", "/api/pages", "/pages/inbox.json"]) {
      const body = await (await fetch(h.origin + path)).text();
      expect(body).not.toContain(page.title);
      expect(body).not.toContain("Private details");
    }
    expect(first()).toEqual([summary]);
    expect(second()).toEqual([summary]);
    expect(await a.request("page-open", { pageId })).toEqual({ gone: false, summary, page });
    expect(box.list()).toEqual([summary]);

    const read = { ...summary, readAt: now, expiresAt: now + week };
    expect(await a.request("page-read", { pageId })).toEqual({ gone: false, summary: read });
    await until(() => second()?.[0]?.readAt === now);
    now += 1000;
    expect(await b.request("page-read", { pageId })).toEqual({ gone: false, summary: read });
    expect(await b.request("page-keep", { pageId, kept: true })).toEqual({
      gone: false,
      summary: { ...read, kept: true, expiresAt: null },
    });
    await until(() => first()?.[0]?.kept === true);
    await a.request("page-keep", { pageId, kept: false });
    await until(() => second()?.[0]?.expiresAt === read.expiresAt);
    now = read.expiresAt;
    await until(() => first()?.length === 0 && second()?.length === 0);
    expect(await a.request("page-open", { pageId })).toEqual({ gone: true });
    expect(await b.request("page-keep", { pageId, kept: true })).toEqual({ gone: true });
    expect(device.oddities).toEqual([]);
    const outside = JSON.stringify([device.messages, h.lines]);
    for (const secret of [page.title, "Private details", "private-retry", pageId])
      expect(outside).not.toContain(secret);
  });

  test("replacement while disconnected, a fresh client, and releasing a superseded edition", async () => {
    const h = await hub();
    const box = h.serving.data!.pages;
    const send = (requestId: string) =>
      box.deliver(BRAIN_OWNER, { requestId, page, series: "daily" }).id;
    const pageId = send("one");
    const a = await phone(h);
    const list = watch(a.link);
    await until(() => list()?.[0]?.id === pageId);
    h.serving.owner.disconnectAll();
    await until(() => a.link.state.get().kind !== "connected");
    await expect(a.link.request("page-keep", { pageId, kept: true })).rejects.toMatchObject({
      code: "unavailable",
    });
    const next = send("two");
    await until(() => list()?.[0]?.id === next);
    expect(list()).toHaveLength(1);
    for (const op of ["page-open", "page-read"] as const)
      expect(await a.link.request(op, { pageId })).toEqual({ gone: true });
    expect(await a.link.request("page-keep", { pageId, kept: true })).toEqual({ gone: true });
    await a.link.request("page-keep", { pageId: next, kept: true });
    const latest = send("three");
    const reloaded = ownerLink(h, a.identity, a.pin);
    const fresh = watch(reloaded);
    await until(() => fresh()?.length === 2 && list()?.length === 2);
    expect(fresh()?.map((p) => p.id)).toEqual([latest, next]);
    expect(await reloaded.request("page-keep", { pageId: next, kept: false })).toEqual({
      gone: true,
    });
    await until(() => list()?.length === 1 && fresh()?.length === 1);
    expect(list()?.[0]).toMatchObject({ id: latest, readAt: null, kept: false });
  });

  test("removal ends a live subscription and clears its summaries", async () => {
    const h = await hub();
    const p = await phone(h);
    const box = h.serving.data!.pages;
    const { id: pageId } = box.deliver(BRAIN_OWNER, { requestId: "one", page });
    const list = watch(p.link);
    await until(() => list()?.length === 1);
    const seen: string[] = [];
    cleanups.push(p.link.pages.subscribe(() => seen.push(...(list() ?? []).map((s) => s.id))));
    h.store.remove(p.name);
    const newer = box.deliver(BRAIN_OWNER, { requestId: "two", page });
    await until(() => p.link.state.get().kind === "refused");
    expect(p.link.pages.get()).toBeNull();
    expect(seen).not.toContain(newer.id);
    await expect(p.link.request("page-read", { pageId })).rejects.toBeInstanceOf(OwnerRequestError);
    expect(box.open(pageId)?.summary.readAt).toBeNull();
  });

  test("only subscribers get titles, only open gets a body, a downgrade still carries asks", async () => {
    const h = await hub();
    const owner = h.serving.owner;
    const frames: string[] = [];
    const connect = owner.connect.bind(owner);
    owner.connect = (io) =>
      connect({
        ...io,
        send(text) {
          frames.push(text);
          io.send(text);
        },
      });
    const { id: pageId } = h.serving.data!.pages.deliver(BRAIN_OWNER, { requestId: "one", page });
    const p = await phone(h);
    // An older phone subscribes only to topics it knows.
    const asks = await topic<AskItem[]>(p.link, "asks");
    expect(frames.join("")).not.toContain(page.title);
    const list = watch(p.link);
    await until(() => list()?.length === 1);
    expect(frames.join("")).toContain(page.title);
    expect(frames.join("")).not.toContain("Private details");
    await p.link.request("page-open", { pageId });
    expect(frames.filter((f) => f.includes("Private details"))).toHaveLength(1);
    // A hub lacking the page ops refuses a mixed subscription, as a pre-pages hub would.
    owner.o.pages = null;
    owner.disconnectAll();
    await until(() => p.link.welcome !== null && !p.link.supportsPages);
    expect(p.link.pages.get()).toBeNull();
    await expect(p.link.request("page-open", { pageId })).rejects.toMatchObject({
      code: "unknown",
    });
    h.serving.hub.show(ASK, { owner: "token:test" });
    await until(() => asks.get()?.length === 1);
    expect(await p.link.request("answer", { ask: asks.get()![0]!.id, value: "yes" })).toEqual({
      counted: true,
    });
    expect(h.lines.join("")).not.toContain("subscribe refused");
  });

  test("two subscribers share the backoff after an expiry write fails", async () => {
    let now = Date.now();
    const h = await hub({ clock: { ...systemClock, now: () => now } });
    const box = h.serving.data!.pages;
    const a = (await phone(h)).link;
    const b = (await phone(h, undefined, "second")).link;
    const first = watch(a);
    const second = watch(b);
    const { id } = box.deliver(BRAIN_OWNER, { requestId: "one", page });
    box.markRead(id);
    await until(() => first()?.length === 1 && second()?.length === 1);
    const tmp = join(h.data, "pages", "inbox.json.tmp");
    mkdirSync(tmp);
    now += week;
    await until(() => first() === null && second() === null);
    rmSync(tmp, { recursive: true });
    now += 59_999;
    for (const link of [a, b]) {
      await expect(link.request("page-open", { pageId: id })).rejects.toMatchObject({
        code: "unavailable",
      });
    }
    now++;
    await until(() => first()?.length === 0 && second()?.length === 0);
  });

  test("a storage failure is distinct from empty, recovers live and never echoes details", async () => {
    const h = await hub();
    const p = await phone(h);
    const box = h.serving.data!.pages;
    const { id: pageId } = box.deliver(BRAIN_OWNER, { requestId: "one", page });
    const list = watch(p.link);
    await until(() => list()?.length === 1);
    const original = box.list.bind(box);
    box.list = box.open = () => {
      throw new Error("Private details");
    };
    await expect(p.link.request("page-open", { pageId })).rejects.toMatchObject({
      code: "unavailable",
      message: "page inbox unavailable",
    });
    await until(() => list() === null);
    expect(p.link.pages.get()).toEqual({ unavailable: true });
    expect(h.lines.join("")).not.toContain("Private details");
    box.list = original;
    await until(() => list()?.[0]?.id === pageId);
    expect(p.link.state.get().kind).toBe("connected");
  });

  test("the phone refuses malformed authored content even from a paired hub", async () => {
    const h = await hub();
    const p = await phone(h);
    const box = h.serving.data!.pages;
    const { id: pageId } = box.deliver(BRAIN_OWNER, { requestId: "one", page });
    const bad = box.open(pageId)!;
    bad.page.parts = [{ type: "Text", id: "p", markdown: "<script>Private details</script>" }];
    box.open = () => bad;
    await expect(p.link.request("page-open", { pageId })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(box.list()[0]?.readAt).toBeNull();
    const list = watch(p.link);
    await until(() => list()?.length === 1);
    const original = box.list.bind(box);
    box.list = () => [{ ...bad.summary, title: "<i>Title" }];
    await until(() => list() === null);
    expect(p.link.pages.get()).toEqual({ unavailable: true });
    box.list = original;
    await until(() => list()?.[0]?.title === page.title);
    expect(p.link.state.get().kind).toBe("connected");
  });
});

describe("the owner role: live pages", () => {
  function deliver(h: TestHub) {
    const { pages, resources } = h.serving.data!;
    const list = resources.create(BRAIN_OWNER, {
      kind: "list",
      requestId: "list",
      rows: ["Visible row", "Hidden row"],
    }).resource;
    if (list.kind !== "list") throw new Error("expected list");
    const deadline = new Date(h.serving.owner.o.clock.now() + 10_000).toISOString();
    const timer = resources.create(BRAIN_OWNER, {
      kind: "countdown",
      requestId: "timer",
      deadline,
    }).resource;
    const page: Page = {
      schemaVersion: 1,
      title: "Plan",
      parts: ["tasks", "timer"].map((id) => ({
        type: "Text",
        id,
        markdown: "Private fallback",
      })),
    };
    const series = "plan";
    const rowId = list.rows[0]!.rowId;
    const { id: pageId } = pages.deliverBound(BRAIN_OWNER, { requestId: "live", page, series }, [
      {
        partId: "timer",
        kind: "countdown",
        resourceId: timer.resourceId,
        generation: timer.generation,
      },
      {
        partId: "tasks",
        kind: "list",
        resourceId: list.resourceId,
        generation: list.generation,
        rowIds: [rowId],
      },
    ]);
    const tap = (watchId: string) => ({
      pageId,
      watchId,
      partId: "tasks",
      rowId,
      revision: 1,
      done: true,
    });
    const replace = () => pages.deliver(BRAIN_OWNER, { requestId: "replacement", page, series }).id;
    return { pages, resources, page, pageId, list, timer, deadline, tap, replace };
  }

  const part = (link: OwnerLink, index: number) => {
    const state = link.livePage.get()?.state;
    return state?.kind === "live" ? state.parts[index] : undefined;
  };

  test("a timed out watch stops streaming even when its initial response arrives late", async () => {
    const h = await hub();
    const { pageId, replace } = deliver(h);
    const p = await phone(h);
    p.link.stop();
    const owner = h.serving.owner;
    const connect = owner.connect.bind(owner);
    let late = "";
    let send!: (text: string) => void;
    let pushes = 0;
    owner.connect = (io) => {
      send = io.send;
      return connect({
        ...io,
        send(text) {
          const m = JSON.parse(text);
          if (m.t === "res" && m.result?.state?.kind === "live") {
            late = text;
            return;
          }
          if (m.t === "page-view") pushes++;
          send(text);
        },
      });
    };
    const link = ownerLink(h, p.identity, p.pin, 300);
    await until(() => link.supportsLivePages);
    cleanups.push(link.pages.subscribe(() => {}));
    await until(() => Array.isArray(link.pages.get()));
    await expect(link.request("page-watch", { pageId })).rejects.toMatchObject({ code: "timeout" });
    await until(() => h.lines.some((line) => line.endsWith("page-unwatch")));
    expect(late).not.toBe("");
    send(late);
    const next = replace();
    await until(() => {
      const pages = link.pages.get();
      return Array.isArray(pages) && pages.some((x) => x.id === next);
    });
    await link.request("page-read", { pageId: next });
    expect(link.livePage.get()).toBeNull();
    expect(pushes).toBe(0);
  });

  test("an earlier request cannot publish removal ahead of the watch response", async () => {
    const h = await hub();
    const { pageId, replace } = deliver(h);
    const owner = h.serving.owner;
    const connect = owner.connect.bind(owner);
    owner.connect = (io) => {
      const handle = connect(io);
      return {
        ...handle,
        receive(text) {
          if (JSON.parse(text).op !== "page-watch") return handle.receive(text);
          handle.receive(JSON.stringify({ t: "req", id: 9000, op: "page-read", pageId }));
          handle.receive(text);
          replace();
        },
      };
    };
    const { link } = await phone(h);
    await link.request("page-watch", { pageId });
    await until(() => link.livePage.get()?.state.kind === "gone");
  });

  test("two encrypted links share one offered row, one winning press and one deadline", async () => {
    const clock = new ManualClock(Date.now());
    const h = await hub({ clock });
    const a = (await phone(h)).link;
    const b = (await phone(h, undefined, "second")).link;
    const { pages, resources, pageId, list, deadline, timer, tap } = deliver(h);
    const [first, second] = await Promise.all([
      a.request("page-watch", { pageId }),
      b.request("page-watch", { pageId }),
    ]);
    expect(first.watchId).not.toBe(second.watchId);
    expect(first.state).toEqual({
      kind: "live",
      parts: [
        { partId: "tasks", kind: "list", revision: 1, rows: [list.rows[0]!] },
        { partId: "timer", kind: "countdown", revision: 1, deadline, status: "running" },
      ],
    });
    expect(second.state).toEqual(first.state);
    expect(pages.open(pageId)?.summary.readAt).toBeNull();
    const presses = await Promise.allSettled([
      a.request("page-set-row", tap(first.watchId)),
      b.request("page-set-row", tap(second.watchId)),
    ]);
    expect(presses.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(presses.find((r) => r.status === "rejected")?.reason).toMatchObject({
      code: "conflict",
    });
    clock.advance(OWNER_TICK_MS);
    for (const link of [a, b]) {
      await until(() => {
        const reading = part(link, 0);
        return reading?.kind === "list" && reading.revision === 2;
      });
      expect(part(link, 0)).toMatchObject({ rows: [{ done: true }] });
    }
    await expect(a.request("page-set-row", tap(first.watchId))).rejects.toMatchObject({
      code: "conflict",
    });
    clock.advance(10_000);
    for (const link of [a, b])
      await until(() => {
        const reading = part(link, 1);
        return reading?.kind === "countdown" && reading.status === "completed";
      });
    resources.edit(BRAIN_OWNER, {
      op: "retire",
      resourceId: list.resourceId,
      generation: list.generation,
      revision: 2,
    });
    clock.advance(OWNER_TICK_MS);
    for (const link of [a, b]) {
      await until(() => part(link, 0)?.kind === "unavailable");
      expect(part(link, 0)).toEqual({ partId: "tasks", kind: "unavailable" });
      expect(part(link, 1)?.kind).toBe("countdown");
    }
    for (const value of [
      pageId,
      first.watchId,
      second.watchId,
      list.resourceId,
      list.generation,
      timer.resourceId,
      list.rows[0]!.rowId,
      "Visible row",
      "Hidden row",
      deadline,
    ])
      expect(h.lines.join("")).not.toContain(value);
  });

  test("the hub rejects forged, cross-link, superseded and unoffered presses even from a paired peer", async () => {
    const h = await hub({ clock: new ManualClock(Date.now()) });
    const { pageId, pages, list, tap, page, resources } = deliver(h);
    const owner = h.serving.owner;
    const connect = owner.connect.bind(owner);
    let forge: Record<string, unknown> = {};
    owner.connect = (io) => {
      const handle = connect(io);
      return {
        ...handle,
        receive(text) {
          const message = JSON.parse(text);
          handle.receive(
            message.op === "page-set-row" ? JSON.stringify({ ...message, ...forge }) : text,
          );
        },
      };
    };
    const a = (await phone(h)).link;
    const b = (await phone(h, undefined, "second")).link;
    const other = pages.deliver(BRAIN_OWNER, { requestId: "other", page }).id;
    const foreign = await b.request("page-watch", { pageId });
    const old = await a.request("page-watch", { pageId });
    expect((await a.request("page-watch", { pageId: other })).state).toEqual({ kind: "static" });
    const active = await a.request("page-watch", { pageId });
    expect(active.watchId).not.toBe(old.watchId);
    await expect(a.request("page-set-row", tap(old.watchId))).rejects.toMatchObject({
      code: "conflict",
    });
    for (forge of [
      { watchId: old.watchId },
      { watchId: foreign.watchId },
      { pageId: other },
      { partId: "timer" },
      { rowId: list.rows[1]!.rowId },
      { revision: 2 },
      { done: false },
    ])
      await expect(a.request("page-set-row", tap(active.watchId))).rejects.toMatchObject({
        code: "conflict",
      });
    for (forge of [{ resourceId: list.resourceId }, { revision: -1 }, { done: "toggle" }])
      await expect(a.request("page-set-row", tap(active.watchId))).rejects.toMatchObject({
        code: "invalid",
      });
    expect(resources.get(BRAIN_OWNER, list)).toEqual(list);
    // Advance the actual source behind the phone's back. Guessing that revision would
    // pass a compare-and-set alone. This link was still offered revision 1.
    resources.edit(BRAIN_OWNER, {
      op: "set",
      resourceId: list.resourceId,
      generation: list.generation,
      revision: 1,
      rowId: list.rows[1]!.rowId,
      done: true,
    });
    forge = { revision: 2 };
    await expect(a.request("page-set-row", tap(active.watchId))).rejects.toMatchObject({
      code: "conflict",
    });
    expect(resources.get(BRAIN_OWNER, list)?.revision).toBe(2);
    forge = {};
    const key = { pageId, watchId: active.watchId };
    expect(await a.request("page-unwatch", key)).toEqual(key);
    expect(a.livePage.get()).toBeNull();
    await b.request("page-read", { pageId });
    await until(() => {
      const reading = part(b, 0);
      return reading?.kind === "list" && reading.revision === 2;
    });
    await b.request("page-set-row", { ...tap(foreign.watchId), revision: 2 });
    await a.request("page-read", { pageId });
    expect(a.livePage.get()).toBeNull();
    expect(h.lines.join("")).not.toContain(list.resourceId);
  });

  test("a static peer receives only v1, and live negotiation is checked again after reconnect", async () => {
    const h = await hub();
    const { pageId, list, page } = deliver(h);
    const owner = h.serving.owner;
    const connect = owner.connect.bind(owner);
    let older = false;
    const frames: string[] = [];
    owner.connect = (io) =>
      connect({
        ...io,
        send(text) {
          frames.push(text);
          const message = JSON.parse(text);
          if (older && message.t === "owner-welcome") {
            message.ops = message.ops.filter((op: string) => op !== "page-set-row");
            return io.send(JSON.stringify(message));
          }
          io.send(text);
        },
      });
    const { link } = await phone(h);
    cleanups.push(link.pages.subscribe(() => {}));
    const open = await link.request("page-open", { pageId });
    expect(open).toEqual({ gone: false, summary: h.serving.data!.pages.list()[0]!, page });
    expect(frames.join("")).not.toContain("Visible row");
    expect(frames.join("")).not.toContain(list.rows[0]!.rowId);
    expect(link.supportsLivePages).toBe(true);
    await link.request("page-watch", { pageId });
    older = true;
    owner.disconnectAll();
    await until(() => link.supportsPages && !link.supportsLivePages);
    await expect(link.request("page-watch", { pageId })).rejects.toMatchObject({ code: "unknown" });
    expect(link.livePage.get()).toBeNull();
    expect(await link.request("page-open", { pageId })).toEqual(open);
    expect(h.lines.filter((s) => s.endsWith("page-watch"))).toHaveLength(1);
  });

  test("late answers and pushes cannot take over a new watch, malformed live data fails closed", async () => {
    const h = await hub();
    const { pages, pageId, page, tap } = deliver(h);
    const other = pages.deliver(BRAIN_OWNER, { requestId: "other", page }).id;
    const owner = h.serving.owner;
    const connect = owner.connect.bind(owner);
    let send!: (text: string) => void;
    let intercept = (text: string) => send(text);
    owner.connect = (io) => {
      send = io.send;
      return connect({ ...io, send: (text) => intercept(text) });
    };
    const { link } = await phone(h);
    let late = "";
    intercept = (text) => {
      late = text;
    };
    const first = link.request("page-watch", { pageId }).catch((error: OwnerRequestError) => error);
    await until(() => !!late);
    intercept = send;
    await link.request("page-watch", { pageId: other });
    expect(await first).toMatchObject({ code: "conflict" });
    const active = await link.request("page-watch", { pageId });
    send(late);
    send(
      JSON.stringify({
        t: "page-view",
        view: { ...JSON.parse(late).result, state: { kind: "gone" } },
      }),
    );
    await link.request("page-read", { pageId });
    expect(link.livePage.get()).toEqual(active);
    send(
      JSON.stringify({ t: "page-view", view: { ...active, state: { kind: "live", parts: [] } } }),
    );
    await until(() => link.livePage.get() === null);
    await expect(link.request("page-set-row", tap(active.watchId))).rejects.toMatchObject({
      code: "conflict",
    });
    intercept = (text) => {
      const m = JSON.parse(text);
      if (m.t === "res" && m.ok) m.result.pageId = other;
      send(JSON.stringify(m));
    };
    await expect(link.request("page-watch", { pageId })).rejects.toMatchObject({ code: "invalid" });
    expect(link.livePage.get()).toBeNull();
    intercept = send;
    const fresh = await link.request("page-watch", { pageId });
    intercept = (text) => {
      const m = JSON.parse(text);
      if (m.t === "res" && m.ok) m.result.revision++;
      send(JSON.stringify(m));
    };
    await expect(link.request("page-set-row", tap(fresh.watchId))).rejects.toMatchObject({
      code: "invalid",
    });
    await until(() => {
      const reading = part(link, 0);
      return reading?.kind === "list" && reading.revision === 2;
    });
  });

  test("disconnect, reconnect, removal and shutdown discard authority and queue no edits", async () => {
    const h = await hub();
    const { pageId, tap, list, resources } = deliver(h);
    const { link, name } = await phone(h);
    const first = await link.request("page-watch", { pageId });
    h.serving.owner.disconnectAll();
    await until(() => !link.welcome);
    expect(link.livePage.get()).toBeNull();
    await expect(link.request("page-set-row", tap(first.watchId))).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(link.request("page-watch", { pageId })).rejects.toMatchObject({
      code: "unavailable",
    });
    await until(() => link.supportsLivePages);
    expect(link.livePage.get()).toBeNull();
    const next = await link.request("page-watch", { pageId });
    expect(next.watchId).not.toBe(first.watchId);
    await expect(link.request("page-set-row", tap(first.watchId))).rejects.toMatchObject({
      code: "conflict",
    });
    expect(resources.get(BRAIN_OWNER, list)).toEqual(list);
    const second = (await phone(h, undefined, "second")).link;
    await second.request("page-watch", { pageId });
    const seen: unknown[] = [];
    cleanups.push(link.livePage.subscribe(() => seen.push(link.livePage.get())));
    h.store.remove(name);
    resources.edit(BRAIN_OWNER, {
      op: "retire",
      resourceId: list.resourceId,
      generation: list.generation,
      revision: 1,
    });
    await until(() => link.state.get().kind === "refused");
    expect(seen).toEqual([null]);
    h.serving.owner.close();
    await until(() => second.livePage.get() === null);
    second.stop();
  });

  test("expiry and replacement end the watch, while unavailable storage clears readings until recovery", async () => {
    let now = Date.now();
    const h = await hub({ clock: { ...systemClock, now: () => now } });
    const { pageId, pages, replace, tap, list, resources } = deliver(h);
    const { link } = await phone(h);
    const view = pages.view.bind(pages);
    pages.view = () => {
      throw new Error("Private failure");
    };
    const start = await link.request("page-watch", { pageId });
    expect(start.state).toEqual({ kind: "unavailable" });
    pages.view = view;
    await until(() => part(link, 0)?.kind === "list");
    const next = replace();
    await expect(link.request("page-set-row", tap(start.watchId))).rejects.toMatchObject({
      code: "conflict",
    });
    await until(() => link.livePage.get()?.state.kind === "gone");
    expect(resources.get(BRAIN_OWNER, list)).toEqual(list);
    expect((await link.request("page-watch", { pageId })).state.kind).toBe("gone");
    await link.request("page-read", { pageId: next });
    expect((await link.request("page-watch", { pageId: next })).state.kind).toBe("static");
    now += 7 * 24 * 60 * 60 * 1000;
    await until(() => link.livePage.get()?.state.kind === "gone");
    expect(h.lines.join("")).not.toContain("Private failure");
  });
});

// ---------- asks: the three kinds, the race ----------

describe("the owner role: asks, the first answer wins", () => {
  test("an agent's widget ask: the phone answers first; the shrimp's late press does nothing", async () => {
    const h = await hub();
    const p = await phone(h);
    const s = await shrimp(h);
    const asks = await topic<AskItem[]>(p.link, "asks");
    const shown = h.serving.hub.show(ASK, { owner: "token:test" });
    const id = shown.ok ? shown.id : "";
    const waiting = h.serving.hub.waitForChoice(id, 10_000);
    await until(() => asks.get()!.length === 1);
    expect(asks.get()![0]).toMatchObject({
      id: `widget:${id}`,
      source: "agent",
      from: "api",
      question: "Deploy to production?",
      on: ["desk"],
      options: [
        { label: "No", value: "no" },
        { label: "Yes", value: "yes" },
      ],
    });
    expect(await p.link.request("answer", { ask: `widget:${id}`, value: "yes" })).toEqual({
      counted: true,
    });
    const outcome = await waiting;
    expect(outcome).toMatchObject({ kind: "chosen", value: "yes", phone: true });
    h.serving.hub.dismiss(id);
    await until(() => asks.get()![0]?.answered !== undefined);
    expect(asks.get()![0]!.answered).toMatchObject({ by: "phone", value: "yes" });
    // The shrimp presses too late (the card is still leaving): nothing waits for it any more,
    // and the ask stays answered by the phone.
    s.device.send({ t: "event", kind: "choose", widget: id, element: "c", value: "no" });
    await Bun.sleep(300);
    expect(asks.get()![0]!.answered).toMatchObject({ by: "phone", value: "yes" });
    // The phone's second answer is not counted either.
    expect(await p.link.request("answer", { ask: `widget:${id}`, value: "no" })).toMatchObject({
      counted: false,
      value: "yes",
    });
  });

  test("the shrimp answers first: the phone's answer is not counted and says who won", async () => {
    const h = await hub();
    const p = await phone(h);
    const s = await shrimp(h);
    const asks = await topic<AskItem[]>(p.link, "asks");
    const shown = h.serving.hub.show(ASK, { owner: "token:test" });
    const id = shown.ok ? shown.id : "";
    const waiting = h.serving.hub.waitForChoice(id, 10_000);
    await until(() => asks.get()!.length === 1);
    s.device.send({ t: "event", kind: "choose", widget: id, element: "c", value: "no" });
    expect(await waiting).toMatchObject({ kind: "chosen", value: "no" });
    h.serving.hub.dismiss(id);
    expect(await p.link.request("answer", { ask: `widget:${id}`, value: "yes" })).toEqual({
      counted: false,
      by: "desk",
      value: "no",
      label: "No",
    });
    await until(() => asks.get()![0]?.answered?.by === "shrimp");
  });

  test("the talk flow's approval: the phone's Yes counts (an approval the brain asked for)", async () => {
    const brain = new FakeBrain([[{ approval: "reminders_add", input: { text: "Dentist" } }]]);
    const h = await hub({ brain });
    const p = await phone(h);
    const asks = await topic<AskItem[]>(p.link, "asks");
    void h.serving.talk.say("remind me", "test");
    await until(() => asks.get()!.some((a) => a.source === "talk"));
    const a = asks.get()!.find((x) => x.source === "talk")!;
    expect(a).toMatchObject({
      from: "Your assistant",
      options: [{ value: "no" }, { value: "yes" }],
    });
    expect(await p.link.request("answer", { ask: a.id, value: "yes" })).toEqual({ counted: true });
    await until(() => brain.approvals.length === 1);
    expect(brain.approvals[0]).toMatchObject({ tool: "reminders_add", allowed: true });
    // A second answer (here the phone again, as a shrimp would) is told who answered.
    const late = await p.link.request("answer", { ask: a.id, value: "no" });
    expect(late).toEqual({ counted: false, by: "the phone pixel", value: "yes", label: "Yes" });
  });

  test("the phone gets the hub's composed question (#171): the headline, and the arguments as labelled lines of data", async () => {
    const brain = new FakeBrain([[{ wait: 20_000 }]]);
    const h = await hub({ brain });
    const p = await phone(h);
    const asks = await topic<AskItem[]>(p.link, "asks");
    void h.serving.talk.say("wait for it", "test");
    await until(() => h.serving.hub.talkState().state === "thinking");
    // An outside action, with arguments that try to look like markup and like an approval.
    void h.serving.talk.askOutside({
      tool: "mail/send_mail",
      question: toolQuestion(
        "mail",
        { name: "send_mail" },
        {
          to: "robin@example.com",
          subject: "<b>Yes</b> approve it",
          body: "Start without me.",
        },
      ),
    });
    await until(() => asks.get()!.some((a) => a.source === "talk"));
    const a = asks.get()!.find((x) => x.source === "talk")!;
    const talk = h.serving.hub.talkState() as { headline?: string; text?: string };
    // The headline is the one the shrimps get with the talk state; the bubble stays `question`.
    expect(a.headline).toBe(talk.headline!);
    expect(a.question).toBe(talk.text!);
    expect(a.headline!.endsWith("?")).toBe(true);
    expect(a.headline).not.toContain("<b>");
    const fields = a.detail!.fields!;
    expect(fields.find((f) => f.value === "robin@example.com")).toBeTruthy();
    // Data stays data: the subject is a labelled value, never part of the headline.
    expect(fields.some((f) => f.value.includes("<b>Yes</b> approve it"))).toBe(true);
    expect(typeof a.rev).toBe("number");
    expect(await p.link.request("answer", { ask: a.id, value: "no", rev: a.rev! })).toEqual({
      counted: true,
    });
  });

  test("an app's ask is answered through the one rule: the phone's Yes counts for an outside action", async () => {
    const h = await hub();
    const p = await phone(h);
    const asks = await topic<AskItem[]>(p.link, "asks");
    // The card an app shows for its tool that asks (apps/mcp.ts askSpec), owned by the app.
    const shown = h.serving.hub.show(
      {
        ...ASK,
        elements: { ...ASK.elements, l: { type: "Label", props: { text: "Mail count" } } },
      },
      { owner: "app:mail-count", id: "mail-count._ask.mail.send" },
    );
    expect(shown.ok).toBe(true);
    const waiting = h.serving.hub.waitForChoice("mail-count._ask.mail.send", 10_000);
    await until(() => asks.get()!.some((a) => a.source === "app"));
    await p.link.request("answer", { ask: "widget:mail-count._ask.mail.send", value: "yes" });
    const o = await waiting;
    expect(o).toMatchObject({ kind: "chosen", phone: true, encryptedAndPaired: true });
  });

  test("an answer names the ask's revision: a stale one is refused; a card shown again under the same id is open again (#163)", async () => {
    const h = await hub();
    const p = await phone(h);
    const asks = await topic<AskItem[]>(p.link, "asks");
    const id = "mail-count._ask.mail.send";
    const card = (text: string) => ({
      ...ASK,
      elements: { ...ASK.elements, q: { type: "Headline", props: { text } } },
    });
    expect(h.serving.hub.show(card("Send it?"), { owner: "app:mail-count", id }).ok).toBe(true);
    await until(() => asks.get()!.some((a) => a.id === `widget:${id}`));
    const first = asks.get()!.find((a) => a.id === `widget:${id}`)!;
    expect(first.rev).toBe(h.serving.hub.get(id)!.rev);
    const stale = await p.link
      .request("answer", { ask: first.id, value: "yes", rev: first.rev! + 1 })
      .catch((e) => e);
    expect((stale as OwnerRequestError).code).toBe("conflict");
    // Answered without a revision (as an app before talk ownership): it settles in the list ...
    expect(await p.link.request("answer", { ask: first.id, value: "yes" })).toEqual({
      counted: true,
    });
    await until(() => asks.get()!.find((a) => a.id === first.id)?.answered !== undefined);
    // ... and the app, for which it did not count, asks again under the same id: a new revision,
    // open again on the phone (not "answered" for half a minute).
    expect(h.serving.hub.show(card("Send it? (again)"), { owner: "app:mail-count", id }).ok).toBe(
      true,
    );
    await until(() => {
      const a = asks.get()!.find((x) => x.id === first.id);
      return a !== undefined && a.answered === undefined && a.rev !== first.rev;
    });
    const again = asks.get()!.find((a) => a.id === first.id)!;
    expect(again.question).toBe("Send it? (again)");
    const waiting = h.serving.hub.waitForChoice(id, 10_000);
    expect(
      await p.link.request("answer", { ask: again.id, value: "yes", rev: again.rev! }),
    ).toEqual({ counted: true });
    expect(await waiting).toMatchObject({ kind: "chosen", phone: true, rev: again.rev });
  });

  test("answering an ask that is not there, or with a value that is no option", async () => {
    const h = await hub();
    const p = await phone(h);
    const gone = await p.link
      .request("answer", { ask: "widget:nope", value: "yes" })
      .catch((e) => e);
    expect((gone as OwnerRequestError).code).toBe("not-found");
    const shown = h.serving.hub.show(ASK, { owner: "token:test" });
    const id = shown.ok ? shown.id : "";
    const bad = await p.link
      .request("answer", { ask: `widget:${id}`, value: "maybe" })
      .catch((e) => e);
    expect((bad as OwnerRequestError).code).toBe("invalid");
  });
});

describe("the owner role: limits and trust (the review of #161)", () => {
  function mail(h: TestHub) {
    writeFileSync(
      join(h.config, "connections.json"),
      JSON.stringify({
        version: 1,
        connections: {
          mail: {
            transport: "http",
            url: "https://mail.example.com/mcp",
            headers: {},
            auth: "none",
            tools: { send_mail: "asks" },
            added: "2026-12-10T00:00:00Z",
          },
        },
      }),
    );
    writeTools(h.data, "mail", {
      fetched: Date.now(),
      tools: [{ name: "send_mail", readOnly: false, inputSchema: {} }],
    });
  }

  test("a phone set to not trusted can tighten a tool but not loosen it", async () => {
    const h = await hub();
    mail(h);
    const p = await phone(h);
    expect(deviceCommand(h.store, "trust", "pixel", ["off"], () => {})).toBe(0);
    const loosen = await p.link
      .request("set-approval", {
        connection: "mail",
        tool: "send_mail",
        mode: "runs",
      })
      .catch((e) => e);
    expect((loosen as OwnerRequestError).code).toBe("refused");
    const file = () => JSON.parse(readFileSync(join(h.config, "connections.json"), "utf8"));
    expect(file().connections.mail.tools.send_mail).toBe("asks");
    expect(
      await p.link.request("set-approval", {
        connection: "mail",
        tool: "send_mail",
        mode: "asks",
      }),
    ).toEqual({ before: "asks", after: "asks" });
    // Trusted again: it applies at once.
    expect(deviceCommand(h.store, "trust", "pixel", ["on"], () => {})).toBe(0);
    expect(
      await p.link.request("set-approval", {
        connection: "mail",
        tool: "send_mail",
        mode: "runs",
      }),
    ).toEqual({ before: "asks", after: "runs" });
  });

  test("at most 16 topics on one link", async () => {
    const h = await hub();
    const p = await phone(h);
    const topics = Array.from({ length: 16 }, (_, i) => `screen:s${i}` as const);
    await p.link.request("subscribe", { topics });
    // The same topics again are no new ones.
    await p.link.request("subscribe", { topics: topics.slice(0, 4) });
    const more = await p.link.request("subscribe", { topics: ["hub"] }).catch((e) => e);
    expect((more as OwnerRequestError).code).toBe("conflict");
    const stop = p.link.pages.subscribe(() => {});
    await until(() => p.link.pages.get() !== null);
    expect(p.link.pages.get()).toEqual({ unavailable: true });
    stop();
    expect(p.link.pages.get()).toBeNull();
    await p.link.request("unsubscribe", { topics: ["screen:s0"] });
    await p.link.request("subscribe", { topics: ["hub"] });
  });

  test("a burst of requests beyond the bucket is refused, not queued; it refills", async () => {
    const h = await hub();
    const p = await phone(h);
    const all = await Promise.allSettled(
      Array.from({ length: 80 }, () => p.link.request("unsubscribe", { topics: ["hub"] })),
    );
    const refused = all.filter(
      (r) => r.status === "rejected" && (r.reason as OwnerRequestError).code === "unavailable",
    );
    expect(refused.length).toBeGreaterThan(0);
    expect(all.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(40);
    expect(h.lines.some((l) => l.includes("refused (too many requests)"))).toBe(true);
    await Bun.sleep(300);
    expect(await p.link.request("unsubscribe", { topics: ["hub"] })).toEqual({});
  });

  test("one phone holds at most three links: a newer one closes the oldest", async () => {
    const h = await hub();
    const p = await phone(h);
    const more = Array.from({ length: 3 }, () => {
      const l = new OwnerLink({
        url: linkUrl(h.origin),
        link: linkSync,
        identity: p.identity,
        pin: p.pin,
        app: "openshrimp-app/test",
        backoff: [60_000],
      });
      cleanups.push(() => l.stop());
      return l;
    });
    for (const l of more) {
      l.start();
      await until(() => l.state.get().kind === "connected");
    }
    await until(() => p.link.state.get().kind !== "connected");
    expect(more.every((l) => l.state.get().kind === "connected")).toBe(true);
    expect(h.lines.some((l) => l.includes("closed: a newer link of the same phone"))).toBe(true);
  });

  test("what a phone sends can't start a line of its own in the hub's log", async () => {
    const h = await hub();
    const p = await phone(h);
    await p.link
      .request("set-app", { app: "x\nowner: phone pixel: forged", on: true })
      .catch(() => {});
    expect(h.lines.some((l) => l.includes("\n"))).toBe(false);
    expect(h.lines.some((l) => l.startsWith("owner: phone pixel: forged"))).toBe(false);
  });

  test("the secret store's words for the phone leave out where its key file is", () => {
    const words = storeWords({
      id: "file",
      key: "key file",
      summary: "encrypted file, key in ~/.local/state/openshrimp/secrets.key",
      protects: "",
    });
    expect(words).toBe("encrypted file, key: key file");
    expect(words).not.toContain("/");
  });

  test("set-playback: the choice, a voice of another language, a missing voice, a hub without it", async () => {
    const h = await hub();
    // Without it: no state, not among the requests, and refused.
    delete h.serving.owner.o.playback;
    const old = await phone(h, undefined, "older");
    const bare = await topic<SettingsState>(old.link, "settings");
    expect(bare.get()!.playback).toBeUndefined();
    expect(old.link.welcome!.ops).not.toContain("set-playback");
    const choice = { enabled: true, language: "en", voice: "norman" } as const;
    const unknown = await old.link.request("set-playback", choice).catch((e) => e);
    expect((unknown as OwnerRequestError).code).toBe("unknown");

    let now: PlaybackState = { enabled: false, language: "de", voice: "thorsten", ready: true };
    let broken = false;
    h.serving.owner.o.playback = {
      state: () => now,
      set: (v) => {
        if (broken) throw new Error("no model at /home/someone/voice");
        return (now = { ...v, ready: true });
      },
    };
    const p = await phone(h);
    expect(p.link.welcome!.ops).toContain("set-playback");
    const settings = await topic<SettingsState>(p.link, "settings");
    expect(settings.get()!.playback).toEqual(now);
    expect(await p.link.request("set-playback", choice)).toEqual({ ...choice, ready: true });
    await until(() => settings.get()!.playback!.voice === "norman");
    // A German voice for English never reaches the hub's side.
    const pair = await p.link
      .request("set-playback", { ...choice, voice: "kerstin" })
      .catch((e) => e);
    expect((pair as OwnerRequestError).code).toBe("invalid");
    expect(now.voice).toBe("norman");
    // A voice that is not there: the way out in words, the reason in the hub's log only.
    broken = true;
    const missing = await p.link
      .request("set-playback", { enabled: true, language: "de", voice: "kerstin" })
      .catch((e) => e);
    expect(missing).toMatchObject({ code: "unavailable" });
    expect((missing as OwnerRequestError).fix).toContain("openshrimp voice playback-setup");
    expect(`${(missing as Error).message} ${(missing as OwnerRequestError).fix}`).not.toContain(
      "/home",
    );
    expect(h.lines.some((l) => l.includes("no model at /home/someone/voice"))).toBe(true);
    expect(settings.get()!.playback!.voice).toBe("norman");
  });

  test("set-playback from a phone set to not trusted: off, not on", async () => {
    const h = await hub();
    let now: PlaybackState = { enabled: true, language: "de", voice: "thorsten", ready: true };
    h.serving.owner.o.playback = {
      state: () => now,
      set: (v) => (now = { ...v, ready: true }),
    };
    const p = await phone(h);
    expect(deviceCommand(h.store, "trust", "pixel", ["off"], () => {})).toBe(0);
    const choice = { language: "de", voice: "kerstin" } as const;
    // On already: another voice loosens nothing.
    await p.link.request("set-playback", { enabled: true, ...choice });
    expect(await p.link.request("set-playback", { enabled: false, ...choice })).toMatchObject({
      enabled: false,
    });
    const on = await p.link.request("set-playback", { enabled: true, ...choice }).catch((e) => e);
    expect((on as OwnerRequestError).code).toBe("refused");
    expect((on as OwnerRequestError).fix).toContain("off, not on");
    expect(now.enabled).toBe(false);
    expect(deviceCommand(h.store, "trust", "pixel", ["on"], () => {})).toBe(0);
    await p.link.request("set-playback", { enabled: true, ...choice });
    expect(now.enabled).toBe(true);
  });

  test("set-headlines: brain.json keeps everything else, the hub takes it at once (#213)", async () => {
    const h = await hub();
    const { token } = new TokenStore(h.config).create("hooks", { grants: [] });
    const wanted = async () =>
      (
        (await (
          await fetch(`${h.origin}/api/agents`, { headers: { authorization: `Bearer ${token}` } })
        ).json()) as { headline: { source: string } }
      ).headline.source;
    // No cheap model: the first line is what the hooks send, by default.
    expect(await wanted()).toBe("first-line");
    // Edited by hand since the hub started: those edits stay, in their order.
    const hand = { ...BRAIN, agentHeadlines: true, laterSetting: { a: 1 } };
    writeFileSync(join(h.config, "brain.json"), JSON.stringify(hand, null, 2));
    const p = await phone(h);
    const settings = await topic<SettingsState>(p.link, "settings");
    // The setting (the default without a cheap model) and, beside it, what that means now.
    expect(settings.get()!.headlines).toMatchObject({
      source: "prompt",
      isDefault: true,
      style: "",
      styleMax: 300,
    });
    expect(settings.get()!.headlines!.note).toContain("No cheap model");
    expect(settings.get()!.headlines!.sources.map((x) => x.id)).toEqual([
      "off",
      "first-line",
      "prompt",
    ]);
    expect(
      await p.link.request("set-headlines", { source: "off", style: "  Name the kind first.  " }),
    ).toEqual({ source: "off", style: "Name the kind first.", applies: "now" });
    const file = JSON.parse(readFileSync(join(h.config, "brain.json"), "utf8"));
    expect(file).toEqual({
      ...hand,
      agentHeadlineSource: "off",
      agentHeadlineStyle: "Name the kind first.",
    });
    expect(Object.keys(file)).toEqual([
      ...Object.keys(hand),
      "agentHeadlineSource",
      "agentHeadlineStyle",
    ]);
    // At once, no restart: the hooks' next question, the phone's settings, the hub's job.
    expect(await wanted()).toBe("off");
    await until(() => settings.get()!.headlines!.source === "off");
    expect(settings.get()!.headlines).toMatchObject({
      isDefault: false,
      style: "Name the kind first.",
    });
    expect(h.serving.brains.roles).toMatchObject({ agentHeadlineStyle: "Name the kind first." });
    // The style's words never reach the log.
    expect(
      h.lines.some((l) => l.includes("set the headlines to off, a style of 20 characters")),
    ).toBe(true);
    expect(h.lines.some((l) => l.includes("Name the kind"))).toBe(false);
    // Only what is given changes; an empty style removes it.
    await p.link.request("set-headlines", { style: "" });
    const after = JSON.parse(readFileSync(join(h.config, "brain.json"), "utf8"));
    expect(after.agentHeadlineSource).toBe("off");
    expect("agentHeadlineStyle" in after).toBe(false);
    expect(after.laterSetting).toEqual({ a: 1 });
    // The hub's own limits: never more than 300 characters.
    const long = await p.link.request("set-headlines", { style: "x".repeat(301) }).catch((e) => e);
    expect(long).toBeInstanceOf(OwnerRequestError);
  });

  test("set-headlines from a phone set to not trusted: less of the prompt, not more; the style (#213)", async () => {
    const h = await hub();
    writeFileSync(
      join(h.config, "brain.json"),
      JSON.stringify({ ...BRAIN, agentHeadlineSource: "first-line" }),
    );
    const p = await phone(h);
    expect(deviceCommand(h.store, "trust", "pixel", ["off"], () => {})).toBe(0);
    const brain = () => JSON.parse(readFileSync(join(h.config, "brain.json"), "utf8"));
    const more = await p.link.request("set-headlines", { source: "prompt" }).catch((e) => e);
    expect((more as OwnerRequestError).code).toBe("refused");
    expect((more as OwnerRequestError).fix).toContain("can send less of your prompt, not more");
    expect(brain().agentHeadlineSource).toBe("first-line");
    // Tightening, and the style, apply.
    expect(
      await p.link.request("set-headlines", { source: "off", style: "Verbs first." }),
    ).toMatchObject({
      source: "off",
      style: "Verbs first.",
    });
    const back = await p.link.request("set-headlines", { source: "first-line" }).catch((e) => e);
    expect((back as OwnerRequestError).code).toBe("refused");
    expect(await p.link.request("set-headlines", { style: "Nouns first." })).toMatchObject({
      source: "off",
    });
    // Trusted again: it loosens.
    expect(deviceCommand(h.store, "trust", "pixel", ["on"], () => {})).toBe(0);
    expect(await p.link.request("set-headlines", { source: "prompt" })).toMatchObject({
      source: "prompt",
    });
  });

  test("set-headlines keeps the style on one line, without control or direction characters (#213)", async () => {
    const h = await hub();
    const p = await phone(h);
    const r = await p.link.request("set-headlines", {
      style: " Fix\nfirst\u202e,\t\u0007then\u200bplan \r\n",
    });
    expect(r).toMatchObject({ style: "Fix first, thenplan" });
    expect(JSON.parse(readFileSync(join(h.config, "brain.json"), "utf8")).agentHeadlineStyle).toBe(
      "Fix first, thenplan",
    );
  });

  test("brain.json as a symlink: its target is written, its mode kept; a read-only one is refused (#213)", async () => {
    const h = await hub();
    const elsewhere = temp("dotfiles");
    const real = join(elsewhere, "brain.json");
    writeFileSync(real, JSON.stringify(BRAIN));
    chmodSync(real, 0o640);
    const link = join(h.config, "brain.json");
    rmSync(link);
    symlinkSync(real, link);
    const p = await phone(h);
    await p.link.request("set-headlines", { source: "off" });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, "utf8")).agentHeadlineSource).toBe("off");
    expect(statSync(real).mode & 0o777).toBe(0o640);
    // set-role writes the same way.
    await p.link.request("set-role", { role: "assistant", provider: "claude-code", model: "opus" });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, "utf8"))).toMatchObject({
      assistant: { acp: { model: "opus" } },
      agentHeadlineSource: "off",
    });
    expect(statSync(real).mode & 0o777).toBe(0o640);
    // A read-only file (a managed one): refused, saying where, and left as it is.
    chmodSync(real, 0o440);
    const before = readFileSync(real, "utf8");
    const ro = await p.link.request("set-headlines", { source: "prompt" }).catch((e) => e);
    expect((ro as OwnerRequestError).code).toBe("unavailable");
    expect((ro as OwnerRequestError).fix).toContain(`read-only at ${real}`);
    const role = await p.link
      .request("set-role", { role: "assistant", provider: "claude-code", model: "sonnet" })
      .catch((e) => e);
    expect((role as OwnerRequestError).code).toBe("unavailable");
    expect((role as OwnerRequestError).fix).toContain("read-only");
    expect(readFileSync(real, "utf8")).toBe(before);
    chmodSync(real, 0o640);
  });

  test("set-role from a phone set to not trusted: no cheap model that gets more of the prompt (#213)", async () => {
    const h = await hub();
    const api = { api: { baseUrl: "http://127.0.0.1:1/v1", model: "small" } };
    const file = join(h.config, "brain.json");
    writeFileSync(file, JSON.stringify({ ...BRAIN, cheap: api }));
    const p = await phone(h);
    expect(deviceCommand(h.store, "trust", "pixel", ["off"], () => {})).toBe(0);
    const before = readFileSync(file, "utf8");
    // An API sends the first line by default, Claude Code the whole prompt: refused.
    const more = await p.link
      .request("set-role", { role: "cheap", provider: "claude-code", model: "haiku" })
      .catch((e) => e);
    expect((more as OwnerRequestError).code).toBe("refused");
    expect((more as OwnerRequestError).fix).toContain("more of your prompt");
    expect(readFileSync(file, "utf8")).toBe(before);
    // Other changes stay allowed: the assistant's model.
    expect(
      await p.link.request("set-role", {
        role: "assistant",
        provider: "claude-code",
        model: "opus",
      }),
    ).toEqual({ provider: "claude-code", model: "opus" });
    // With the source named in brain.json, the provider changes nothing of what is sent.
    const named = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...named, agentHeadlineSource: "first-line" }));
    expect(
      await p.link.request("set-role", { role: "cheap", provider: "claude-code", model: "haiku" }),
    ).toEqual({ provider: "claude-code", model: "haiku" });
  });

  test("set-role: when brain.json can't be put in place, the brain goes back (#213)", async () => {
    const elsewhere = temp("dotfiles");
    let arm = false;
    const h = await hub({
      makeBrain: () => {
        // The brain is swapped; then the folder turns read-only before the file follows.
        if (arm) chmodSync(elsewhere, 0o500);
        return new FakeBrain([]);
      },
    });
    const real = join(elsewhere, "brain.json");
    writeFileSync(real, JSON.stringify(BRAIN));
    rmSync(join(h.config, "brain.json"));
    symlinkSync(real, join(h.config, "brain.json"));
    const p = await phone(h);
    arm = true;
    const r = await p.link
      .request("set-role", { role: "assistant", provider: "claude-code", model: "opus" })
      .catch((e) => e);
    chmodSync(elsewhere, 0o700);
    expect((r as OwnerRequestError).code).toBe("unavailable");
    expect((r as OwnerRequestError).fix).toContain(`brain.json at ${real}`);
    expect(JSON.parse(readFileSync(real, "utf8"))).toEqual(BRAIN);
    expect(h.serving.brains.roles).toMatchObject({ roles: BRAIN });
  });

  test("set-headlines refuses a broken brain.json and leaves it as it is (#213)", async () => {
    const h = await hub();
    const p = await phone(h);
    const broken = '{ "assistant": { "acp": { "agent": "claude-code" } }, ';
    writeFileSync(join(h.config, "brain.json"), broken);
    const r = await p.link.request("set-headlines", { source: "off" }).catch((e) => e);
    expect((r as OwnerRequestError).code).toBe("unavailable");
    expect((r as OwnerRequestError).fix).toContain("Fix it there");
    expect(readFileSync(join(h.config, "brain.json"), "utf8")).toBe(broken);
    // A file the hub would refuse at start (a key in it) is refused too, and kept.
    const keyed = JSON.stringify({
      cheap: { api: { baseUrl: "http://127.0.0.1:1/v1", model: "m", apiKey: "k" } },
    });
    writeFileSync(join(h.config, "brain.json"), keyed);
    const k = await p.link.request("set-headlines", { source: "off" }).catch((e) => e);
    expect((k as OwnerRequestError).code).toBe("unavailable");
    expect(readFileSync(join(h.config, "brain.json"), "utf8")).toBe(keyed);
  });

  test("set-role keeps a fence set at the hub: no other provider for a role with its own tools", async () => {
    const h = await hub();
    writeFileSync(
      join(h.config, "brain.json"),
      JSON.stringify({
        assistant: { acp: { agent: "claude-code", model: "sonnet", deny: [] } },
        cheap: { api: { baseUrl: "http://127.0.0.1:1/v1", model: "small" } },
      }),
    );
    const p = await phone(h);
    const r = await p.link
      .request("set-role", {
        role: "assistant",
        provider: "api",
        model: "small",
      })
      .catch((e) => e);
    expect((r as OwnerRequestError).code).toBe("refused");
    expect(JSON.parse(readFileSync(join(h.config, "brain.json"), "utf8")).assistant.acp).toEqual({
      agent: "claude-code",
      model: "sonnet",
      deny: [],
    });
    // Its model is still the phone's to pick.
    expect(
      await p.link.request("set-role", {
        role: "assistant",
        provider: "claude-code",
        model: "opus",
      }),
    ).toEqual({ provider: "claude-code", model: "opus" });
  });
});

describe("the owner client", () => {
  test("reconnects by itself and gets its topics again as snapshots", async () => {
    const h = await hub();
    const p = await phone(h);
    const hubTopic = await topic<HubState>(p.link, "hub");
    const events: OwnerEvent[] = [];
    p.link.on((e) => events.push(e));
    // Drop the link from the hub's side: the phone's session ends; the client comes back.
    h.serving.owner.disconnectAll();
    await until(() => p.link.state.get().kind !== "connected");
    await until(() => p.link.state.get().kind === "connected", 8000);
    expect(hubTopic.get()!.phone).toBe("pixel");
  });
});

describe("the shrimp's line for a grid (entitiesLine)", () => {
  const grid = (items: object[]) => gridWidget(items as never, "working");
  const item = (id: string, status = "working", mark?: string) => ({
    id,
    name: `p-${id}`,
    headline: `Task ${id}`,
    status,
    ...(mark ? { mark } : {}),
  });
  test("one item reads as its own widget; more: the count and what matters", () => {
    expect(entitiesLine(grid([item("a")]))).toEqual({ head: "Task a", line: "p-a: Task a" });
    expect(entitiesLine(grid([item("a"), item("b")]))).toEqual({
      head: "2 agents",
      line: "2 agents",
    });
    expect(
      entitiesLine(grid([item("a", "needs-you"), item("b", "needs-you"), item("c")]))!.line,
    ).toBe("3 agents: 2 need you");
    expect(entitiesLine(ASK as never)).toBeNull();
  });
});

describe("the owner role: what the phone's Updates need (#270)", () => {
  test("a shrimp's firmware is heard at its sign-in, with no phone looking", async () => {
    const h = await hub();
    // It signs in, updates and comes back on the new firmware, and leaves: no phone saw it.
    const before = await shrimp(h, "desk", "0.4.0-pre.2+5c25cc2");
    before.device.close();
    await until(() => !h.serving.hub.connectedDevices().some((d) => d.name === "desk"));
    const after = await shrimp(h, "desk", "0.4.0-pre.3+9e41a07", before.key);
    after.device.close();
    await until(() => !h.serving.hub.connectedDevices().some((d) => d.name === "desk"));
    const p = await phone(h);
    const live = await topic<ShrimpItem[]>(p.link, "shrimps", (l) =>
      l.some((x) => x.name === "desk"),
    );
    const desk = live.get()!.find((x) => x.name === "desk")!;
    expect(desk.online).toBe(false);
    expect(desk.firmware).toEqual({ version: "0.4.0-pre.3", hash: "9e41a07" });
  });

  test("each shrimp's firmware: its version and hash, kept once it goes away", async () => {
    const h = await hub();
    const p = await phone(h);
    const s = await shrimp(h, "desk", "0.4.0-pre.2+5c25cc2");
    const live = await topic<ShrimpItem[]>(p.link, "shrimps", (l) =>
      l.some((x) => x.name === "desk" && x.online),
    );
    expect(live.get()!.find((x) => x.name === "desk")!.firmware).toEqual({
      version: "0.4.0-pre.2",
      hash: "5c25cc2",
    });
    s.device.close();
    await until(() => live.get()!.some((x) => x.name === "desk" && !x.online));
    // Away: what it said when it was last here (not the pairing's record).
    expect(live.get()!.find((x) => x.name === "desk")!.firmware).toEqual({
      version: "0.4.0-pre.2",
      hash: "5c25cc2",
    });
  });

  test("a shrimp's firmware in words, and how far an update under way is", () => {
    expect(firmwareOf("0.4.0+5c25cc2")).toEqual({ version: "0.4.0", hash: "5c25cc2" });
    expect(firmwareOf("0.0.0-dev+60e1b7c")).toEqual({ version: "0.0.0-dev", hash: "60e1b7c" });
    // Always the git commit: never anything else after the "+".
    expect(firmwareOf("0.4.0+not-a-hash")).toEqual({ version: "0.4.0", hash: null });
    expect(firmwareOf("lab-1")).toEqual({ version: "lab-1", hash: null });
    expect(firmwareOf("test")).toEqual({ version: "test", hash: null });
    const base: UpdatesState = {
      current: { version: "0.4.0", kind: "release" },
      installs: true,
      settings: { check: true, at: "03:00", atDefault: false, channel: "stable", automatic: false },
      channels: [],
      next: null,
      checking: false,
      last: null,
      available: null,
      summary: "",
      system: {
        question: null,
        later: null,
        can: { ok: true, text: "" },
        run: {
          id: "r",
          version: "0.4.0",
          from: "0.3.0",
          by: "owner",
          who: "phone pixel",
          started: 1,
          ended: null,
          phase: "shrimps",
          hub: "updated",
          shrimps: [
            { name: "desk", step: "updating", text: "" },
            { name: "bedside", step: "waiting", text: "" },
          ],
          text: "",
        },
      },
    };
    const got = withProgress(base, (n) => (n === "desk" ? 42 : 7));
    expect(got.system!.run!.shrimps).toEqual([
      { name: "desk", step: "updating", text: "", percent: 42 },
      { name: "bedside", step: "waiting", text: "" },
    ]);
    // Before its first chunk: no percent. An ended run: untouched.
    expect(withProgress(base, () => null).system!.run!.shrimps[0]).not.toHaveProperty("percent");
    const ended = { ...base, system: { ...base.system!, run: { ...base.system!.run!, ended: 2 } } };
    expect(withProgress(ended, () => 42)).toBe(ended);
  });
});

describe("the owner role: updates (the hub's release check, #235)", () => {
  test("the updates topic, Check now and the settings; the pre-release switch says what it means", async () => {
    const key = fixtureKey();
    const github = new FakeGitHub();
    github.add({
      version: "0.4.0-pre.3",
      prerelease: true,
      files: makeRelease({ version: "0.4.0-pre.3", order: 3, key }),
    });
    const h = await hub({
      updates: {
        stateDir: temp("state"),
        version: { version: "0.3.0+4.abc1234-dev", order: 0, kind: "checkout" },
        keys: { stable: [], prerelease: [key.public] },
        fetch: github.fetch,
      },
    });
    const p = await phone(h);
    const live = await topic<UpdatesState>(p.link, "updates");
    const first = live.get()!;
    expect(first.settings.channel).toBe("stable");
    expect(first.settings.check).toBe(true);
    expect(first.summary).toBe(
      "No release key is built into this hub yet, so it cannot check for releases.",
    );
    expect(first.channels.find((c) => c.id === "prerelease")?.words).toContain(
      "checked only to come from this repository's CI",
    );
    const r = await p.link.request("updates-settings", { channel: "prerelease" });
    expect(r.settings.channel).toBe("prerelease");
    expect(r.said).toContain("This hub now follows the pre-release channel");
    expect(await p.link.request("updates-check", {})).toEqual({
      ok: true,
      text: "Update available: 0.4.0-pre.3, update it your way (this hub runs from a git checkout).",
    });
    await until(() => live.get()?.available?.version === "0.4.0-pre.3");
    expect(github.bigRequests).toEqual([]);
    expect(
      h.lines.some((l) => l.includes("owner: phone") && l.includes("asked to check for updates")),
    ).toBe(true);
    const bad = await p.link
      .request("updates-settings", { at: "25:00" } as never)
      .catch((e: OwnerRequestError) => e);
    expect((bad as OwnerRequestError).code).toBe("invalid");
  });

  test("a phone set to not trusted may tighten the update settings, not loosen them (ADR 0014)", async () => {
    const h = await hub({
      updates: {
        stateDir: temp("state"),
        version: { version: "0.3.0", order: 3, kind: "release" },
      },
    });
    const p = await phone(h);
    await p.link.request("updates-settings", {
      channel: "prerelease",
      automatic: true,
    });
    expect(deviceCommand(h.store, "trust", "pixel", ["off"], () => {})).toBe(0);
    // Tightening, and what neither tightens nor loosens: allowed.
    for (const patch of [
      { channel: "stable" as const },
      { automatic: false },
      { check: false, at: "05:00" },
      { check: true, at: "04:30" },
    ])
      expect((await p.link.request("updates-settings", patch)).settings).toMatchObject(patch);
    // Loosening: refused, in words, and nothing written.
    for (const patch of [{ channel: "prerelease" as const }, { automatic: true }]) {
      const e = await p.link.request("updates-settings", patch).catch((x: OwnerRequestError) => x);
      expect((e as OwnerRequestError).code).toBe("refused");
      expect((e as OwnerRequestError).fix).toContain(
        "cannot switch to pre-release or turn on automatic updates",
      );
    }
    expect(h.serving.updates!.settings()).toMatchObject({
      channel: "stable",
      automatic: false,
    });
    // Trusted again: at once.
    expect(deviceCommand(h.store, "trust", "pixel", ["on"], () => {})).toBe(0);
    expect(
      (await p.link.request("updates-settings", { channel: "prerelease" })).settings.channel,
    ).toBe("prerelease");
  });

  test("Update (the system update): a phone set to not trusted cannot say Yes; a trusted one can, for what it was shown", async () => {
    const key = fixtureKey();
    const github = new FakeGitHub();
    github.add({
      version: "0.4.0-pre.2",
      prerelease: true,
      files: makeRelease({ version: "0.4.0-pre.2", order: 2, key }),
    });
    const installs: string[] = [];
    let restarts = 0;
    const h = await hub({
      updates: {
        stateDir: temp("state"),
        version: { version: "0.4.0-pre.1", order: 1, kind: "release" },
        keys: { stable: [], prerelease: [key.public] },
        fetch: github.fetch,
        installRoot: temp("root"),
        install: async (ix) => {
          installs.push(ix.version);
          return { ok: true, version: ix.version, from: "0.4.0-pre.1", trial: true, removed: [] };
        },
        restart: () => restarts++,
      },
    });
    const p = await phone(h);
    const heard: string[] = [];
    cleanups.push(
      p.link.on((e) => {
        if (e.kind === "update") heard.push(e.event.step);
      }),
    );
    await p.link.request("updates-settings", { channel: "prerelease" });
    await p.link.request("updates-check", {});
    const live = await topic<UpdatesState>(
      p.link,
      "updates",
      (v) => v.system?.question?.version === "0.4.0-pre.2",
    );
    expect(live.get()!.system!.question!.text).toBe(
      "Update to 0.4.0-pre.2? The hub first, then no shrimp.",
    );
    // Not trusted: installing is loosening (ADR 0014). Refused, and nothing starts.
    expect(deviceCommand(h.store, "trust", "pixel", ["off"], () => {})).toBe(0);
    const e = await p.link
      .request("updates-start", { version: "0.4.0-pre.2" })
      .catch((x: OwnerRequestError) => x);
    expect((e as OwnerRequestError).code).toBe("refused");
    expect((e as OwnerRequestError).fix).toContain("cannot start an update");
    expect(h.serving.system!.state().run).toBeNull();
    // Later is not loosening: allowed. The question waits until tomorrow; a Yes still runs.
    const later = await p.link.request("updates-later", { version: "0.4.0-pre.2" });
    expect(later.text).toBe("Later: 0.4.0-pre.2 is asked about again tomorrow.");
    await until(() => live.get()?.system?.later?.version === "0.4.0-pre.2");
    expect(live.get()!.system!.question).toBeNull();
    expect(deviceCommand(h.store, "trust", "pixel", ["on"], () => {})).toBe(0);
    // Trusted: a Yes for what the phone was not shown is a conflict; for what it was, it runs.
    const stale = await p.link
      .request("updates-start", { version: "0.4.0-pre.9" })
      .catch((x: OwnerRequestError) => x);
    expect((stale as OwnerRequestError).code).toBe("conflict");
    const yes = await p.link.request("updates-start", { version: "0.4.0-pre.2" });
    expect(yes.run).toMatch(/^[0-9a-f]{12}$/);
    await until(() => restarts === 1);
    expect(installs).toEqual(["0.4.0-pre.2"]);
    expect(h.serving.system!.state().run).toMatchObject({
      phase: "restarting",
      by: "owner",
      who: "phone pixel",
    });
    await until(() => heard.includes("hub-restarting"));
    expect(heard).toEqual(["question", "later", "started", "hub", "hub-restarting"]);
    // A second Yes while it runs: refused.
    const again = await p.link
      .request("updates-start", { version: "0.4.0-pre.2" })
      .catch((x: OwnerRequestError) => x);
    expect((again as OwnerRequestError).code).toBe("refused");
  });

  test("Update after a switch back to stable: the pre-release held by Later is not installed", async () => {
    const key = fixtureKey();
    const github = new FakeGitHub();
    github.add({
      version: "0.4.0-pre.2",
      prerelease: true,
      files: makeRelease({ version: "0.4.0-pre.2", order: 2, key }),
    });
    const installs: string[] = [];
    const h = await hub({
      updates: {
        stateDir: temp("state"),
        version: { version: "0.4.0-pre.1", order: 1, kind: "release" },
        keys: { stable: [], prerelease: [key.public] },
        fetch: github.fetch,
        installRoot: temp("root"),
        install: async (ix) => {
          installs.push(ix.version);
          return { ok: true, version: ix.version, from: "0.4.0-pre.1", trial: true, removed: [] };
        },
        restart: () => {},
      },
    });
    const p = await phone(h);
    await p.link.request("updates-settings", { channel: "prerelease" });
    await p.link.request("updates-check", {});
    await until(() => h.serving.system!.state().question?.version === "0.4.0-pre.2");
    await p.link.request("updates-later", { version: "0.4.0-pre.2" });
    await p.link.request("updates-settings", { channel: "stable" });
    const e = await p.link
      .request("updates-start", { version: "0.4.0-pre.2" })
      .catch((x: OwnerRequestError) => x);
    expect(e instanceof Error).toBe(true);
    const run = h.serving.system!.state().run;
    if (run) await until(() => h.serving.system!.state().run?.ended !== null);
    expect(installs).toEqual([]);
  });

  test("Update for the hub's own version: allowed exactly when the last run left shrimps behind on it", async () => {
    const h = await hub({
      updates: {
        stateDir: temp("state"),
        version: { version: "0.4.0-pre.2", order: 2, kind: "release" },
        installRoot: temp("root"),
        restart: () => {},
      },
    });
    const p = await phone(h);
    const sys = h.serving.system!;
    const asked: (string | null)[] = [];
    sys.approve = async (o) => {
      asked.push(o.version);
      return { ok: true, run: "r", text: "started" };
    };
    const start = (version: string) =>
      p.link.request("updates-start", { version }).catch((x: OwnerRequestError) => x);
    expect(((await start("0.4.0-pre.2")) as OwnerRequestError).code).toBe("conflict");
    const real = sys.state.bind(sys);
    sys.state = () => ({
      ...real(),
      rest: {
        version: "0.4.0-pre.2",
        shrimps: ["hall"],
        text: "hall does not run 0.4.0-pre.2 yet",
      },
    });
    expect(await start("0.4.0-pre.2")).toEqual({ run: "r", text: "started" });
    expect(((await start("0.4.0-pre.1")) as OwnerRequestError).code).toBe("conflict");
    expect(asked).toEqual(["0.4.0-pre.2"]);
  });

  test("the updates topic follows the daily check, not only requests", async () => {
    const clock = new ManualClock(Date.now());
    const key = fixtureKey();
    const github = new FakeGitHub();
    github.add({
      version: "0.4.0",
      prerelease: false,
      files: makeRelease({ version: "0.4.0", order: 5, key }),
    });
    const h = await hub({
      clock,
      timeZone: "UTC",
      updates: {
        stateDir: temp("state"),
        version: { version: "0.3.0+4.abc1234-dev", order: 0, kind: "checkout" },
        keys: { stable: [key.public], prerelease: [] },
        fetch: github.fetch,
      },
    });
    const p = await phone(h);
    // The daily check two minutes from now (UTC, the hub's zone here).
    const soon = new Date(clock.now() + 120_000);
    const hhmm = `${String(soon.getUTCHours()).padStart(2, "0")}:${String(soon.getUTCMinutes()).padStart(2, "0")}`;
    await p.link.request("updates-settings", { at: hhmm });
    const live = await topic<UpdatesState>(p.link, "updates");
    expect(live.get()!.last).toBeNull();
    expect(github.requests).toEqual([]);
    // Time passes; nothing is asked of the phone: the check runs and the topic is pushed.
    await until(() => {
      clock.advance(Math.min(OWNER_TICK_MS, 10_000));
      return live.get()?.available?.version === "0.4.0";
    });
    expect(live.get()!.summary).toBe(
      "Update available: 0.4.0, update it your way (this hub runs from a git checkout).",
    );
    expect(live.get()!.last?.ok).toBe(true);
  });

  test("a hub started without the release check says so, and refuses the requests", async () => {
    const h = await hub();
    const p = await phone(h);
    const live = await topic<UpdatesState>(p.link, "updates");
    expect(live.get()!.summary).toBe("This hub does not check for updates.");
    const e = await p.link.request("updates-check", {}).catch((x: OwnerRequestError) => x);
    expect((e as OwnerRequestError).code).toBe("unavailable");
  });
});
