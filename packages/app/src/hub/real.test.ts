import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkSync } from "@openshrimp/link/bun";
import { parseJoin, type PlaybackState } from "@openshrimp/protocol";
import { QUESTION_TAKES_MS } from "@openshrimp/hub";
import { startKit, until, type Kit } from "../../scripts/hub-kit.ts";
import { clientFor, enrolPhone, enrolWords, type PhoneDeps } from "../phone/enrol.ts";
import { memoryStore } from "../phone/store.ts";
import { parsePairingAddress } from "../qr/address.ts";
import { RealHubClient, refusal, toAsk, type OwnerPort, type Visibility } from "./real.ts";
import { HubError, type HubEvent } from "./types.ts";
import { BRAIN_OWNER } from "../../../hub/src/brain/index.ts";
import { liveFixture, sentFixture } from "./sent-fixture.ts";
import { FakePushService } from "../../../hub/src/push/fake-push.ts";
import { newP256Pair } from "../../../hub/src/push/webpush.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "../../../hub/src/update/fake-github.ts";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  PushRefused,
  type PushPort,
  type PushSupport,
  type SubscriptionJson,
} from "../phone/push.ts";

/**
 * The phone app's real client against a real hub (#162): `serve` in this process (temp dirs,
 * port 0, a scripted brain), `openshrimp device invite`'s own code for the enrolment, the simulator's own
 * client as the shrimp, the owner link over real sockets and the real link (WebAssembly in Bun).
 */

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function kit(o: Parameters<typeof startKit>[0] = {}): Promise<Kit> {
  const k = await startKit({ appDir: "/nonexistent", quick: true, ...o });
  cleanups.push(() => k.stop());
  return k;
}

const deps = (k: Kit, store = memoryStore()): PhoneDeps & { store: typeof store } => ({
  store,
  origin: k.origin,
  link: linkSync,
  backoff: [100],
  visibility: { visible: () => true, subscribe: () => () => {} },
});

/** The browser's Web Push, played by the fake push service (#292). */
function fakeBrowserPush(fake: FakePushService, support: PushSupport = "yes") {
  const state = {
    sub: null as SubscriptionJson | null,
    /** The VAPID key the subscription was made with. */
    key: null as string | null,
    closed: [] as string[][],
    asked: 0,
    /** `renew` works without a press (Chrome); false: it needs one (refused). */
    renews: true,
    renewed: 0,
  };
  const make = (key: string) => {
    state.key = key;
    state.sub = fake.subscribe(key);
    return state.sub;
  };
  const port: PushPort = {
    support: () => support,
    subscribe: async (key) => {
      state.asked++;
      const k = await key();
      return state.sub && state.key === k ? state.sub : make(k);
    },
    renew: async (key) => {
      if (!state.renews) throw new PushRefused("denied", "needs a press");
      state.renewed++;
      return make(key);
    },
    current: async () => (state.sub ? { sub: state.sub, key: state.key } : null),
    unsubscribe: async () => {
      state.sub = null;
      state.key = null;
    },
    closeExcept: async (open) => {
      state.closed.push([...open]);
    },
  };
  return { port, state };
}

/** An enrolled phone with a started client, connected. */
async function phone(k: Kit, via: "link" | "code" = "link", push?: PushPort) {
  const w = await k.phone();
  const d = { ...deps(k), ...(push ? { push } : {}) };
  const stored = await enrolPhone(parseJoin(via === "link" ? w.link : w.code)!, d);
  expect(await w.done).toBe(0);
  const client = await clientFor(stored, d);
  client.start();
  cleanups.push(() => client.stop());
  await until(() => client.hub.get().link.kind === "connected");
  return { client, stored, store: d.store };
}

describe("adding this phone", () => {
  test("by the link and by the typed code: the key and the pinned hub are kept, the marker too", async () => {
    const k = await kit({ shrimp: "none" });
    const a = await phone(k, "link");
    expect(a.stored.name).toBe("pixel");
    expect(a.stored.pin.name).toBe("Home hub");
    expect(a.stored.pin.key).toEqual(k.serving.linkKey.public);
    expect(await a.store.load()).toBe(a.stored);
    expect(a.store.marker()).toEqual({ phone: "pixel", hub: "Home hub" });
    // The private half can't be read by a script.
    expect(a.stored.pair.privateKey.extractable).toBe(false);
    expect(a.client.hub.get()).toMatchObject({ name: "Home hub", phone: "pixel" });

    const w = await k.phone({ name: "tab" });
    const b = await enrolPhone(parseJoin(w.code)!, deps(k));
    expect(b.name).toBe("tab");
    expect(await w.done).toBe(0);
    expect(
      k.store
        .list()
        .filter((d) => d.kind === "phone")
        .map((d) => d.name),
    ).toEqual(["pixel", "tab"]);
  });

  test("a used code, a wrong one: the screen's sentences", async () => {
    const k = await kit({ shrimp: "none" });
    const w = await k.phone();
    const j = parseJoin(w.link)!;
    await enrolPhone(j, deps(k));
    const used = await enrolPhone(j, deps(k)).catch((e) => e);
    expect(enrolWords(used)).toContain("run out or was used already");
    const w2 = await k.phone({ name: "two" });
    void w2;
    const wrong = await enrolPhone({ secret: new Uint8Array(16).fill(9) }, deps(k)).catch((e) => e);
    expect(enrolWords(wrong)).toContain("did not take this code");
    const store = memoryStore();
    expect(await store.load()).toBeNull();
  });
});

describe("notifications (Web Push, #292)", () => {
  test("on from the phone, a question pushed through the push service, closed once answered, off", async () => {
    const fake = new FakePushService();
    const k = await kit({ push: { fetch: fake.fetch, delayMs: 100 } });
    const browser = fakeBrowserPush(fake);
    const { client } = await phone(k, "link", browser.port);
    await until(() => client.notifications.get().can === "yes");
    expect(client.notifications.get()).toEqual({
      rev: expect.any(String),
      can: "yes",
      pages: false,
      on: false,
      preview: false,
    });
    await client.setNotifications(true, false);
    await until(() => client.notifications.get().on);
    expect(browser.state.asked).toBe(1);
    expect(fake.calls).toEqual([]);
    k.ask();
    await until(() => fake.received.length === 1);
    const m = fake.messages(browser.state.sub!.endpoint)[0]!;
    expect(m).toMatchObject({
      kind: "ask",
      title: "Your assistant asks you something",
      body: "Open OpenShrimp to answer.",
    });
    const a = client.asks.get().find((x) => !x.answered)!;
    expect(m.ask).toBe(a.id);
    expect(browser.state.closed.at(-1)).toEqual([a.id]);
    // Answered here: the notification of that question is closed.
    await client.answer(a.id, "no");
    await until(() => browser.state.closed.at(-1)?.length === 0);
    expect(await client.testNotification()).toMatchObject({ ok: true });
    // The question's text, on request.
    await client.setNotifications(true, true);
    await until(() => client.notifications.get().preview);
    await client.setNotifications(false, true);
    await until(() => !client.notifications.get().on);
    expect(browser.state.sub).toBeNull();
    expect(JSON.parse(readFileSync(join(k.dirs.data, "push.json"), "utf8")).phones).toEqual({});
  });

  test("only a fresh delivery pushes, even across a reconnect, a retry and app restart", async () => {
    const fake = new FakePushService();
    const k = await kit({ shrimp: "none", push: { fetch: fake.fetch } });
    const browser = fakeBrowserPush(fake);
    const { client, stored, store } = await phone(k, "link", browser.port);
    await until(() => client.notifications.get().pages === false);
    const inbox = k.serving.data!.pages;
    const page = sentFixture(Date.now())[0]!.page;
    const send = (requestId: string) =>
      inbox.deliver(BRAIN_OWNER, { requestId, series: "swim", page });
    await client.setNotifications(true, true);
    await until(() => client.notifications.get().on);
    send("before");
    await client.setNotifications(true, false, true);
    await until(() => client.notifications.get().pages === true);
    expect(fake.calls).toEqual([]);
    const first = send("one");
    expect(send("one")).toEqual({ ...first, duplicate: true });
    await until(() => fake.received.length === 1);
    expect(fake.messages()[0]).toEqual({
      v: 1,
      kind: "page",
      pageId: first.id,
      title: "OpenShrimp",
      body: "Your assistant sent you something.",
    });
    k.serving.owner.disconnectAll();
    await until(() => client.hub.get().link.kind === "lost");
    await until(() => client.hub.get().link.kind === "connected");
    expect(send("one").duplicate).toBe(true);
    await client.setNotifications(false, true, true);
    await until(() => !client.notifications.get().on);
    expect(browser.state.sub).not.toBeNull();
    client.stop();
    const renewed = fake.subscribe(browser.state.key!);
    browser.state.sub = renewed;
    const again = await clientFor(stored, { ...deps(k, store), push: browser.port });
    again.start();
    cleanups.push(() => again.stop());
    await until(() =>
      readFileSync(join(k.dirs.data, "push.json"), "utf8").includes(renewed.endpoint),
    );
    expect(again.notifications.get()).toMatchObject({ on: false, pages: true, preview: true });
    const second = send("two");
    await until(() => fake.messages(renewed.endpoint).length === 1);
    expect(fake.messages(renewed.endpoint)[0]).toEqual({
      v: 1,
      kind: "page",
      pageId: second.id,
      title: "Your assistant",
      body: page.title,
    });
    expect(await again.openPage(first.id)).toEqual({ gone: true });
    expect(() => send("one")).toThrow(/replaced/);
    fake.answer(renewed.endpoint, 503);
    send("three");
    await until(() => fake.calls.length === 3);
    expect(send("three").duplicate).toBe(true);
    await again.setNotifications(false, false, false);
    expect(browser.state.sub).toBeNull();
    send("off");
    expect(fake.calls).toHaveLength(3);
  });

  test("reducing alerts refreshes a rotated endpoint without asking again", async () => {
    const fake = new FakePushService();
    const k = await kit({ shrimp: "none", push: { fetch: fake.fetch } });
    const browser = fakeBrowserPush(fake);
    const { client } = await phone(k, "link", browser.port);
    await until(() => client.notifications.get().pages === false);
    await client.setNotifications(true, true, true);
    await until(() => client.notifications.get().pages === true);
    const rotated = fake.subscribe(browser.state.key!);
    browser.state.sub = rotated;
    await client.setNotifications(false, false, true);
    await until(() =>
      readFileSync(join(k.dirs.data, "push.json"), "utf8").includes(rotated.endpoint),
    );
    expect(browser.state.asked).toBe(1);
    k.serving.data!.pages.deliver(BRAIN_OWNER, {
      requestId: "rotated",
      page: sentFixture(Date.now())[0]!.page,
    });
    await until(() => fake.messages(rotated.endpoint).length === 1);
    expect(fake.messages(rotated.endpoint)[0]?.body).toBe("Your assistant sent you something.");
  });

  test("blocked permission and a missing browser subscription still allow reducing notifications", async () => {
    const fake = new FakePushService();
    const k = await kit({ shrimp: "none", push: { fetch: fake.fetch } });
    const browser = fakeBrowserPush(fake);
    const { client } = await phone(k, "link", browser.port);
    await until(() => client.notifications.get().pages === false);
    await client.setNotifications(true, true, true);
    await until(() => client.notifications.get().pages === true);
    browser.port.support = () => "blocked";
    browser.state.sub = null;
    browser.port.subscribe = async () => {
      throw new Error("unexpected permission prompt");
    };
    expect(client.notifications.get().can).toBe("blocked");
    await client.setNotifications(true, false, true);
    await until(() => !client.notifications.get().preview);
    await client.setNotifications(false, false, true);
    await until(() => !client.notifications.get().on);
    expect(client.notifications.get()).toMatchObject({ pages: true, preview: false });
    const file = JSON.parse(readFileSync(join(k.dirs.data, "push.json"), "utf8"));
    expect(file.phones).toEqual({});
    expect(Object.values(file.pagesOnly)).toMatchObject([{ channels: "pages", preview: false }]);
    expect(browser.state.asked).toBe(1);
  });

  test("a failed save refuses owner changes and leaves the previous choices and browser intact", async () => {
    const fake = new FakePushService();
    const k = await kit({ shrimp: "none", push: { fetch: fake.fetch } });
    const browser = fakeBrowserPush(fake);
    const { client } = await phone(k, "link", browser.port);
    await until(() => client.notifications.get().pages === false);
    const path = join(k.dirs.data, "push.json");
    const tmp = `${path}.${process.pid}.tmp`;
    const refused = { code: "unreachable", fix: expect.stringContaining("couldn't save") };
    mkdirSync(tmp);
    await expect(client.setNotifications(true, true, true)).rejects.toMatchObject(refused);
    expect(client.notifications.get()).toMatchObject({ on: false, pages: false, preview: false });
    rmSync(tmp, { recursive: true });
    await client.setNotifications(true, true, true);
    await until(() => client.notifications.get().pages === true);
    const before = client.notifications.get();
    const file = readFileSync(path, "utf8");
    mkdirSync(tmp);
    await expect(client.setNotifications(true, false, false)).rejects.toMatchObject(refused);
    await expect(client.setNotifications(false, false, false)).rejects.toMatchObject(refused);
    expect(client.notifications.get()).toEqual(before);
    expect(readFileSync(path, "utf8")).toBe(file);
    expect(browser.state.sub).not.toBeNull();
    rmSync(tmp, { recursive: true });
    await client.setNotifications(false, false, false);
    await until(() => !client.notifications.get().on);
    expect(browser.state.sub).toBeNull();
  });

  test("another tab turns off pages and previews while this tab is renewing", async () => {
    const fake = new FakePushService();
    const k = await kit({ shrimp: "none", push: { fetch: fake.fetch } });
    const browser = fakeBrowserPush(fake);
    const { client, stored, store } = await phone(k, "link", browser.port);
    await until(() => client.notifications.get().pages === false);
    await client.setNotifications(true, true, true);
    await until(() => client.notifications.get().pages === true);
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const current = async () => {
      const result = await browser.port.current();
      started.resolve();
      await gate.promise;
      return result;
    };
    const tab = await clientFor(stored, { ...deps(k, store), push: { ...browser.port, current } });
    tab.start();
    cleanups.push(() => tab.stop());
    await started.promise;
    await client.setNotifications(true, false, false);
    await until(() => client.notifications.get().pages === false);
    gate.resolve();
    await until(() => tab.notifications.get().pages === false);
    // A round trip after the slow browser work. Both tabs and disk agree.
    await tab.testNotification();
    expect(tab.notifications.get()).toMatchObject({ on: true, pages: false, preview: false });
    const file = JSON.parse(readFileSync(join(k.dirs.data, "push.json"), "utf8"));
    expect(Object.values(file.phones)).toMatchObject([{ channels: "questions", preview: false }]);
  });

  test("a subscription made with a key the hub no longer has is made again, or turned off and said", async () => {
    const fake = new FakePushService();
    const k = await kit({ push: { fetch: fake.fetch, delayMs: 100 } });
    const browser = fakeBrowserPush(fake);
    const { client, stored, store } = await phone(k, "link", browser.port);
    await until(() => client.notifications.get().can === "yes");
    await client.setNotifications(true, false);
    await until(() => client.notifications.get().on);
    const key = browser.state.key!;
    // The hub's push key was lost and made anew: the browser's subscription (and the one the hub
    // keeps) were made with the old one, so the push service refuses every push.
    const old = Buffer.from(newP256Pair().pub).toString("base64url");
    const stale = fake.subscribe(old);
    browser.state.sub = stale;
    browser.state.key = old;
    client.stop();
    const restart = async () => {
      const d = { ...deps(k, store), push: browser.port };
      const c = await clientFor(stored, d);
      c.start();
      cleanups.push(() => c.stop());
      await until(() => c.hub.get().link.kind === "connected");
      return c;
    };
    // Chrome: subscribing again needs no press. Made with the hub's key, and the hub has it.
    const again = await restart();
    await until(() => browser.state.renewed === 1);
    expect(browser.state.key).toBe(key);
    const pushFile = () =>
      JSON.parse(readFileSync(join(k.dirs.data, "push.json"), "utf8")).phones as Record<
        string,
        { endpoint: string }
      >;
    await until(() => Object.values(pushFile())[0]?.endpoint === browser.state.sub!.endpoint);
    k.ask();
    await until(() => fake.messages(browser.state.sub!.endpoint).length === 1);
    expect(again.notifications.get()).toMatchObject({ on: true });
    again.stop();
    // A browser that wants a press for it: off at the hub, and the screen says why.
    browser.state.sub = fake.subscribe(old);
    browser.state.key = old;
    browser.state.renews = false;
    const third = await restart();
    await until(() => third.notifications.get().lapsed === true);
    expect(third.notifications.get()).toMatchObject({ on: false, lapsed: true });
    expect(pushFile()).toEqual({});
    // Turning them on again (a press) clears it.
    await third.setNotifications(true, false);
    await until(() => third.notifications.get().on);
    expect(third.notifications.get().lapsed).toBeUndefined();
  });

  test("a press while the renewal at start waits wins: the renewal does not undo it (#270)", async () => {
    const fake = new FakePushService();
    const k = await kit({ push: { fetch: fake.fetch, delayMs: 100 } });
    const browser = fakeBrowserPush(fake);
    const { client, stored, store } = await phone(k, "link", browser.port);
    await until(() => client.notifications.get().can === "yes");
    await client.setNotifications(true, false);
    await until(() => client.notifications.get().on);
    client.stop();
    // The next start: the browser's subscription was made with a key the hub no longer has, so
    // the client renews it; the browser is slow to, and meanwhile the person presses Off.
    const old = Buffer.from(newP256Pair().pub).toString("base64url");
    browser.state.sub = fake.subscribe(old);
    browser.state.key = old;
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const renew = browser.port.renew;
    let renewing = 0;
    browser.port.renew = async (key) => {
      renewing++;
      await gate;
      return renew(key);
    };
    const d = { ...deps(k, store), push: browser.port };
    const c = await clientFor(stored, d);
    c.start();
    cleanups.push(() => c.stop());
    await until(() => c.hub.get().link.kind === "connected" && renewing === 1);
    await c.setNotifications(false, false);
    await until(() => !c.notifications.get().on);
    release();
    await Bun.sleep(300);
    // The renewal stopped at its next step: still off at the hub, nothing subscribed again.
    expect(c.notifications.get().on).toBe(false);
    expect(JSON.parse(readFileSync(join(k.dirs.data, "push.json"), "utf8")).phones).toEqual({});
  });

  test("a browser that can't, or a blocked permission: no subscription, the reason said", async () => {
    const fake = new FakePushService();
    const k = await kit({ push: { fetch: fake.fetch } });
    const browser = fakeBrowserPush(fake, "install");
    browser.port.subscribe = async () => {
      throw new (await import("../phone/push.ts")).PushRefused("install", "no");
    };
    const { client } = await phone(k, "link", browser.port);
    await until(() => client.notifications.get().can === "install");
    const e = await client.setNotifications(true, false).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HubError);
    expect((e as HubError).fix).toContain("Add to Home Screen");
    expect(client.notifications.get().on).toBe(false);
    expect(fake.calls).toEqual([]);
  });
});

describe("updates (#270)", () => {
  /** A release install on 0.4.0-pre.1, a fake GitHub with 0.4.0-pre.2; install and restart faked. */
  async function updatingKit() {
    const key = fixtureKey();
    const github = new FakeGitHub();
    github.add({
      version: "0.4.0-pre.2",
      prerelease: true,
      files: makeRelease({ version: "0.4.0-pre.2", order: 2, key }),
    });
    const temp = (what: string) => {
      const d = mkdtempSync(join(tmpdir(), `osh-app-${what}-`));
      cleanups.push(() => rmSync(d, { recursive: true, force: true }));
      return d;
    };
    const state = { installs: [] as string[], restarts: 0 };
    const k = await kit({
      updates: {
        stateDir: temp("updates"),
        version: { version: "0.4.0-pre.1", order: 1, kind: "release" },
        keys: { stable: [], prerelease: [key.public] },
        fetch: github.fetch,
        installRoot: temp("root"),
        install: async (ix) => {
          state.installs.push(ix.version);
          return { ok: true, version: ix.version, from: "0.4.0-pre.1", trial: true, removed: [] };
        },
        restart: () => state.restarts++,
      },
    });
    return { k, github, state };
  }

  test("the settings, Check now, the question, Later and the Yes, from the phone", async () => {
    const { k, github, state } = await updatingKit();
    const { client } = await phone(k);
    await until(() => client.updates.get() !== null);
    const u0 = client.updates.get()!;
    expect(u0.version).toBe("0.4.0-pre.1");
    expect(u0.settings).toMatchObject({ check: true, channel: "stable", automatic: false });
    expect(u0.can.ok).toBe(true);
    expect(u0.zone).toBeString();
    expect(u0.question).toBeNull();
    // The settings persist in the hub.
    expect(await client.setUpdateSettings({ at: "03:00" })).toContain("03:00");
    expect(await client.setUpdateSettings({ automatic: true })).toContain(
      "Automatic updates are on",
    );
    await client.setUpdateSettings({ channel: "prerelease" });
    await until(() => client.updates.get()!.settings.channel === "prerelease");
    expect(k.serving.updates!.settings()).toMatchObject({
      at: "03:00",
      automatic: true,
      channel: "prerelease",
    });
    await client.setUpdateSettings({ automatic: false });
    // Check now: the release is found, verified, and asked about.
    const checked = await client.checkUpdates();
    expect(checked.ok).toBe(true);
    expect(checked.text).toStartWith("Update available: 0.4.0-pre.2.");
    expect(github.requests.length).toBeGreaterThan(0);
    await until(() => client.updates.get()!.question?.version === "0.4.0-pre.2");
    expect(client.updates.get()!.question!.scope.hub).toBe(true);
    // Later: the question waits until tomorrow.
    expect(await client.laterUpdate("0.4.0-pre.2")).toContain("tomorrow");
    await until(() => client.updates.get()!.later?.version === "0.4.0-pre.2");
    expect(client.updates.get()!.question).toBeNull();
    // A Yes for something it was not shown: refused in words.
    const stale = await client.startUpdate("0.4.0-pre.9").catch((e: unknown) => e);
    expect(stale).toBeInstanceOf(HubError);
    expect((stale as HubError).code).toBe("conflict");
    // The Yes for what Later holds: the hub first; it restarts into the new release.
    await client.startUpdate("0.4.0-pre.2");
    await until(() => state.restarts === 1);
    expect(state.installs).toEqual(["0.4.0-pre.2"]);
    await until(() => client.updates.get()!.run?.phase === "restarting");
    expect(client.updates.get()!.run).toMatchObject({
      version: "0.4.0-pre.2",
      from: "0.4.0-pre.1",
      by: "owner",
      ended: null,
    });
    // Cancel is refused during the hub's own step, in words.
    const cancel = await client.cancelUpdate().catch((e: unknown) => e);
    expect(cancel).toBeInstanceOf(HubError);
  });

  test("a hub that does not update itself: its updates say so, and Check now is refused", async () => {
    const k = await kit();
    const { client } = await phone(k);
    await until(() => client.updates.get() !== null);
    // The hub's `updates` topic of a hub that does not check: it never updates itself.
    expect(client.updates.get()!.can.ok).toBe(false);
    const e = await client.checkUpdates().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HubError);
  });
});

describe("the state, from the hub's topics", () => {
  test("the inbox reflects series replacement, retained editions and release across reconnect", async () => {
    const k = await kit({ shrimp: "none" });
    const inbox = k.serving.data!.pages;
    const { client } = await phone(k);
    const page = sentFixture(Date.now())[0]!.page;
    const send = (requestId: string) =>
      inbox.deliver(BRAIN_OWNER, { requestId, series: "swim", page }).id;
    const ids = () => {
      const pages = client.pages.get();
      return Array.isArray(pages) ? pages.map((p) => p.id) : [];
    };
    const first = send("first");
    await until(() => ids()[0] === first);
    expect(await client.openPage(first)).toMatchObject({ gone: false, page });
    expect(inbox.open(first)?.summary.readAt).toBeNull();
    await client.readPage(first);
    expect(inbox.open(first)?.summary.expiresAt).toBeNumber();
    await client.keepPage(first, true);
    const second = send("second");
    await until(() => ids()[0] === second);
    expect(ids()).toEqual([second, first]);
    k.serving.owner.disconnectAll();
    await until(() => client.hub.get().link.kind === "lost");
    await expect(client.keepPage(second, true)).rejects.toMatchObject({ code: "not-connected" });
    const third = send("third");
    await until(() => client.hub.get().link.kind === "connected" && ids()[0] === third);
    expect(ids()).toEqual([third, first]);
    expect(await client.openPage(second)).toEqual({ gone: true });
    expect(await client.keepPage(first, false)).toEqual({ gone: true });
    await until(() => ids().length === 1);
    expect(ids()).toEqual([third]);
    k.store.remove("pixel");
    await until(() => client.hub.get().link.kind === "refused");
    expect(client.pages.get()).toBeNull();
  });
  test("a fresh watch after reconnect cannot be closed or edited by the previous reader", async () => {
    const k = await kit({ shrimp: "none" });
    const { pages, resources } = k.serving.data!;
    const { client } = await phone(k);
    const list = resources.create(BRAIN_OWNER, {
      kind: "list",
      requestId: "bag",
      rows: ["Towel", "Hidden"],
    }).resource;
    if (list.kind !== "list") throw new Error("expected list");
    const rowId = list.rows[0]!.rowId;
    const { page } = liveFixture(Date.now());
    const { id: pageId } = pages.deliverBound(BRAIN_OWNER, { page, requestId: "plan" }, [
      {
        partId: "bag",
        kind: "list",
        resourceId: list.resourceId,
        generation: list.generation,
        rowIds: [rowId],
      },
    ]);
    const session = client.pageSession;
    expect(session).not.toBeNull();
    await client.openPage(pageId);
    const first = await client.watchPage(pageId);
    const edit = { pageId, watchId: first.watchId, partId: "bag", rowId, revision: 1, done: true };
    k.serving.owner.disconnectAll();
    await until(() => client.hub.get().link.kind === "lost");
    expect(client.livePage.get()).toBeNull();
    await expect(client.setPageRow(edit)).rejects.toMatchObject({ code: "not-connected" });
    await until(
      () => client.hub.get().link.kind === "connected" && Array.isArray(client.pages.get()),
    );
    expect(client.pageSession).not.toBe(session);
    expect(client.livePage.get()).toBeNull();
    const second = await client.watchPage(pageId);
    client.unwatchPage(pageId, first.watchId);
    await expect(client.setPageRow(edit)).rejects.toMatchObject({ code: "conflict" });
    expect(client.livePage.get()).toEqual(second);
    await client.setPageRow({ ...edit, watchId: second.watchId });
    await until(() => client.livePage.get() !== second);
    expect(client.livePage.get()?.state).toEqual({
      kind: "live",
      parts: [
        { kind: "list", partId: "bag", revision: 2, rows: [{ rowId, text: "Towel", done: true }] },
      ],
    });
    client.unwatchPage(pageId, second.watchId);
    expect(client.livePage.get()).toBeNull();
  });

  test("the hub, the paired simulator and its live screen, apps, connections, settings", async () => {
    const k = await kit();
    const { client } = await phone(k);
    await until(() => client.shrimps.get()[0]?.online === true);
    expect(client.shrimps.get()).toEqual([
      expect.objectContaining({ id: "desk", name: "desk", where: "A simulator in a browser" }),
    ]);
    expect(client.hub.get()).toMatchObject({ name: "Home hub", version: "try" });
    const screen = client.screen("desk");
    const stop = screen.subscribe(() => {});
    cleanups.push(stop);
    await until(() => screen.get() !== null);
    expect(screen.get()!.scene.profile).toBeTruthy();
    expect(client.screen("desk")).toBe(screen);
    await until(() => client.apps.get().length > 0);
    expect(client.apps.get().find((a) => a.id === "reminders")).toMatchObject({ on: true });
    await until(() => client.connections.get().length === 2);
    const cal = client.connections.get().find((c) => c.id === "calendar")!;
    expect(cal).toMatchObject({ state: "connected", auth: "none" });
    expect(cal.tools.map((t) => [t.id, t.mode, t.changes])).toEqual([
      ["list_events", "runs", false],
      ["find_free_time", "runs", false],
      ["create_event", "asks", true],
      ["delete_event", "asks", true],
    ]);
    expect(client.connections.get().find((c) => c.id === "mail")).toMatchObject({
      state: "available",
      auth: "oauth",
    });
    await until(() => client.settings.get().roles.length > 0);
    expect(client.settings.get().roles[0]).toMatchObject({ id: "assistant", model: "sonnet" });
  });

  test("an ask from the brain: it arrives, the phone's Yes counts, a second answer is told who won", async () => {
    const k = await kit();
    const { client } = await phone(k);
    const events: HubEvent[] = [];
    client.on((e) => events.push(e));
    k.ask();
    await until(() => client.asks.get().some((a) => !a.answered));
    const a = client.asks.get()[0]!;
    expect(a).toMatchObject({ from: "Your assistant", on: ["desk"] });
    expect(a.options.map((o) => o.value)).toEqual(["no", "yes"]);
    await until(() => events.some((e) => e.kind === "ask-arrived"));
    expect(await client.answer(a.id, "yes")).toEqual({ counted: true });
    await until(() => k.brain.approvals.length === 1);
    expect(k.brain.approvals[0]).toMatchObject({ tool: "calendar_create_event", allowed: true });
    await until(() => client.asks.get()[0]?.answered?.by === "phone");
    await until(() => events.some((e) => e.kind === "ask-settled"));
    expect(await client.answer(a.id, "no")).toMatchObject({ counted: false, value: "yes" });
  });

  test("the shrimp answers first: the phone is told so", async () => {
    const k = await kit();
    const { client } = await phone(k);
    k.ask();
    await until(() => client.asks.get().some((a) => !a.answered));
    const a = client.asks.get()[0]!;
    // The simulator says No on its own screen first, once a person could have read it (the
    // hub refuses a device's answer sooner: the second review of round 8). The hub counts from
    // when the question reached the simulator, which may be after the phone heard of it (the
    // race behind this test's time-outs in CI): wait for it there first.
    await until(() => k.sim!.getState().talk.state === "approval");
    await Bun.sleep(QUESTION_TAKES_MS);
    k.sim!.answerTalk("no");
    await until(() => client.asks.get()[0]?.answered !== undefined);
    expect(client.asks.get()[0]!.answered).toMatchObject({ by: "shrimp", value: "no" });
    const r = await client.answer(a.id, "yes");
    expect(r).toMatchObject({ counted: false, value: "no" });
    await until(() => k.brain.approvals.length === 1);
    expect(k.brain.approvals[0]!.allowed).toBe(false);
  });
});

describe("requests", () => {
  test("apps on and off, approvals with their undo, a role's model", async () => {
    const k = await kit();
    delete k.serving.owner.o.playback;
    const { client } = await phone(k);
    await client.setAppOn("reminders", false);
    await until(() => client.apps.get().find((a) => a.id === "reminders")?.on === false);
    await client.setAppOn("reminders", true);
    await client.setApproval("calendar", "create_event", "runs");
    await until(
      () =>
        client.connections
          .get()
          .find((c) => c.id === "calendar")
          ?.tools.find((t) => t.id === "create_event")?.mode === "runs",
    );
    const file = () =>
      JSON.parse(readFileSync(join(k.dirs.config, "connections.json"), "utf8")).connections;
    expect(file().calendar.tools.create_event).toBe("runs");
    await client.setApproval("calendar", "create_event", "asks");
    expect(file().calendar.tools.create_event).toBe("asks");
    await client.setRole("assistant", "claude-code", "opus");
    await until(() => client.settings.get().roles[0]?.model === "opus");
    // Headlines (#213): the hub writes brain.json and the settings follow.
    expect(client.settings.get().headlines?.sources.map((x) => x.id)).toEqual([
      "off",
      "first-line",
      "prompt",
    ]);
    expect(await client.setHeadlines({ source: "off", style: "Say the kind first." })).toBe("now");
    await until(() => client.settings.get().headlines?.source === "off");
    expect(client.settings.get().headlines?.style).toBe("Say the kind first.");
    const brain = JSON.parse(readFileSync(join(k.dirs.config, "brain.json"), "utf8"));
    expect(brain.agentHeadlineStyle).toBe("Say the kind first.");
    expect(brain.assistant.acp.model).toBe("opus");
    // Spoken replies: absent until the hub has them, then its state and the whole choice.
    expect(client.settings.get().playback).toBeUndefined();
    let spoken: PlaybackState = {
      enabled: false,
      language: "de",
      voice: "thorsten",
      ready: true,
    };
    k.serving.owner.o.playback = {
      state: () => spoken,
      set: (v) => (spoken = { ...v, ready: true }),
    };
    const refused = await client
      .setPlayback({ enabled: true, language: "en", voice: "ljspeech" })
      .catch((e) => e);
    // The welcome came before: this link's hub still counts as one that can't.
    expect((refused as HubError).code).toBe("unknown");
    k.serving.owner.disconnectAll("test");
    await until(() => client.can("set-playback"));
    await until(() => client.settings.get().playback?.voice === "thorsten");
    await until(() => client.hub.get().link.kind === "connected");
    await client.setPlayback({ enabled: true, language: "en", voice: "ljspeech" });
    await until(() => client.settings.get().playback?.voice === "ljspeech");
    expect(client.settings.get().playback!.enabled).toBe(true);
    const bad = await client.setRole("assistant", "api", "gpt").catch((e) => e);
    expect(bad).toBeInstanceOf(HubError);
    expect((bad as HubError).code).toBe("invalid");
    expect((bad as HubError).fix.length).toBeGreaterThan(10);
  });

  test("pairing a shrimp from the phone: a wrong code, then its QR code; the hand-over", async () => {
    const k = await kit({ shrimp: "none" });
    const { client } = await phone(k);
    await until(() => client.hub.get().link.kind === "connected");
    expect(client.shrimps.get()).toEqual([]);
    const session = await client.pair();
    const sim = k.waitingShrimp();
    await until(() => sim.getState().pairing?.step === "code");
    const shown = sim.getState().pairing;
    if (shown?.step !== "code") throw new Error("no code");
    const wrong = String((Number(shown.code) + 1) % 1_000_000).padStart(6, "0");
    expect(await session.submit({ kind: "code", code: wrong })).toEqual({
      ok: false,
      reason: "wrong-code",
      triesLeft: 2,
    });
    await until(() => {
      const p = sim.getState().pairing;
      return p?.step === "code" && p.code !== shown.code;
    });
    const again = sim.getState().pairing;
    if (again?.step !== "code") throw new Error("no code");
    const r = await session.submit({ kind: "qr", address: parsePairingAddress(again.address)! });
    expect(r).toMatchObject({ ok: true, shrimp: { id: "simulator" } });
    session.close();
    await until(() => client.shrimps.get().some((s) => s.id === "simulator" && s.online));
    await client.handOver("simulator");
    await client.forgetShrimp("simulator");
    await until(() => client.shrimps.get().length === 0);
  });

  test("signing in from the phone: the provider's page, then the pasted address", async () => {
    const k = await kit();
    const { client } = await phone(k);
    const s = await client.signIn("mail");
    expect(s.url).toStartWith(k.oauth.asUrl);
    expect(s.redirect).toBe(`${k.serving.url}/oauth/callback`);
    // A wrong address is refused and says why; the attempt stays.
    const bad = await s.finish!("http://127.0.0.1:1/elsewhere?code=x&state=y");
    expect(bad.ok).toBe(false);
    // The browser at the provider: consent, then the address it ends on (the hub's callback).
    const back = await k.oauth.authorize(s.url);
    expect(back).toStartWith(s.redirect!);
    expect(await s.finish!(back)).toEqual({ ok: true });
    expect(await s.finished).toEqual({ ok: true });
    await until(() => client.connections.get().find((c) => c.id === "mail")?.state === "connected");
  });

  test("a sign-in given up on the phone ends at the hub", async () => {
    const k = await kit();
    const { client } = await phone(k);
    const s = await client.signIn("mail");
    s.cancel!();
    // The attempt is gone at the hub: its address no longer finishes anything.
    await Bun.sleep(100);
    const back = await k.oauth.authorize(s.url);
    const late = await client.signIn("mail");
    expect((await late.finish!(back)).ok).toBe(false);
  });
});

describe("the link's states", () => {
  test("a request while the link is down is refused here, not queued; it comes back with fresh state", async () => {
    const k = await kit();
    const { client } = await phone(k);
    k.serving.owner.disconnectAll();
    await until(() => client.hub.get().link.kind !== "connected");
    expect(client.hub.get().link.kind).toBe("lost");
    const r = await client.setAppOn("reminders", false).catch((e) => e);
    expect(r).toBeInstanceOf(HubError);
    expect((r as HubError).code).toBe("not-connected");
    expect((r as HubError).fix).toContain("Not connected to Home hub");
    // The last values stay readable meanwhile.
    expect(client.shrimps.get().length).toBe(1);
    await until(() => client.hub.get().link.kind === "connected", 8000);
    // Nothing was sent: the app is still on.
    expect(client.apps.get().find((a) => a.id === "reminders")?.on).toBe(true);
  });

  test("a phone removed at the hub: the link is refused as removed, with the sentence", async () => {
    const k = await kit({ shrimp: "none" });
    const { client } = await phone(k);
    k.store.remove("pixel");
    await until(() => client.hub.get().link.kind === "refused", 5000);
    expect(client.hub.get().link).toMatchObject({ kind: "refused", reason: "removed" });
    const r = await client.setAppOn("reminders", false).catch((e) => e);
    expect((r as HubError).code).toBe("not-connected");
  });
});

// ---------- without a hub: the mapping, the screen's subscription, the version ----------

/** An owner link in memory: what was subscribed, and a state to set. */
function fakePort() {
  const topics = new Map<string, { value: unknown; listeners: Set<() => void> }>();
  const subscribed: string[] = [];
  let state: Parameters<OwnerPort["state"]["subscribe"]>[0] extends never
    ? never
    : { kind: string; [k: string]: unknown } = { kind: "connecting" };
  const stateListeners = new Set<() => void>();
  const port: OwnerPort & {
    subscribed: string[];
    set(topic: string, v: unknown): void;
    setState(s: typeof state): void;
  } = {
    subscribed,
    supportsPages: false,
    supportsLivePages: false,
    livePage: { get: () => null, subscribe: () => () => {} },
    state: {
      get: () => state as never,
      subscribe: (fn) => {
        stateListeners.add(fn);
        return () => stateListeners.delete(fn);
      },
    },
    get welcome() {
      return state.kind === "connected" ? (state.welcome as never) : null;
    },
    start() {},
    stop() {},
    topic: (name) => {
      let t = topics.get(name);
      if (!t) topics.set(name, (t = { value: null, listeners: new Set() }));
      const tt = t;
      return {
        get: () => tt.value as never,
        subscribe: (fn) => {
          if (tt.listeners.size === 0) subscribed.push(`+${name}`);
          tt.listeners.add(fn);
          return () => {
            tt.listeners.delete(fn);
            if (tt.listeners.size === 0) subscribed.push(`-${name}`);
          };
        },
      };
    },
    on: () => () => {},
    request: async () => ({}) as never,
    set(topic, v) {
      const t = topics.get(topic);
      if (!t) return;
      t.value = v;
      t.listeners.forEach((f) => f());
    },
    setState(s) {
      state = s;
      stateListeners.forEach((f) => f());
    },
  };
  return port;
}

describe("the client without a hub", () => {
  test("a shrimp's screen is asked for only while shown and the app is in front", () => {
    const port = fakePort();
    let visible = true;
    const hooks = new Set<() => void>();
    const visibility: Visibility = {
      visible: () => visible,
      subscribe: (fn) => {
        hooks.add(fn);
        return () => hooks.delete(fn);
      },
    };
    const c = new RealHubClient({
      link: port,
      hubName: "Home hub",
      visibility,
      signInChannel: null,
    });
    expect(port.subscribed).not.toContain("+screen:desk");
    const off = c.screen("desk").subscribe(() => {});
    expect(port.subscribed).toContain("+screen:desk");
    visible = false;
    hooks.forEach((f) => f());
    expect(port.subscribed.at(-1)).toBe("-screen:desk");
    visible = true;
    hooks.forEach((f) => f());
    expect(port.subscribed.at(-1)).toBe("+screen:desk");
    off();
    expect(port.subscribed.at(-1)).toBe("-screen:desk");
    c.stop();
  });

  test("connected only once the shrimps arrived; then the first run can trust an empty list", () => {
    const port = fakePort();
    const c = new RealHubClient({ link: port, hubName: "Home hub", signInChannel: null });
    expect(c.hub.get()).toMatchObject({ name: "Home hub", link: { kind: "connecting" } });
    const welcome = {
      t: "owner-welcome",
      owner: 1,
      hub: { id: "x", name: "Home hub", version: "1" },
      phone: { name: "pixel", fingerprint: "f" },
      now: 0,
      ops: ["answer"],
    };
    port.setState({ kind: "connected", welcome });
    expect(c.hub.get().link.kind).toBe("connecting");
    port.set("shrimps", []);
    expect(c.hub.get().link.kind).toBe("connected");
    expect(c.can("answer")).toBe(true);
    expect(c.pages.get()).toBe("unsupported");
    expect(c.can("set-role")).toBe(false);
    // The same object until something changed (React's external store needs it).
    expect(c.hub.get()).toBe(c.hub.get());
    // Down, then connecting again: it says reconnecting, not connecting.
    const before = Date.now();
    port.setState({ kind: "lost", retryInMs: 500 });
    port.setState({ kind: "connecting" });
    const down = c.hub.get().link;
    expect(down.kind).toBe("lost");
    // Since when it is away (#270: a hub restarting for its update is given six minutes), kept
    // through the retries, and forgotten once it is up and synced again.
    const since = down.kind === "lost" ? down.since! : 0;
    expect(since).toBeGreaterThanOrEqual(before);
    port.setState({ kind: "lost", retryInMs: 1000 });
    expect(c.hub.get().link).toMatchObject({ kind: "lost", since });
    port.setState({ kind: "connected", welcome });
    port.set("shrimps", []);
    expect(c.hub.get().link).toEqual({ kind: "connected" });
    c.stop();
  });

  test("a shrimp's networks: one request each, answered into the Live, never sent on a later link", async () => {
    const port = fakePort();
    const sent: unknown[] = [];
    const state = {
      wifi: [{ ssid: "Home", current: true, secured: true }],
      tailnet: { supported: false, enabled: false, state: "off", route: "lan" },
      remoteAvailable: false,
    };
    let drop: () => void = () => {};
    let answers = true;
    port.request = ((op: string, args: unknown) => {
      sent.push({ op, ...(args as object) });
      return answers
        ? Promise.resolve(state)
        : new Promise((_, no) => (drop = () => no(new Error())));
    }) as never;
    const c = new RealHubClient({ link: port, hubName: "Home hub", signInChannel: null });
    const welcome = (ops: string[]) => ({
      kind: "connected",
      welcome: { owner: 1, hub: { name: "Home hub", version: "1" }, now: 0, ops },
    });
    const item = {
      id: "desk",
      name: "desk",
      where: "",
      online: true,
      showing: "",
      brief: "",
      asks: false,
    };
    port.setState(welcome(["networks"]));
    port.set("shrimps", [
      { ...item, networks: true },
      { ...item, id: "old" },
    ]);
    expect(c.shrimps.get().map((s) => s.networks)).toEqual([true, undefined]);
    expect(c.networks("desk").get()).toBeNull();
    await c.changeNetworks("desk", { kind: "list" });
    expect(sent).toEqual([{ op: "networks", shrimp: "desk", action: { kind: "list" } }]);
    expect(c.networks("desk").get()).toEqual(state as never);

    // A change waiting behind a list when the link drops is refused, not kept for the next link.
    answers = false;
    const list = c.changeNetworks("desk", { kind: "list" }).catch((e: unknown) => e);
    const save = c
      .changeNetworks("desk", { kind: "save", ssid: "New", password: "12345678" })
      .catch((e: unknown) => e);
    port.setState({ kind: "lost", retryInMs: 500 });
    drop();
    expect(await list).toMatchObject({ code: "unreachable" });
    expect(await save).toMatchObject({ code: "not-connected" });
    answers = true;
    port.setState(welcome(["answer"]));
    port.set("shrimps", [item]);
    expect(sent).toHaveLength(2);
    // An older hub is never asked.
    expect(await c.changeNetworks("desk", { kind: "list" }).catch((e: unknown) => e)).toMatchObject(
      {
        code: "unknown",
      },
    );
    expect(sent).toHaveLength(2);
    c.stop();
  });

  test("an older hub gets the original question request and offers no page switch", async () => {
    const port = fakePort();
    const sent: unknown[] = [];
    const fake = new FakePushService();
    const browser = fakeBrowserPush(fake);
    const key = Buffer.from(newP256Pair().pub).toString("base64url");
    port.request = (async (op: string, args: unknown) => {
      sent.push({ op, ...(args as object) });
      return { key };
    }) as never;
    const client = new RealHubClient({
      link: port,
      hubName: "Home hub",
      push: browser.port,
      signInChannel: null,
    });
    port.setState({
      kind: "connected",
      welcome: {
        owner: 1,
        hub: { name: "Home hub", version: "1" },
        phone: { name: "pixel" },
        ops: ["push-key", "push-subscribe"],
      },
    });
    port.set("shrimps", []);
    port.set("hub", { push: { on: false, preview: false } });
    expect(client.notifications.get().pages).toBeUndefined();
    await expect(client.setNotifications(false, false, true)).rejects.toMatchObject({
      code: "unknown",
    });
    expect(browser.state.asked).toBe(0);
    await client.setNotifications(true, false);
    expect(sent.at(-1)).toEqual({ op: "push-subscribe", ...browser.state.sub, preview: false });
    client.stop();
  });

  test("an answer names the ask's revision, and only when the hub sent one (an older hub refuses the field)", async () => {
    const port = fakePort();
    const sent: unknown[] = [];
    port.request = (async (op: string, args: unknown) => {
      sent.push({ op, ...(args as object) });
      return { counted: true };
    }) as never;
    const c = new RealHubClient({ link: port, hubName: "Home hub", signInChannel: null });
    port.setState({
      kind: "connected",
      welcome: {
        t: "owner-welcome",
        owner: 1,
        hub: { id: "x", name: "Home hub", version: "1" },
        phone: { name: "pixel", fingerprint: "f" },
        now: 0,
        ops: ["answer"],
      },
    });
    port.set("shrimps", []);
    const ask = (rev?: number) => ({
      id: "talk:a1",
      source: "talk" as const,
      from: "Mail",
      kind: "plug",
      question: "Send the mail?",
      on: ["desk"],
      at: 0,
      options: [
        { label: "No", value: "no" },
        { label: "Yes", value: "yes" },
      ],
      ...(rev !== undefined ? { rev } : {}),
    });
    // This hub names its asks' revisions: the app keeps it and sends it back.
    expect(toAsk(ask(41)).rev).toBe(41);
    await c.answer("talk:a1", "yes", toAsk(ask(41)).rev);
    // An older hub sends none: the app sends none either (its strict schema refuses the field).
    expect("rev" in toAsk(ask())).toBe(false);
    await c.answer("talk:a1", "yes", toAsk(ask()).rev);
    expect(sent).toEqual([
      { op: "answer", ask: "talk:a1", value: "yes", rev: 41 },
      { op: "answer", ask: "talk:a1", value: "yes" },
    ]);
    c.stop();
  });

  test("a hub of another owner vocabulary is refused as too old or too new", () => {
    const port = fakePort();
    const c = new RealHubClient({ link: port, hubName: "Home hub", signInChannel: null });
    port.setState({
      kind: "connected",
      welcome: { owner: 2, hub: { id: "x", name: "Home hub", version: "9" }, ops: [] },
    });
    expect(c.hub.get().link).toMatchObject({ kind: "refused", reason: "version" });
    c.stop();
  });

  test("the hub's refusals become sentences; an ask keeps its first and last answers", () => {
    expect(refusal("not-paired", "Home hub")).toMatchObject({ reason: "removed" });
    expect(refusal("not-paired", "Home hub").fix).toContain("openshrimp device invite");
    expect(refusal("version", "Home hub").fix).toContain("too old");
    const a = toAsk({
      id: "widget:x",
      source: "agent",
      from: "api",
      kind: "weird",
      question: "Which?",
      on: [],
      at: 0,
      options: [
        { label: "No", value: "no" },
        { label: "Later", value: "later" },
        { label: "Yes", value: "yes" },
      ],
      answered: { value: "yes", label: "Yes", by: "shrimp", name: "desk" },
    });
    expect(a.kind).toBe("agent");
    expect(a.options.map((o) => o.value)).toEqual(["no", "yes"]);
    expect(a.answered).toEqual({ value: "yes", by: "shrimp", shrimp: "desk" });
  });

  test("a sign-in that lands on an address of the app's is handed to the attempt it belongs to", async () => {
    const port = fakePort();
    const finished: string[] = [];
    port.request = (async (op: string, args: Record<string, unknown>) => {
      if (op === "sign-in-start")
        return {
          attempt: "a1",
          url: "https://provider.example/authorize",
          site: "provider.example",
          scopes: [],
          expiresAt: 0,
          redirect: "https://hub.example/app/signed-in",
        };
      if (op === "sign-in-finish") {
        finished.push(String(args.address));
        return { ok: true, text: "Signed in" };
      }
      return {};
    }) as never;
    const channel = { onmessage: null as ((e: { data: unknown }) => void) | null, close() {} };
    const c = new RealHubClient({ link: port, hubName: "Home hub", signInChannel: channel });
    port.setState({
      kind: "connected",
      welcome: { owner: 1, hub: { id: "x", name: "Home hub", version: "1" }, ops: [] },
    });
    port.set("shrimps", []);
    // `can` with an empty op list says no: give it the ops.
    (port.welcome as unknown as { ops: string[] }).ops.push("sign-in-start", "sign-in-finish");
    const s = await c.signIn("mail");
    channel.onmessage!({ data: { address: "https://elsewhere.example/?code=1&state=2" } });
    channel.onmessage!({ data: { address: "https://hub.example/app/signed-in?code=1&state=2" } });
    expect(await s.finished).toEqual({ ok: true });
    expect(finished).toEqual(["https://hub.example/app/signed-in?code=1&state=2"]);
    c.stop();
  });
});
