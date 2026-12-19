import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AskItem } from "@openshrimp/protocol";
import { MemorySecretStore, type SecretStore } from "../secrets/index.ts";
import { ManualClock, waitFor } from "../test-kit.ts";
import { FakePushService } from "./fake-push.ts";
import { checkEndpoint, sendPush } from "./sender.ts";
import {
  fitted,
  messageFor,
  PAD_TO,
  PUSH_DELAY_MS,
  PUSH_FILE,
  PUSH_GAP_MS,
  PUSH_LOOK_MS,
  PushService,
  TEST_GAP_MS,
  VAPID_SECRET,
} from "./service.ts";
import { newP256Pair } from "./webpush.ts";

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const f of cleanups.splice(0).reverse()) f();
});

function temp() {
  const dir = mkdtempSync(join(tmpdir(), "osh-push-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const ask = (id: string, extra: Partial<AskItem> = {}): AskItem => ({
  id,
  source: "agent",
  from: "api",
  kind: "agent",
  question: `Deploy ${id} to production?`,
  headline: `Deploy ${id} to production?`,
  on: ["desk"],
  at: 0,
  options: [
    { label: "No", value: "no" },
    { label: "Yes", value: "yes" },
  ],
  ...extra,
});

function setup(
  o: {
    dir?: string;
    phones?: Record<string, string>;
    secrets?: SecretStore | null;
    /** The hub's way: the paired phones' keys in one read (`phoneKeys`), each read counted. */
    oneRead?: boolean;
  } = {},
) {
  const dir = o.dir ?? temp();
  // The manual clock is the monotonic one; the wall clock is it plus `wall.shift` (a change of
  // the system's time).
  const clock = new ManualClock(Date.now());
  const wall = { shift: 0 };
  const wallNow = () => clock.now() + wall.shift;
  const fake = new FakePushService(wallNow);
  const lines: string[] = [];
  let asks: AskItem[] = [];
  const phones = new Map(Object.entries(o.phones ?? { "key-pixel": "pixel", "key-ipad": "ipad" }));
  const devices = { readable: true };
  const reads = { keys: 0, lookups: 0 };
  const secrets = new MemorySecretStore();
  const push = new PushService({
    file: join(dir, PUSH_FILE),
    secrets: o.secrets === undefined ? secrets : o.secrets,
    lock: join(dir, "push-key.lock"),
    phones: {
      // Like the device store: an unreadable devices.json pairs nobody.
      lookup: (k) => {
        reads.lookups++;
        return devices.readable && phones.has(k) ? { name: phones.get(k)!, phone: true } : null;
      },
      readable: () => devices.readable,
      ...(o.oneRead
        ? {
            phoneKeys: () => {
              reads.keys++;
              return devices.readable ? new Set(phones.keys()) : null;
            },
          }
        : {}),
    },
    clock: { now: wallNow, later: clock.later },
    mono: clock.now,
    log: (l) => lines.push(l),
    fetch: fake.fetch,
  });
  push.start(() => asks);
  cleanups.push(() => push.close());
  const on = async (key = "key-pixel", preview = false) => {
    const s = fake.subscribe(await push.publicKey());
    const r = await push.subscribe({ key, name: phones.get(key)! }, { ...s, preview });
    expect(r).toEqual({ ok: true });
    return s;
  };
  /** Advance the clock and let the sends finish. */
  const step = async (ms: number) => {
    clock.advance(ms);
    await Bun.sleep(30);
  };
  return {
    dir,
    clock,
    wall,
    devices,
    fake,
    lines,
    push,
    secrets,
    phones,
    reads,
    on,
    step,
    setAsks: (a: AskItem[]) => {
      asks = a;
    },
  };
}

describe("where a push may go", () => {
  test("only https on a push service's own name", () => {
    for (const good of [
      "https://web.push.apple.com/QGuQ",
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
      "https://wns2-par02p.notify.windows.com/w/?token=x",
    ])
      expect(checkEndpoint(good).ok).toBe(true);
    for (const bad of [
      "http://web.push.apple.com/x", // not https
      "https://web.push.apple.com:8443/x", // another port
      "https://user:pw@web.push.apple.com/x", // credentials
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://0x7f000001/x", // an IP, however spelled
      "https://192.168.1.10/x",
      "https://localhost/x",
      "https://hub.example.ts.net/x", // the tailnet, or any other name
      "https://evilpush.apple.com.example.org/x",
      "https://notpush.apple.com/x",
      "https://web.push.apple.com/x#frag",
      `https://web.push.apple.com/${"x".repeat(1100)}`,
      "not a url",
      "",
    ])
      expect(checkEndpoint(bad).ok).toBe(false);
  });

  test("a redirect is not followed, a slow service is given up, nothing is thrown", async () => {
    const fake = new FakePushService();
    const vapid = newP256Pair();
    const { toBase64url } = await import("@openshrimp/protocol");
    const s = fake.subscribe(toBase64url(vapid.pub));
    const { fromBase64url } = await import("@openshrimp/protocol");
    const target = {
      endpoint: s.endpoint,
      p256dh: fromBase64url(s.p256dh)!,
      auth: fromBase64url(s.auth)!,
    };
    const opts = {
      vapid,
      sub: "https://example.org/",
      nowS: Math.floor(Date.now() / 1000),
      fetch: fake.fetch,
    };
    expect(await sendPush(target, { hi: 1 }, opts)).toEqual({
      kind: "sent",
      status: 201,
    });
    fake.next = "redirect";
    expect(await sendPush(target, { hi: 1 }, opts)).toMatchObject({
      kind: "failed",
      status: 307,
    });
    fake.next = "hang";
    expect(await sendPush(target, { hi: 1 }, { ...opts, timeoutMs: 50 })).toMatchObject({
      kind: "failed",
      why: "no answer within 0.05 s",
    });
    fake.answer(s.endpoint, 410);
    expect(await sendPush(target, { hi: 1 }, opts)).toEqual({
      kind: "gone",
      status: 410,
    });
    // An address that is not a push service's is never fetched.
    const before = fake.calls.length;
    expect(
      await sendPush({ ...target, endpoint: "https://127.0.0.1/x" }, { hi: 1 }, opts),
    ).toMatchObject({ kind: "failed" });
    expect(fake.calls.length).toBe(before);
  });
});

describe("the push service", () => {
  test("off by default: no key, no file, no timer, no outbound call", async () => {
    const t = setup();
    t.setAsks([ask("widget:a")]);
    await t.step(10 * PUSH_DELAY_MS);
    expect(t.clock.nextTimer()).toBeUndefined();
    expect(t.fake.calls).toEqual([]);
    expect(await t.secrets.list()).toEqual([]);
    expect(existsSync(join(t.dir, PUSH_FILE))).toBe(false);
    expect(t.push.state("key-pixel")).toEqual({ on: false, pages: false, preview: false });
  });

  test("the VAPID key is made once, in the secret store, and stays", async () => {
    const t = setup();
    const k = await t.push.publicKey();
    expect(k.length).toBe(87);
    expect(await t.secrets.list()).toEqual([VAPID_SECRET]);
    expect(await t.push.publicKey()).toBe(k);
    expect(t.lines).toContain("push: made this hub's push key (VAPID)");
  });

  test("a question still open after the delay is pushed once; one answered at once is not", async () => {
    const t = setup();
    const s = await t.on();
    t.setAsks([]);
    await t.step(PUSH_LOOK_MS); // the first look: nothing open
    t.setAsks([ask("widget:a")]);
    await t.step(PUSH_DELAY_MS - PUSH_LOOK_MS);
    expect(t.fake.received).toEqual([]);
    await t.step(2 * PUSH_LOOK_MS);
    expect(t.fake.messages(s.endpoint)).toEqual([
      {
        v: 1,
        kind: "ask",
        ask: "widget:a",
        title: "An agent asks you something",
        body: "Open OpenShrimp to answer.",
        open: ["widget:a"],
      },
    ]);
    const r = t.fake.received[0]!;
    expect(r.headers.urgency).toBe("high");
    expect(r.headers.topic).toBe("asks");
    expect(r.headers.ttl).toBe("3600");
    // Padded: the body is as long for every message.
    expect(r.bytes).toBe(86 + PAD_TO + 1 + 16);
    // Once per question, however long it stays open.
    await t.step(5 * PUSH_GAP_MS);
    expect(t.fake.received.length).toBe(1);
    // A question answered on the shrimp within the delay: no push.
    t.setAsks([ask("widget:a"), ask("widget:b")]);
    await t.step(PUSH_DELAY_MS - 2 * PUSH_LOOK_MS);
    t.setAsks([
      ask("widget:a"),
      ask("widget:b", { answered: { value: "no", label: "No", by: "shrimp" } }),
    ]);
    await t.step(5 * PUSH_GAP_MS);
    expect(t.fake.received.length).toBe(1);
  });

  test("questions open before push was on are never pushed", async () => {
    const t = setup();
    t.setAsks([ask("widget:old")]);
    await t.on();
    await t.step(5 * PUSH_GAP_MS);
    expect(t.fake.received).toEqual([]);
  });

  test("pages have a separate opt-in, survive renewal and never start the question timer", async () => {
    const t = setup();
    const phone = { key: "key-pixel", name: "pixel" };
    const sub = t.fake.subscribe(await t.push.publicKey());
    const page = { id: crypto.randomUUID(), sender: "Client reports", title: "Private title" };
    await t.push.subscribe(phone, { ...sub, channels: "pages", preview: false });
    expect(t.clock.nextTimer()).toBeUndefined();
    const file = join(t.dir, PUSH_FILE);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored.v).toBe(1);
    expect(stored.phones).toEqual({}); // all an older hub can see
    expect(stored.pagesOnly[phone.key].endpoint).toBe(sub.endpoint);
    const again = setup({ dir: t.dir, secrets: t.secrets });
    expect(again.push.state(phone.key)).toEqual({ on: false, pages: true, preview: false });
    expect(again.clock.nextTimer()).toBeUndefined();
    again.push.close();
    // An older phone only offered question previews. Its Yes cannot reveal a page title.
    expect(await t.push.subscribe(phone, { ...sub, preview: true })).toMatchObject({
      ok: false,
      code: "conflict",
    });
    expect(t.push.state(phone.key)).toEqual({ on: false, pages: true, preview: false });
    const other = await t.on("key-ipad", true); // old question subscriber with previews
    t.push.page(page);
    t.setAsks([ask("widget:a")]);
    await t.step(PUSH_DELAY_MS + PUSH_LOOK_MS);
    expect(t.fake.messages(other.endpoint).map((m) => m.kind)).toEqual(["ask"]);
    expect(t.fake.messages(sub.endpoint)).toEqual([
      {
        v: 1,
        kind: "page",
        pageId: page.id,
        title: "OpenShrimp",
        body: "A page was sent to you.",
      },
    ]);
    // A question-only client resending an existing subscription preserves the page choice.
    await t.push.subscribe(phone, { ...sub, channels: "both", preview: true });
    await t.push.subscribe(phone, { ...sub, preview: true });
    expect(t.push.state(phone.key)).toEqual({ on: true, pages: true, preview: true });
    t.push.page({ ...page, id: crypto.randomUUID() });
    await waitFor(() => t.fake.messages(sub.endpoint).length === 2, "second delivery");
    const pushes = t.fake.received.filter((r) => r.endpoint === sub.endpoint);
    expect(pushes[1]!.message.body).toBe(page.title);
    expect(pushes[1]!.bytes).toBe(pushes[0]!.bytes);
    expect(pushes[1]!.headers.urgency).toBe("normal");
    expect(pushes[1]!.headers.topic).toBeUndefined();
    expect(JSON.stringify(pushes.map((p) => p.message))).not.toContain(page.sender);
    expect(t.lines.join(" ")).not.toContain(page.title);
    await t.push.subscribe(phone, { ...sub, channels: "questions", preview: true });
    expect(JSON.parse(readFileSync(file, "utf8")).pagesOnly).toEqual({});
    await t.step(PUSH_DELAY_MS + PUSH_LOOK_MS);
    expect(t.fake.messages(sub.endpoint)).toHaveLength(2);
    expect(t.push.state(phone.key)).toEqual({ on: true, pages: false, preview: true });
  });

  test("renewal checks the revision after key validation, including a full unsubscribe", async () => {
    const t = setup();
    const phone = { key: "key-pixel", name: "pixel" };
    const key = await t.push.publicKey();
    const sub = t.fake.subscribe(key);
    await t.push.subscribe(phone, { ...sub, channels: "both", preview: true });
    const rev = t.push.revision(phone.key);
    const stale = t.push.subscribe(phone, {
      ...t.fake.subscribe(key),
      channels: "both",
      preview: true,
      rev,
    });
    expect(t.push.reduce(phone, { channels: "questions", preview: false, rev })).toEqual({
      ok: true,
    });
    expect(await stale).toMatchObject({ ok: false, code: "conflict" });
    expect(t.push.unsubscribe(phone, rev)).toMatchObject({ ok: false, code: "conflict" });
    expect(t.push.state(phone.key)).toEqual({ on: true, pages: false, preview: false });
    const current = t.push.revision(phone.key);
    expect(t.push.reduce(phone, { channels: "both", preview: false, rev: current }).ok).toBe(false);
    expect(t.push.reduce(phone, { channels: "questions", preview: true, rev: current }).ok).toBe(
      false,
    );
    const pending = t.push.subscribe(phone, {
      ...sub,
      channels: "questions",
      preview: false,
      rev: current,
    });
    expect(t.push.unsubscribe(phone, current)).toEqual({ ok: true });
    expect(await pending).toMatchObject({ ok: false, code: "conflict" });
    expect(t.push.state(phone.key)).toEqual({ on: false, pages: false, preview: false });
    expect(t.clock.nextTimer()).toBeUndefined();
    const again = setup({ dir: t.dir, secrets: t.secrets });
    expect(again.push.state(phone.key)).toEqual(t.push.state(phone.key));
    expect(again.push.revision(phone.key)).not.toBe(t.push.revision(phone.key));
  });

  test("a removed phone gets no page, even when removed during encryption", async () => {
    const t = setup();
    const phone = { key: "key-pixel", name: "pixel" };
    const sub = t.fake.subscribe(await t.push.publicKey());
    await t.push.subscribe(phone, { ...sub, channels: "pages", preview: true });
    const page = { id: crypto.randomUUID(), sender: "Your assistant", title: "Report" };
    t.push.page(page);
    t.phones.delete(phone.key);
    await t.step(PUSH_LOOK_MS);
    expect(t.fake.calls).toEqual([]);
    t.push.page(page);
    expect(t.push.state(phone.key).pages).toBe(false);
    expect(t.fake.calls).toEqual([]);
  });

  test("a burst: one push, then one more for what came meanwhile, never more than one per gap", async () => {
    const t = setup();
    const s = await t.on();
    await t.step(PUSH_LOOK_MS);
    t.setAsks([ask("widget:a", { at: 1 })]);
    await t.step(PUSH_DELAY_MS + PUSH_LOOK_MS);
    expect(t.fake.received.length).toBe(1);
    // Three more within the gap.
    t.setAsks([
      ask("widget:a", { at: 1 }),
      ask("widget:b", { at: 2 }),
      ask("widget:c", { at: 3 }),
      ask("widget:d", { at: 4 }),
    ]);
    await t.step(PUSH_GAP_MS - 2 * PUSH_LOOK_MS);
    expect(t.fake.received.length).toBe(1);
    await t.step(3 * PUSH_LOOK_MS);
    const msgs = t.fake.messages(s.endpoint);
    expect(msgs.length).toBe(2);
    // The newest, and how many more.
    expect(msgs[1]).toMatchObject({
      ask: "widget:d",
      body: "Open OpenShrimp to answer. 2 more questions are waiting.",
      open: ["widget:a", "widget:b", "widget:c", "widget:d"],
    });
    await t.step(5 * PUSH_GAP_MS);
    expect(t.fake.received.length).toBe(2);
  });

  test("preview shows who asks and the question, cut short, as text", async () => {
    const t = setup();
    const s = await t.on("key-pixel", true);
    await t.step(PUSH_LOOK_MS);
    t.setAsks([
      ask("talk:1", {
        source: "talk",
        from: "Your assistant",
        headline: `Send the mail to Robin?\n${"x".repeat(300)}`,
      }),
    ]);
    await t.step(PUSH_DELAY_MS + PUSH_LOOK_MS);
    const m = t.fake.messages(s.endpoint)[0]!;
    expect(m.title).toBe("Your assistant");
    expect(m.body).toStartWith("Send the mail to Robin? xxx");
    expect((m.body as string).length).toBe(140);
    expect(t.push.state("key-pixel")).toEqual({ on: true, pages: false, preview: true });
    // Without preview the question never travels, not even encrypted.
    expect(messageFor(ask("widget:z"), 0, false).body).not.toContain("Deploy");
    expect(messageFor(ask("widget:z"), 1, false).body).toBe(
      "Open OpenShrimp to answer. One more question is waiting.",
    );
  });

  test("each phone its own: two phones, one push each; the subscription is kept per phone", async () => {
    const t = setup();
    const a = await t.on("key-pixel");
    const b = await t.on("key-ipad");
    await t.step(PUSH_LOOK_MS);
    t.setAsks([ask("widget:a")]);
    await t.step(PUSH_DELAY_MS + PUSH_LOOK_MS);
    expect(t.fake.messages(a.endpoint).length).toBe(1);
    expect(t.fake.messages(b.endpoint).length).toBe(1);
    // A new subscription of the same phone replaces its old one.
    const a2 = await t.on("key-pixel");
    const doc = JSON.parse(readFileSync(join(t.dir, PUSH_FILE), "utf8"));
    expect(Object.keys(doc.phones).sort()).toEqual(["key-ipad", "key-pixel"]);
    expect(doc.phones["key-pixel"].endpoint).toBe(a2.endpoint);
    expect(statSync(join(t.dir, PUSH_FILE)).mode & 0o777).toBe(0o600);
  });

  test("a phone removed, or gone at the push service, is dropped; the last one stops the timer", async () => {
    const t = setup();
    const a = await t.on("key-pixel");
    await t.on("key-ipad");
    t.fake.answer(a.endpoint, 410);
    await t.step(PUSH_LOOK_MS);
    t.setAsks([ask("widget:a")]);
    await t.step(PUSH_DELAY_MS + PUSH_LOOK_MS);
    await waitFor(() => !t.push.state("key-pixel").on, "pixel dropped");
    expect(
      t.lines.some((l) =>
        l.includes("pixel lost its subscription (the push service answered 410)"),
      ),
    ).toBe(true);
    // ipad is removed with `device remove`: the hub's file watch prunes it.
    t.phones.delete("key-ipad");
    t.push.prune();
    expect(t.push.state("key-ipad").on).toBe(false);
    expect(JSON.parse(readFileSync(join(t.dir, PUSH_FILE), "utf8")).phones).toEqual({});
    expect(t.clock.nextTimer()).toBeUndefined();
    const calls = t.fake.calls.length;
    t.setAsks([ask("widget:b")]);
    await t.step(5 * PUSH_GAP_MS);
    expect(t.fake.calls.length).toBe(calls);
  });

  test("subscriptions survive a restart; a broken file is set aside, a newer one left alone", async () => {
    const t = setup();
    await t.on("key-pixel", true);
    t.push.close();
    // A pre-pages hub wrote only the phones map, with no channels field.
    const file = join(t.dir, PUSH_FILE);
    const { phones } = JSON.parse(readFileSync(file, "utf8"));
    delete phones["key-pixel"].channels;
    writeFileSync(file, JSON.stringify({ v: 1, phones }));
    const again = setup({ dir: t.dir });
    expect(again.push.state("key-pixel")).toEqual({ on: true, pages: false, preview: true });
    again.push.close();
    writeFileSync(join(t.dir, PUSH_FILE), "{nope");
    const broken = setup({ dir: t.dir });
    expect(broken.push.state("key-pixel").on).toBe(false);
    expect(broken.lines.some((l) => l.includes("set aside"))).toBe(true);
    broken.push.close();
    writeFileSync(join(t.dir, PUSH_FILE), JSON.stringify({ v: 2, phones: {}, more: 1 }));
    const newer = setup({ dir: t.dir });
    expect(newer.lines.some((l) => l.includes("format 2"))).toBe(true);
    expect(newer.push.available).toBe(false);
    expect(readFileSync(join(t.dir, PUSH_FILE), "utf8")).toContain('"v":2');
  });

  test("refuses a subscription to anything but a push service, or with keys that aren't", async () => {
    const t = setup();
    const key = await t.push.publicKey();
    const s = t.fake.subscribe(key);
    const who = { key: "key-pixel", name: "pixel" };
    expect(
      await t.push.subscribe(who, {
        ...s,
        endpoint: "https://192.168.1.2/push",
        preview: false,
      }),
    ).toMatchObject({ ok: false, code: "refused" });
    expect(await t.push.subscribe(who, { ...s, p256dh: s.auth, preview: false })).toMatchObject({
      ok: false,
      code: "invalid",
    });
    expect(
      await t.push.subscribe({ key: "key-stranger", name: "x" }, { ...s, preview: false }),
    ).toMatchObject({ ok: false, code: "refused" });
    expect(t.push.state("key-pixel").on).toBe(false);
  });

  test("a test push: now, to this phone, at most one every few seconds", async () => {
    const t = setup();
    const who = { key: "key-pixel", name: "pixel" };
    expect(await t.push.test(who)).toMatchObject({ ok: false });
    const s = await t.on();
    expect(await t.push.test(who)).toEqual({
      ok: true,
      text: "Sent. It should show in a moment.",
    });
    expect(t.fake.messages(s.endpoint)).toEqual([
      {
        v: 1,
        kind: "test",
        title: "OpenShrimp",
        body: "Notifications work. A question will look like this.",
      },
    ]);
    expect(t.fake.received[0]!.headers.topic).toBe("test");
    expect((await t.push.test(who)).ok).toBe(false);
    t.clock.advance(TEST_GAP_MS);
    expect((await t.push.test(who)).ok).toBe(true);
  });
});

describe("the push service, when things go wrong (review of #298)", () => {
  test("a secret store that refuses the key fails the request at once (no endless redraw)", async () => {
    const store = new MemorySecretStore();
    store.set = async () => {
      throw new Error("the keyring is locked");
    };
    const t = setup({ secrets: store });
    const r = await Promise.race([
      t.push.publicKey().then(
        () => "made",
        (e: Error) => e.message,
      ),
      Bun.sleep(500).then(() => "hung"),
    ]);
    expect(r).toBe("the keyring is locked");
  });

  test("automatic drops still take effect in memory when push.json cannot be written", async () => {
    const t = setup();
    const a = await t.on("key-pixel");
    await t.on("key-ipad");
    const unhandled: unknown[] = [];
    const catcher = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", catcher);
    cleanups.push(() => process.off("unhandledRejection", catcher));
    // The atomic write's temporary file can't be made (a full disk fails the same way).
    mkdirSync(join(t.dir, `${PUSH_FILE}.${process.pid}.tmp`));
    // A 410 from the push service drops the phone (from a look, a promise nobody awaits)…
    t.fake.answer(a.endpoint, 410);
    await t.step(PUSH_LOOK_MS);
    t.setAsks([ask("widget:a")]);
    await t.step(PUSH_DELAY_MS + PUSH_LOOK_MS);
    await waitFor(() => !t.push.state("key-pixel").on, "pixel dropped");
    // …and so does a removed phone, from the hub's file watch.
    t.phones.delete("key-ipad");
    expect(() => t.push.prune()).not.toThrow();
    expect(t.push.state("key-ipad").on).toBe(false);
    await Bun.sleep(30);
    expect(unhandled).toEqual([]);
    expect(t.lines.filter((l) => l.includes("could not be written")).length).toBe(2);
    // The file still says what it said before.
    expect(Object.keys(JSON.parse(readFileSync(join(t.dir, PUSH_FILE), "utf8")).phones)).toEqual([
      "key-pixel",
      "key-ipad",
    ]);
  });

  test("an unreadable devices.json drops no notifications; a removed phone still is", async () => {
    const t = setup();
    const a = await t.on("key-pixel");
    t.devices.readable = false;
    t.push.prune();
    expect(t.push.state("key-pixel").on).toBe(true);
    // A look while it is unreadable sends nothing and drops nothing.
    await t.step(PUSH_LOOK_MS);
    t.setAsks([ask("widget:a")]);
    await t.step(PUSH_DELAY_MS + PUSH_LOOK_MS);
    expect(t.push.state("key-pixel").on).toBe(true);
    expect(Object.keys(JSON.parse(readFileSync(join(t.dir, PUSH_FILE), "utf8")).phones)).toEqual([
      "key-pixel",
    ]);
    t.devices.readable = true;
    await t.step(PUSH_LOOK_MS);
    await waitFor(() => t.fake.messages(a.endpoint).length === 1, "pushed once readable");
    t.phones.delete("key-pixel");
    t.push.prune();
    expect(t.push.state("key-pixel").on).toBe(false);
  });

  test("prune decides from one read of the paired phones (#270's follow-up of #292)", async () => {
    const t = setup({ oneRead: true });
    await t.on("key-pixel");
    await t.on("key-ipad");
    t.phones.delete("key-ipad");
    t.reads.keys = 0;
    t.reads.lookups = 0;
    t.push.prune();
    expect(t.reads).toEqual({ keys: 1, lookups: 0 });
    expect(t.push.state("key-ipad").on).toBe(false);
    expect(t.push.state("key-pixel").on).toBe(true);
    // Unreadable: that one read says so, and nothing is dropped.
    t.devices.readable = false;
    t.phones.delete("key-pixel");
    t.push.prune();
    expect(t.push.state("key-pixel").on).toBe(true);
    expect(t.reads.lookups).toBe(0);
  });

  test("the delay and the gap follow a monotonic clock, not the wall clock", async () => {
    const t = setup();
    const s = await t.on();
    await t.step(PUSH_LOOK_MS);
    t.setAsks([ask("widget:a")]);
    await t.step(PUSH_DELAY_MS + PUSH_LOOK_MS);
    expect(t.fake.messages(s.endpoint).length).toBe(1);
    // The wall clock jumps back an hour (an NTP fix): the next question still goes out on time.
    t.wall.shift = -3_600_000;
    t.setAsks([ask("widget:a"), ask("widget:b")]);
    await t.step(PUSH_GAP_MS + PUSH_LOOK_MS);
    await waitFor(() => t.fake.messages(s.endpoint).length === 2, "second push after the gap");
    // It jumps forward a day: no question goes out before its delay, nor inside the gap.
    t.wall.shift = 86_400_000;
    t.setAsks([ask("widget:a"), ask("widget:b"), ask("widget:c")]);
    await t.step(PUSH_LOOK_MS);
    await t.step(PUSH_LOOK_MS);
    expect(t.fake.messages(s.endpoint).length).toBe(2);
  });

  test("no secret store: a subscription left in push.json runs no timer and calls nobody", async () => {
    const t = setup();
    await t.on("key-pixel");
    t.push.close();
    const again = setup({ dir: t.dir, secrets: null });
    expect(again.push.available).toBe(false);
    again.setAsks([ask("widget:a")]);
    expect(again.clock.nextTimer()).toBeUndefined();
    await again.step(PUSH_DELAY_MS + PUSH_GAP_MS);
    expect(again.fake.calls).toEqual([]);
  });

  test("nothing is written after close", async () => {
    const t = setup();
    await t.on("key-pixel");
    const before = readFileSync(join(t.dir, PUSH_FILE), "utf8");
    t.push.close();
    t.push.unsubscribe({ key: "key-pixel", name: "pixel" });
    expect(readFileSync(join(t.dir, PUSH_FILE), "utf8")).toBe(before);
  });

  test("every question push has the same length, however long the text", async () => {
    const t = setup();
    const s = await t.on("key-pixel", true);
    await t.step(PUSH_LOOK_MS);
    // Short, long and long-in-bytes (each control character is six bytes of JSON).
    const nasty = "\u0001".repeat(400);
    const asks = [
      ask("widget:a", { from: "x", headline: "Yes?" }),
      ask("widget:b", { from: nasty, headline: nasty }),
      ask("widget:c", { from: "日本".repeat(40), headline: "日本語".repeat(100) }),
    ];
    for (let i = 0; i < asks.length; i++) {
      t.setAsks(asks.slice(0, i + 1));
      await t.step(PUSH_DELAY_MS + PUSH_GAP_MS);
    }
    await waitFor(() => t.fake.messages(s.endpoint).length === 3, "three pushes");
    expect(new Set(t.fake.received.map((r) => r.bytes)).size).toBe(1);
    // The one that could not fit says so in general words, never cut mid-question.
    expect(t.fake.messages(s.endpoint)[1]!.title).toBe("OpenShrimp");
    const long = messageFor(asks[1]!, 0, true, ["widget:a", "widget:b"]);
    expect(fitted(long)).not.toHaveProperty("open");
  });

  test("a corrupt push.json is set aside without quoting it in the log", async () => {
    const t = setup();
    t.push.close();
    writeFileSync(
      join(t.dir, PUSH_FILE),
      '{"v":1,"phones":{"k":{"endpoint":"https://secret.example',
    );
    const broken = setup({ dir: t.dir });
    const line = broken.lines.find((l) => l.includes("set aside"))!;
    expect(line).toBeDefined();
    expect(line).not.toContain("secret.example");
    expect(line).not.toMatch(/JSON Parse|Unexpected|Unterminated/);
  });
});
