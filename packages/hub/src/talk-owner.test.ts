import { QUESTION_TAKES_MS } from "./bubble-time.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUDIO_RATE,
  encodeAudioFrame,
  pcm16Bytes,
  type HubMessage,
  type Talk,
} from "@openshrimp/protocol";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import { linkSync } from "@openshrimp/link/bun";
import { OwnerLink, OwnerRequestError } from "@openshrimp/owner-client";
import { fromBase64url, linkUrl, type AskItem } from "@openshrimp/protocol";
import type { OutsideAnswer } from "./connections/approver.ts";
import { FakeBrain, type FakeTurn } from "./brain/fake.ts";
import { DeviceStore } from "./devices.ts";
import { noteMs, STALE_REFUSED, UNNAMED_YES_REFUSED } from "./hub.ts";
import { loadLinkKey } from "./link-key.ts";
import { OWNER_TICK_MS } from "./owner/service.ts";
import { serve, type Serving } from "./server.ts";
import { BUBBLES, OWNER_RECENT_MS, replyAwaitsMs } from "./talk.ts";
import { deviceKey, ManualClock, SecureDevice, sentences } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";
import { FakeSpeech } from "./voice/fake.ts";

// Talk ownership (#100, the review's finding 12 and #150's open notes): with two devices the hub
// says whose exchange it is (`mine`, per recipient), takes listens, audio and answers only from
// the owner, names every talk state (`rev`) so a late answer or a dismiss of something gone is
// told apart, and carries the talk state in `welcome`. Two paired version 3 clients (the
// reference client, real WebSockets and the WebAssembly link) against a real hub; the protocol
// README's "Who owns the exchange" is the contract.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const deskKey = deviceKey();
const sideKey = deviceKey();

/** 20 ms of a 300 Hz tone: speech to the fake speech to text. */
const BLOCK = pcm16Bytes(
  Int16Array.from({ length: 320 }, (_, i) =>
    Math.round(8000 * Math.sin((2 * Math.PI * 300 * i) / AUDIO_RATE)),
  ),
);

interface Env {
  serving: Serving;
  dir: string;
  lines: string[];
  clock: ManualClock;
  brain: () => FakeBrain;
  hear: { text: string };
  devices: DeviceStore;
}

function start(dir?: string, speech = true): Env {
  if (!dir) {
    dir = mkdtempSync(join(tmpdir(), "openshrimp-owner-"));
    const d = dir;
    cleanups.push(() => rmSync(d, { recursive: true, force: true }));
    writeFileSync(
      join(dir, "brain.json"),
      JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
    );
  }
  const devices = new DeviceStore(dir);
  if (!devices.lookup(deskKey.key)) devices.add("desk", deskKey.key);
  if (!devices.lookup(sideKey.key)) devices.add("side", sideKey.key);
  const lines: string[] = [];
  const clock = new ManualClock(Date.now());
  const hear = { text: "hello" };
  let brain: FakeBrain | null = null;
  // `ask …` replies and awaits; `approve …` asks to run a tool, then replies; `slow …` replies
  // at once and works on (a running turn); `wait …` thinks for a while (an outside ask fits in).
  const script = (sent: string): FakeTurn => {
    // The sentence, without the context line a spoken one carries (#170).
    const text = sent.split("\n")[0]!;
    if (text.startsWith("ask"))
      return [{ tool: "reply", input: { text: "Which one?", done: false } }];
    if (text.startsWith("approve"))
      return [{ approval: "frobnicate" }, { tool: "reply", input: { text: "Done.", done: true } }];
    if (text.startsWith("slow"))
      return [{ tool: "reply", input: { text: "On it.", done: true } }, { wait: 20_000 }];
    if (text.startsWith("wait")) return [{ wait: 20_000 }];
    if (text.startsWith("later"))
      return [
        { tool: "reply", input: { text: "On it.", done: true } },
        { wait: 300 },
        { approval: "frobnicate" },
        { wait: 100 },
      ];
    if (text.startsWith("brief"))
      return [{ tool: "reply", input: { text: "On it.", done: true } }, { wait: 400 }];
    return [{ tool: "reply", input: { text: `Heard: ${text}.`, done: true } }];
  };
  const serving: Serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(dir),
    devices,
    linkKey: loadLinkKey(dir),
    log: (l) => lines.push(l),
    version: "test",
    dataDir: dir,
    clock,
    lan: { hostname: "127.0.0.1", port: 0 },
    speech: speech ? new FakeSpeech({ text: () => hear.text }) : null,
    makeBrain: () => {
      brain = new FakeBrain((text) => script(text), {
        call: async (tool, input) => {
          if (tool !== "reply") return {};
          const i = input as { text: string; done: boolean };
          return serving.talk.reply(i.text, i.done);
        },
      });
      return brain;
    },
  });
  cleanups.push(() => serving.stop());
  return { serving, dir, lines, clock, brain: () => brain!, hear, devices };
}

/** A paired version 3 device; `firmware` starting with `lab` is a simulator. */
async function connect(
  env: Env,
  key: ReturnType<typeof deviceKey>,
  device: string,
  firmware = "0.1.0+test",
): Promise<SecureDevice> {
  const { device: d, verdict } = await SecureDevice.connect(
    env.serving.lanUrl!,
    env.serving.linkKey.public,
    key,
    { extra: { device, audio: true, firmware } },
  );
  cleanups.push(() => d.close());
  expect(verdict).toMatchObject({ t: "welcome", v: 3 });
  return d;
}

let n = 1000;
const event = (d: SecureDevice, e: Record<string, unknown>) =>
  d.send({ t: "event", n: n++, ...e } as never);
const talks = (d: SecureDevice) =>
  d.messages.filter((m): m is Extract<HubMessage, { t: "talk" }> => m.t === "talk");
const last = (d: SecureDevice): Talk | undefined => talks(d).at(-1);
const stops = (d: SecureDevice) => d.messages.filter((m) => m.t === "stop");
/** What the brain was sent, without the context line a spoken sentence carries (#170). */
const said = (env: Env) => env.brain().sent.map((s) => s.split("\n")[0]!);

async function until(what: string, pred: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

/** `frames` of audio, sealed, numbered from 0 (the board's stream after its `listen-start`). */
function stream(d: SecureDevice, frames: number) {
  for (let i = 0; i < frames; i++) d.sendFrame(d.link!.sealBinary(encodeAudioFrame(i, BLOCK)));
}

/** A double press on a board: `listen-start` with audio, then `frames` of it. */
function listen(d: SecureDevice, frames = 30) {
  event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
  stream(d, frames);
}

describe("whose exchange it is (gap 1)", () => {
  test("a listen stays on its device and a second microphone gets only a busy note", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    env.hear.text = "what time is it";
    listen(a);
    await until("listening", () => last(a)?.state === "listening");
    expect(last(a)).toMatchObject({ state: "listening", mine: true });
    expect(talks(b)).toEqual([]);

    // Another device gets only its busy note. Nothing it streams counts.
    listen(b);
    await until("stop busy on side", () => stops(b).length === 1);
    expect(stops(b)).toEqual([{ t: "stop", reason: "busy" }]);
    await until("the calm bubble", () => last(b)?.state === "error");
    expect(last(b)).toMatchObject({ state: "error", text: BUBBLES.elsewhere, mine: false });
    expect(stops(a)).toEqual([]);
    env.clock.advance(noteMs(BUBBLES.elsewhere));
    await until("back to widgets", () => last(b)?.state === "idle");
    expect(env.lines).toContain(
      "voice: device side (" + fp(env, "side") + ") sends audio with no listen-start: dropped",
    );

    // The owner sends: one sentence, the owner's.
    event(a, { kind: "listen-end" });
    await until("the reply", () => last(a)?.state === "reply");
    expect(said(env)).toEqual(["what time is it"]);
    expect(last(a)).toMatchObject({ mine: true, text: "Heard: what time is it." });
    expect(talks(b).map((t) => t.state)).toEqual(["error", "idle"]);
    for (const d of [a, b]) expect(d.oddities).toEqual([]);
  });

  test("a busy note lasts through the owner's reply and the next conversation can start on either board", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    event(a, { kind: "listen-start" });
    await until("listening", () => last(a)?.state === "listening");
    event(b, { kind: "listen-start" });
    await until("busy", () => last(b)?.text === BUBBLES.elsewhere);
    event(a, { kind: "listen-end", text: "first" });
    await until("reply", () => last(a)?.state === "reply");
    event(a, { kind: "talk", answer: "dismiss", rev: last(a)!.rev });
    await until("desk idle", () => last(a)?.state === "idle");
    env.clock.advance(noteMs(BUBBLES.elsewhere));
    await until("side idle", () => last(b)?.state === "idle");
    expect(talks(b).map((t) => t.state)).toEqual(["error", "idle"]);
    const before = talks(a).length;
    event(b, { kind: "say", text: "second" });
    await until("side's reply", () => last(b)?.text === "Heard: second.");
    expect(last(b)?.mine).toBe(true);
    expect(talks(a)).toHaveLength(before);
  });

  test("a dismiss on another device cannot cancel or discard the owner's audio", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    listen(a);
    await until("listening", () => last(a)?.state === "listening");
    // A legacy dismiss and even one with the exact revision are local to the other screen.
    for (const rev of [undefined, last(a)!.rev]) {
      const count = talks(b).length;
      event(b, { kind: "talk", answer: "dismiss", rev });
      await until("idle on side", () => talks(b).length > count);
      expect(last(b)?.state).toBe("idle");
      expect(env.serving.hub.talkState().state).toBe("listening");
    }
    stream(a, 5);
    event(a, { kind: "listen-end" });
    await until("the owner's answer", () => last(a)?.state === "reply");
    expect(said(env)).toEqual(["hello"]);
    expect(talks(b).every((m) => m.state === "idle")).toBe(true);
  });

  test("voice setup errors stay on the requesting board", async () => {
    const env = start(undefined, false);
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    listen(a, 0);
    await until("setup error", () => last(a)?.state === "error");
    expect(last(a)?.text).toBe(BUBBLES.voiceOff);
    expect(stops(a)).toEqual([{ t: "stop", reason: "unavailable" }]);
    expect(talks(b)).toEqual([]);
  });
});

describe("the next sentence right after a reply, with two devices", () => {
  test("the owner speaks again while the work runs: its sentence waits, then goes; the other device's double press is still refused", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "brief job" });
    await until("the reply", () => last(a)?.state === "reply");
    // The owner's next listen, with audio, while the turn works on: taken, and it streams.
    env.hear.text = "and the weather";
    listen(a);
    await until("listening", () => last(a)?.state === "listening");
    expect(stops(a)).toEqual([]);
    // The other device's double press now: the owner's exchange, refused calmly.
    listen(b, 3);
    await until("stop busy on side", () => stops(b).length === 1);
    event(a, { kind: "listen-end" });
    await until("the sentence waits", () =>
      env.lines.some((l) => l.includes("waits for the turn before it to end")),
    );
    expect(sentences(env.brain())).toEqual(["brief job"]);
    await until("thinking on the owner", () => last(a)?.state === "thinking");
    expect(last(a)).toMatchObject({ state: "thinking", mine: true });
    await until("it went", () => env.brain().sent.length === 2, 4000);
    expect(sentences(env.brain())).toEqual(["brief job", "and the weather"]);
    await until("its reply", () => last(a)?.text === "Heard: and the weather.");
    expect(last(a)).toMatchObject({ mine: true });
    expect(last(b)).toMatchObject({ mine: false });
  });
});

describe("a refused listen (gap 2)", () => {
  test("stop busy ends it on the device; the dismiss its silence sends never cancels the running turn", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "slow job please" });
    await until("the reply", () => last(a)?.state === "reply");
    expect(env.serving.talk.busy).toBe(true);
    // The other device double-presses while the turn runs: refused (the owner's exchange).
    listen(b);
    await until("stop busy", () => stops(b).length === 1);
    // Firmware before talk ownership keeps listening on screen and closes it after 8 s of
    // silence with a dismiss (no `rev`): it closes only its own view.
    event(b, { kind: "talk", answer: "dismiss" });
    await until("the log", () => env.lines.some((l) => /after its refused listen/.test(l)));
    expect(env.serving.talk.busy).toBe(true);
    expect(env.lines.some((l) => /the turn is cancelled/.test(l))).toBe(false);
    expect(last(a)).toMatchObject({ state: "reply", text: "On it.", mine: true });
    // Even a deliberate dismissal of the busy note cannot close the owner's bubble.
    listen(b, 3);
    await until("stop busy again", () => stops(b).length === 2);
    await until("the busy note", () => last(b)?.state === "error");
    event(b, { kind: "talk", answer: "dismiss", rev: last(b)!.rev });
    await until("closed on side", () => last(b)?.state === "idle");
    expect(last(a)?.state).toBe("reply");
    event(a, { kind: "talk", answer: "dismiss", rev: last(a)!.rev });
    await until("closed on desk", () => last(a)?.state === "idle");
    // The owner speaks again at once while that work goes on: its listen is taken (no stop),
    // and the dismiss its silence sends closes only that listen: the work still goes on.
    listen(a, 3);
    await until("listening", () => last(a)?.state === "listening");
    expect(stops(a)).toEqual([]);
    event(a, { kind: "talk", answer: "dismiss", rev: last(a)!.rev });
    await until("idle", () => last(a)?.state === "idle");
    expect(env.lines.some((l) => /the turn is cancelled/.test(l))).toBe(false);
    expect(env.lines.some((l) => /the next sentence's listen closed by device desk/.test(l))).toBe(
      true,
    );
  });

  test("a dismiss naming an exchange that is over closes only that device's view", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "hello there" });
    await until("the reply", () => last(a)?.state === "reply");
    const old = last(a)!.rev!;
    env.clock.advance(10_000);
    await until("idle", () => last(a)?.state === "idle");
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "slow work" });
    await until("the next reply", () => last(a)?.state === "reply" && last(a)!.text === "On it.");
    const count = talks(a).length;
    event(a, { kind: "talk", answer: "dismiss", rev: old });
    await until("the truth", () => talks(a).length > count);
    expect(last(a)).toMatchObject({ state: "reply", text: "On it." });
    expect(env.serving.talk.busy).toBe(true);
    expect(env.lines).toContain(
      `talk: device desk (${fp(env, "desk")}) dismissed an exchange that is over: its view only`,
    );
  });
});

describe("an answer names what it answers (gap 3)", () => {
  test("the owner's Yes with the shown revision counts; another device's, or a stale one, is refused calmly and the question stays", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "approve it" });
    await until("the question", () => last(a)?.state === "approval");
    const q = last(a)!;
    expect(q).toMatchObject({ mine: true });
    expect(talks(b)).toEqual([]);
    // Another device's Yes: not its exchange.
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    event(b, { kind: "talk", answer: "yes", approval: q.approval, rev: q.rev });
    await until("its note", () => last(b)?.state === "error");
    expect(last(b)!.text).toBe(BUBBLES.elsewhere);
    // A stale revision (a held button, a late frame).
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    event(a, { kind: "talk", answer: "yes", approval: q.approval, rev: q.rev! - 1 });
    await until("the stale note", () => last(a)?.state === "error");
    expect(last(a)!.text).toBe(STALE_REFUSED);
    expect(env.serving.hub.talkState().state).toBe("approval");
    expect(env.brain().approvals).toEqual([]);
    // Each note stays its own time on its device (the longer one is b's).
    env.clock.advance(Math.max(noteMs(STALE_REFUSED), noteMs(BUBBLES.elsewhere)));
    await until(
      "the question again",
      () => last(a)?.state === "approval" && last(b)?.state === "idle",
    );
    // The owner's, naming it.
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    event(a, { kind: "talk", answer: "yes", approval: q.approval, rev: q.rev });
    await until("the reply", () => last(a)?.state === "reply");
    expect(env.brain().approvals).toMatchObject([{ tool: "frobnicate", allowed: true }]);
  });

  test("a Yes to an outside action needs the id and the revision; without them (older firmware) it never counts", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "wait for it" });
    await until("thinking", () => last(a)?.state === "thinking");
    let answer: OutsideAnswer | null = null;
    void env.serving.talk
      .askOutside({ tool: "mail/send", question: "Send the mail?" })
      .then((r) => (answer = r));
    await until("the question", () => last(a)?.state === "approval");
    const q = last(a)!;
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    event(a, { kind: "talk", answer: "yes", approval: q.approval });
    await until("the note", () => last(a)?.state === "error");
    expect(last(a)!.text).toBe(UNNAMED_YES_REFUSED);
    expect(answer).toBeNull();
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    event(a, { kind: "talk", answer: "yes", approval: q.approval, rev: q.rev });
    await until("the answer", () => answer !== null);
    expect(answer).toMatchObject({ yes: true });
  });

  test("a choice names the widget's revision: one from before the question changed is refused, the ask stays", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const ask = (question: string) => ({
      schemaVersion: SCHEMA_VERSION,
      root: "widget",
      elements: {
        widget: { type: "Widget", props: { status: "needs-you" }, children: ["q", "choice"] },
        q: { type: "Headline", props: { text: question } },
        choice: {
          type: "Choice",
          props: {
            options: [
              { label: "No", value: "no" },
              { label: "Yes", value: "yes" },
            ],
          },
        },
      },
    });
    const shown = env.serving.hub.show(ask("Delete the old branch?"));
    expect(shown.ok).toBe(true);
    const id = shown.ok ? shown.id : "";
    await until("define", () => a.messages.some((m) => m.t === "define" && m.id === id));
    const first = (a.messages.find((m) => m.t === "define" && m.id === id) as { rev: number }).rev;
    const outcome = env.serving.hub.waitForChoice(id, 60_000);
    // The question is replaced in the same widget (only its text): a new rev, a define.
    env.serving.hub.show(ask("Delete every branch?"), { id });
    await until("the new define", () =>
      a.messages.some((m) => m.t === "define" && m.id === id && m.rev !== first),
    );
    // A press that landed on the old question (a held button, a late frame).
    event(a, { kind: "choose", widget: id, element: "choice", value: "yes", rev: first });
    await until("the note", () => last(a)?.state === "error");
    expect(last(a)!.text).toBe(STALE_REFUSED);
    expect(env.serving.hub.has(id)).toBe(true);
    const now = (
      a.messages.filter((m) => m.t === "define" && m.id === id).at(-1) as { rev: number }
    ).rev;
    event(a, { kind: "choose", widget: id, element: "choice", value: "no", rev: now });
    expect(await outcome).toMatchObject({ kind: "chosen", value: "no", rev: now });
  });
});

describe("the follow-up and a double press in the same moment (gap 4)", () => {
  for (const first of ["the other", "the owner"] as const)
    test(`only the owner streams (${first} first)`, async () => {
      const env = start();
      const a = await connect(env, deskKey, "desk");
      const b = await connect(env, sideKey, "side");
      event(a, { kind: "listen-start" });
      event(a, { kind: "listen-end", text: "ask me something" });
      await until("the reply that awaits", () => last(a)?.state === "reply" && !!last(a)!.awaits);
      env.clock.advance(replyAwaitsMs("Which one?"));
      await until("listening", () => last(a)?.state === "listening");
      expect(last(a)).toMatchObject({ mine: true });
      expect(talks(b)).toEqual([]);
      env.hear.text = "the blue one";
      // The owner's device follows the hub's listening; the other device's double press lands
      // in the same moment. Both stream.
      if (first === "the other") {
        listen(b);
        listen(a);
      } else {
        listen(a);
        listen(b);
      }
      await until("stop busy", () => stops(b).length === 1);
      await Bun.sleep(50);
      expect(stops(a)).toEqual([]);
      event(a, { kind: "listen-end" });
      await until("the answer", () => env.brain().sent.length === 2);
      expect(said(env)).toEqual(["ask me something", "the blue one"]);
      expect(env.lines.filter((l) => /voice: device side .* listens/.test(l))).toEqual([]);
    });
});

describe("a reconnect shows the truth (gap 5)", () => {
  test("a device that comes back mid-exchange gets the talk state in welcome, with whose it is", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "slow please" });
    await until("the reply", () => last(a)?.state === "reply");
    await a.close();
    await b.close();
    const a2 = await connect(env, deskKey, "desk");
    const b2 = await connect(env, sideKey, "side");
    expect(a2.messages[0]).toMatchObject({
      t: "welcome",
      talk: { state: "reply", text: "On it.", mine: true },
    });
    expect(b2.messages[0]).toMatchObject({ t: "welcome", talk: { state: "idle", mine: false } });
    await until("standalone talk on both links", () => !!last(a2) && !!last(b2));
    expect(JSON.stringify(b2.messages)).not.toContain("On it.");
    expect(talks(b2).map((t) => t.state)).toEqual(["idle"]);
    // Again on its own after the full state, for firmware that does not read it in welcome.
    expect(last(a2)).toMatchObject({ state: "reply", mine: true });
  });

  test("after a hub restart mid-exchange the welcome says idle: no stale bubble", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "slow please" });
    await until("the reply", () => last(a)?.state === "reply");
    const before = last(a)!.rev!;
    await env.serving.stop();
    await a.untilClosed();
    const again = start(env.dir);
    const a2 = await connect(again, deskKey, "desk");
    const welcome = a2.messages[0] as Extract<HubMessage, { t: "welcome" }>;
    expect(welcome.talk).toMatchObject({ t: "talk", state: "idle", mine: false });
    expect(welcome.talk!.rev).not.toBe(before);
    expect(talks(a2)).toEqual([]);
    // A late answer from before the restart names a revision this hub never showed: nothing.
    event(a2, { kind: "talk", answer: "dismiss", rev: before });
    await Bun.sleep(30);
    expect(again.serving.hub.talkState().state).toBe("idle");
  });
});

describe("who owns what the brain says by itself", () => {
  test("the device that spoke last within a while; its listening follow-up opens no microphone by itself", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    event(b, { kind: "listen-start" });
    event(b, { kind: "listen-end", text: "hello" });
    await until("the reply", () => last(b)?.state === "reply");
    env.clock.advance(10_000);
    await until("idle", () => last(b)?.state === "idle");
    expect(env.serving.talk.speakUp("Your timer is up. Another?", false).isError).toBeFalsy();
    await until("the bubble", () => last(a)?.state === "reply" && last(b)?.state === "reply");
    expect(last(b)).toMatchObject({ mine: true });
    expect(last(a)).toMatchObject({ mine: false });
    env.clock.advance(replyAwaitsMs("Your timer is up. Another?"));
    await until("listening", () => last(b)?.state === "listening");
    // The brain asked by itself: nobody pressed for this, so nobody's microphone opens by itself
    // (mine is false everywhere); the person presses to answer, and that device takes it.
    expect(last(b)).toMatchObject({ mine: false });
    expect(last(a)).toMatchObject({ mine: false });
    event(b, { kind: "listen-start" });
    await until("its", () => last(b)?.mine === true && last(a)?.state === "idle");
    expect(last(a)).toMatchObject({ mine: false });
  });

  test("the user's own exchange keeps its listening follow-up on the device that spoke", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    event(b, { kind: "listen-start" });
    event(b, { kind: "listen-end", text: "hello" });
    await until("the reply", () => last(b)?.state === "reply");
    env.clock.advance(10_000);
    await until("idle", () => last(b)?.state === "idle");
    // The user's own exchange: its follow-up listening is the device's that spoke.
    event(b, { kind: "listen-start" });
    event(b, { kind: "listen-end", text: "ask me something" });
    await until("the question", () => last(b)?.state === "reply" && last(b)?.text === "Which one?");
    env.clock.advance(replyAwaitsMs("Which one?"));
    await until("listening", () => last(b)?.state === "listening");
    expect(last(b)).toMatchObject({ mine: true });
    expect(talks(a)).toEqual([]);
  });

  test("else the first trusted board (not a simulator, not one set to untrusted)", async () => {
    const env = start();
    const sim = await connect(env, sideKey, "lab-sim", "lab-0.1");
    const a = await connect(env, deskKey, "desk");
    event(sim, { kind: "listen-start" });
    event(sim, { kind: "listen-end", text: "hello" });
    await until("the reply", () => last(sim)?.state === "reply");
    env.clock.advance(OWNER_RECENT_MS + 1000);
    await until("idle", () => last(sim)?.state === "idle");
    env.serving.talk.speakUp("Lunch is ready.", true);
    await until("the bubble", () => last(a)?.state === "reply");
    expect(last(a)).toMatchObject({ mine: true });
    expect(last(sim)).toMatchObject({ mine: false });
  });

  test("else nobody: shown everywhere, no microphone opens by itself, the first device to answer takes it", async () => {
    const env = start();
    env.devices.trust("desk", false);
    const a = await connect(env, deskKey, "desk");
    const sim = await connect(env, sideKey, "lab-sim", "lab-0.1");
    env.serving.talk.speakUp("Shall I water the plants?", false);
    await until("the bubble", () => last(a)?.state === "reply" && last(sim)?.state === "reply");
    expect(last(a)).toMatchObject({ mine: false });
    expect(last(sim)).toMatchObject({ mine: false });
    env.clock.advance(replyAwaitsMs("Shall I water the plants?"));
    await until("listening", () => last(a)?.state === "listening");
    expect(last(a)).toMatchObject({ mine: false });
    expect(last(sim)).toMatchObject({ mine: false });
    // The simulator answers first: it takes the exchange; the board's listen is refused.
    event(sim, { kind: "listen-start" });
    await until("its", () => last(sim)?.mine === true);
    listen(a, 3);
    await until("stop busy", () => stops(a).length === 1);
    event(sim, { kind: "listen-end", text: "yes please" });
    await until("the answer", () => sentences(env.brain()).includes("yes please"));
  });
});

describe("compatibility: firmware that sends no revision and ignores mine", () => {
  test("talks, answers the hub's own questions and dismisses as before", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    // Its double press, its sentence, a question of the brain's: Yes with only the id.
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "approve that" });
    await until("the question", () => last(a)?.state === "approval");
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    event(a, { kind: "talk", answer: "yes", approval: last(a)!.approval });
    await until("the reply", () => last(a)?.state === "reply");
    expect(env.brain().approvals).toMatchObject([{ allowed: true }]);
    env.clock.advance(10_000);
    // A dismiss without a revision on its own running turn cancels it, as before.
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "wait a bit" });
    await until("thinking", () => last(a)?.state === "thinking");
    event(a, { kind: "talk", answer: "dismiss" });
    await until("idle", () => last(a)?.state === "idle");
    expect(env.lines.some((l) => /dismissed by device desk .*the turn is cancelled/.test(l))).toBe(
      true,
    );
  });
});

/** A phone enrolled on this hub (kind `phone`), linked in the owner role over the real link. */
async function phone(env: Env, name = "pixel") {
  const k = deviceKey();
  env.devices.enrol(name, k.key, { device: "phone", profile: "phone", firmware: "app-test" });
  const link = new OwnerLink({
    url: linkUrl(`http://127.0.0.1:${env.serving.port}`),
    link: linkSync,
    identity: { key: fromBase64url(k.key)!, sign: async (p) => k.sign(p) },
    pin: { hubId: env.serving.hub.hubId, key: env.serving.linkKey.public, name: "hub" },
    app: "openshrimp-app/test",
    backoff: [50],
    requestTimeoutMs: 15_000,
  });
  link.start();
  cleanups.push(() => link.stop());
  await until("the phone's link", () => link.state.get().kind === "connected");
  const asks = link.topic<AskItem[]>("asks");
  cleanups.push(asks.subscribe(() => {}));
  return { link, asks };
}

/** Wait for the phone's asks topic (pushed on the hub's tick, which runs on the manual clock). */
async function phoneSees(
  env: Env,
  p: Awaited<ReturnType<typeof phone>>,
  ok: (a: AskItem[]) => boolean,
) {
  const end = Date.now() + 4000;
  while (!ok(p.asks.get() ?? [])) {
    if (Date.now() > end) throw new Error("timed out waiting for the phone's asks");
    env.clock.advance(OWNER_TICK_MS);
    await Bun.sleep(5);
  }
}

/** A request's refusal code (or "ok"). */
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof OwnerRequestError) return e.code;
    throw e;
  }
}

describe("the phone and the exchange (#161 × #163)", () => {
  test("the phone answers an outside ask by its id and revision: without one never, a stale one is refused; the board keeps the exchange", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const p = await phone(env);
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "wait for it" });
    await until("thinking", () => last(a)?.state === "thinking");
    expect(last(a)).toMatchObject({ mine: true });
    let answer: OutsideAnswer | null = null;
    void env.serving.talk
      .askOutside({ tool: "mail/send", question: "Send the mail?" })
      .then((r) => (answer = r));
    await until("the question", () => last(a)?.state === "approval");
    await phoneSees(env, p, (l) => l.some((x) => x.source === "talk"));
    const ask = p.asks.get()!.find((x) => x.source === "talk")!;
    // The phone sees what the board shows, at the same revision.
    expect(ask.rev).toBe(last(a)!.rev!);
    // No revision (an app from before talk ownership): never a Yes to an outside action.
    expect(await refusal(p.link.request("answer", { ask: ask.id, value: "yes" }))).toBe("refused");
    // A stale revision: refused, the question stays.
    expect(
      await refusal(
        p.link.request("answer", {
          ask: ask.id,
          value: "yes",
          rev: (ask.rev! + 0x8000_0000) % 0x1_0000_0000,
        }),
      ),
    ).toBe("conflict");
    expect(answer).toBeNull();
    expect(env.serving.hub.talkState().state).toBe("approval");
    // Named: it counts, by the phone.
    expect(await p.link.request("answer", { ask: ask.id, value: "yes", rev: ask.rev! })).toEqual({
      counted: true,
    });
    await until("the answer", () => answer !== null);
    expect(answer).toMatchObject({ yes: true, by: 'phone "pixel"' });
    // The phone answered but owns nothing: the turn goes on, and the exchange is still the
    // board's (its microphone): the talk state after the answer says so.
    await until("the turn goes on", () => last(a)?.state === "thinking");
    expect(last(a)).toMatchObject({ mine: true });
    expect(env.serving.hub.talkOwnerNow()).not.toBeNull();
    expect(env.lines.some((l) => /phone pixel.*not the owner|device undefined/.test(l))).toBe(
      false,
    );
  });

  test("a phone is never the owner of what the brain says by itself: with no board, nobody owns it", async () => {
    const env = start();
    const p = await phone(env);
    // The phone answers the brain's own question: it counts, and it speaks for nobody's microphone.
    const sim = await connect(env, sideKey, "lab-sim", "lab-0.1");
    event(sim, { kind: "listen-start" });
    event(sim, { kind: "listen-end", text: "approve it" });
    await until("the question", () => last(sim)?.state === "approval");
    await phoneSees(env, p, (l) => l.some((x) => x.source === "talk"));
    const ask = p.asks.get()!.find((x) => x.source === "talk")!;
    expect(await p.link.request("answer", { ask: ask.id, value: "yes", rev: ask.rev! })).toEqual({
      counted: true,
    });
    await until("the reply", () => last(sim)?.state === "reply");
    sim.close();
    env.clock.advance(OWNER_RECENT_MS + 1000);
    expect(env.serving.hub.firstTrustedBoard()).toBeNull();
    env.serving.talk.speakUp("Shall I water the plants?", false);
    await until("the ask on the phone", () => env.serving.hub.talkState().state === "reply");
    expect(env.serving.hub.talkOwnerNow()).toBeNull();
  });
});

/** A paired device's fingerprint, as the hub's log shows it. */
function fp(env: Env, name: string): string {
  return env.devices.list().find((d) => d.name === name)!.fingerprint;
}

describe("the next sentence (#171) with ownership (#163), the brain's own listening (#172) and the phone", () => {
  test("the brain asks by itself: its listening is nobody's; the first press takes it; that device's next sentence waits for the turn, the other's is refused", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const b = await connect(env, sideKey, "side");
    env.serving.talk.speakUp("Shall I water the plants?", false);
    await until("the bubble", () => last(a)?.state === "reply" && last(b)?.state === "reply");
    env.clock.advance(replyAwaitsMs("Shall I water the plants?"));
    await until(
      "listening",
      () => last(a)?.state === "listening" && last(b)?.state === "listening",
    );
    // Nobody pressed: no microphone opens by itself, on either device.
    expect(last(a)).toMatchObject({ mine: false });
    expect(last(b)).toMatchObject({ mine: false });
    // The side shrimp answers: it takes the exchange, and its answer starts a turn that replies
    // first and works on.
    event(b, { kind: "listen-start" });
    await until("its", () => last(b)?.mine === true);
    event(b, { kind: "listen-end", text: "brief yes please" });
    await until("the reply", () => last(b)?.state === "reply" && last(b)?.text === "On it.");
    await until("shared bubble cleared", () => last(a)?.state === "idle");
    expect(talks(a).map((m) => m.state)).toEqual(["reply", "listening", "idle"]);
    // Its next sentence while the work runs: it waits (not refused).
    event(b, { kind: "say", text: "and the roses" });
    await until("the sentence waits", () =>
      env.lines.some((l) => l.includes("waits for the turn before it to end")),
    );
    // The desk's sentence now: the side's exchange, so a calm refusal, never queued.
    event(a, { kind: "say", text: "from the desk" });
    await until("the desk's note", () => last(a)?.text === BUBBLES.elsewhere);
    await until("the waiting one went", () => env.brain().sent.length === 2, 4000);
    expect(said(env)).toEqual(["brief yes please", "and the roses"]);
    await until("its reply", () => last(b)?.text === "Heard: and the roses.");
    expect(last(b)).toMatchObject({ mine: true });
    expect(env.brain().sent.some((t) => t.includes("from the desk"))).toBe(false);
  });

  test("with a phone: the old turn asks while the owner's next sentence waits; the phone answers it by revision; the sentence goes after it, the board keeps the exchange", async () => {
    const env = start();
    const a = await connect(env, deskKey, "desk");
    const p = await phone(env);
    event(a, { kind: "listen-start" });
    event(a, { kind: "listen-end", text: "later then" });
    await until("the reply", () => last(a)?.state === "reply" && last(a)?.text === "On it.");
    event(a, { kind: "say", text: "and the lights" });
    await until("the sentence waits", () =>
      env.lines.some((l) => l.includes("waits for the turn before it to end")),
    );
    // The turn before it asks to run a tool: the question shows (on the board, on the phone).
    await until("the question", () => last(a)?.state === "approval", 4000);
    expect(last(a)).toMatchObject({ mine: true });
    await phoneSees(env, p, (l) => l.some((x) => x.source === "talk" && !x.answered));
    const ask = p.asks.get()!.find((x) => x.source === "talk" && !x.answered)!;
    expect(ask.rev).toBe(last(a)!.rev!);
    expect(ask.headline).toBe((last(a) as { headline?: string }).headline!);
    expect(await p.link.request("answer", { ask: ask.id, value: "yes", rev: ask.rev! })).toEqual({
      counted: true,
    });
    await until("the approval", () => env.brain().approvals.length === 1);
    expect(env.brain().approvals[0]).toMatchObject({ tool: "frobnicate", allowed: true });
    // The turn ends; the waiting sentence goes as the next turn, still the board's exchange.
    await until("the waiting one went", () => env.brain().sent.length === 2, 4000);
    expect(said(env)).toEqual(["later then", "and the lights"]);
    await until("its reply", () => last(a)?.text === "Heard: and the lights.");
    expect(last(a)).toMatchObject({ mine: true });
  });
});
