import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AskItem } from "@openshrimp/protocol";
import { MemorySecretStore } from "../secrets/index.ts";
import { ManualClock, waitFor } from "../test-kit.ts";
import { FakePushService } from "./fake-push.ts";
import { checkEndpoint, sendPush } from "./sender.ts";
import {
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

function setup(o: { dir?: string; phones?: Record<string, string> } = {}) {
  const dir = o.dir ?? temp();
  const clock = new ManualClock(Date.now());
  const fake = new FakePushService(clock.now);
  const lines: string[] = [];
  let asks: AskItem[] = [];
  const phones = new Map(Object.entries(o.phones ?? { "key-pixel": "pixel", "key-ipad": "ipad" }));
  const secrets = new MemorySecretStore();
  const push = new PushService({
    file: join(dir, PUSH_FILE),
    secrets,
    lock: join(dir, "push-key.lock"),
    phones: {
      lookup: (k) => (phones.has(k) ? { name: phones.get(k)!, phone: true } : null),
    },
    clock,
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
    fake,
    lines,
    push,
    secrets,
    phones,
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
    expect(t.push.state("key-pixel")).toEqual({ on: false, preview: false });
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
    expect(t.push.state("key-pixel")).toEqual({ on: true, preview: true });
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
    const again = setup({ dir: t.dir });
    expect(again.push.state("key-pixel")).toEqual({ on: true, preview: true });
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
