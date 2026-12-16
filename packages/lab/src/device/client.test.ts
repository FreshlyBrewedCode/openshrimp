import { describe, expect, test } from "bun:test";
import {
  encode,
  parseDeviceMessage,
  PLAIN_PROTOCOL_VERSION,
  type HubMessage,
} from "@openshrimp/protocol";
import { DeviceClient, type Socket } from "./client.ts";
import { agentDefine, focusScene } from "./fixtures.ts";

class FakeSocket implements Socket {
  sent: string[] = [];
  closedByClient = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send = (t: string) => void this.sent.push(t);
  close = () => void (this.closedByClient = true);
  /** The messages the client sent, parsed. */
  get messages() {
    return this.sent.map((t) => {
      const r = parseDeviceMessage(t);
      if (!r.ok) throw new Error(r.error);
      return r.message;
    });
  }
  open() {
    this.onopen?.();
  }
  hub(m: HubMessage) {
    this.onmessage?.({ data: encode(m) });
  }
  drop() {
    this.onclose?.();
  }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number; id: number }[] = [];
  let id = 0;
  let t = 1_000_000;
  const client = new DeviceClient({
    url: "ws://hub.test/device",
    device: "lab-test",
    open: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    clock: () => t,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms, id: ++id });
      return id;
    },
    clearTimer: (x) => void timers.splice(0, timers.length, ...timers.filter((y) => y.id !== x)),
  });
  const fire = () => timers.shift()!.fn();
  return { client, sockets, timers, fire, at: (ms: number) => (t = ms) };
}

const welcome = (now = 2_000_000): HubMessage => ({
  t: "welcome",
  v: PLAIN_PROTOCOL_VERSION,
  hub: "9.9.9",
  now,
});

describe("DeviceClient", () => {
  test("says hello as the square-240 simulator, then follows the hub", () => {
    const { client, sockets } = setup();
    client.start();
    sockets[0]!.open();
    expect(sockets[0]!.messages).toEqual([
      {
        t: "hello",
        v: PLAIN_PROTOCOL_VERSION,
        device: "lab-test",
        profile: "square-240",
        catalog: 2,
        touch: true,
        audio: false,
        buttons: 3,
        firmware: "lab-sim",
      },
    ]);
    sockets[0]!.hub(welcome());
    sockets[0]!.hub(agentDefine("a"));
    sockets[0]!.hub({ t: "scene", scene: focusScene("a") });
    const s = client.getState();
    expect(s.link).toBe("connected");
    expect(Object.keys(s.widgets)).toEqual(["a"]);
    expect(s.scene.panes[0]!.widget).toBe("a");
    expect(client.now()).toBe(2_000_000);
  });

  test("notifies subscribers on change and not after unsubscribing; ignores junk frames", () => {
    const { client, sockets } = setup();
    let n = 0;
    const off = client.subscribe(() => n++);
    client.start();
    const before = n;
    sockets[0]!.onmessage?.({ data: "not json" });
    sockets[0]!.onmessage?.({ data: new ArrayBuffer(2) });
    expect(n).toBe(before);
    sockets[0]!.hub(welcome());
    expect(n).toBeGreaterThan(before);
    off();
    const after = n;
    sockets[0]!.hub(agentDefine("a"));
    expect(n).toBe(after);
  });

  test("events go out numbered; an ack settles them; one pressed while connecting waits for welcome", () => {
    const { client, sockets } = setup();
    client.start();
    sockets[0]!.open();
    client.press("top", "short");
    expect(sockets[0]!.messages).toHaveLength(1); // only the hello
    sockets[0]!.hub(welcome());
    client.choose("ask1", "choice", "yes");
    client.toggle("t1", "switch", true);
    client.dismiss("n1");
    const events = sockets[0]!.messages.slice(1);
    expect(events.map((e) => (e as { kind: string }).kind)).toEqual([
      "button",
      "choose",
      "toggle",
      "dismiss",
    ]);
    const ns = events.map((e) => (e as { n: number }).n);
    expect(ns.map((n) => n - ns[0]!)).toEqual([0, 1, 2, 3]);
    sockets[0]!.hub({ t: "ack", n: ns[1]! });
    expect(client.getState().pending.map((p) => p.event.n)).toEqual([ns[0]!, ns[2]!, ns[3]!]);
  });

  test("Clear (#255) goes to a hub whose scene carries clearable, never to an older one", () => {
    const { client, sockets } = setup();
    client.start();
    sockets[0]!.open();
    sockets[0]!.hub(welcome());
    const scene = {
      profile: "square-240" as const,
      layout: "focus" as const,
      panes: [{ widget: "a", size: "full" as const, length: 240, surface: "grey" as const }],
    };
    sockets[0]!.hub({ t: "scene", scene });
    client.clear();
    expect(sockets[0]!.messages.slice(1)).toEqual([]);
    sockets[0]!.hub({ t: "scene", scene: { ...scene, clearable: 1 } });
    client.clear();
    expect(sockets[0]!.messages.slice(1)).toMatchObject([{ t: "event", kind: "clear" }]);
  });

  test("a dropped link reconnects with growing waits, reset by a welcome", () => {
    const { client, sockets, timers, fire } = setup();
    client.start();
    sockets[0]!.drop();
    expect(client.getState().link).toBe("unreachable");
    expect(timers.map((t) => t.ms)).toEqual([500]);
    fire();
    sockets[1]!.drop();
    expect(timers.map((t) => t.ms)).toEqual([1000]);
    fire();
    sockets[2]!.drop();
    fire();
    sockets[3]!.drop();
    fire();
    sockets[4]!.drop();
    expect(timers.map((t) => t.ms)).toEqual([4000]); // the last wait repeats
    fire();
    sockets[5]!.open();
    sockets[5]!.hub(welcome());
    expect(client.getState().link).toBe("connected");
    sockets[5]!.drop();
    expect(client.getState().link).toBe("reconnecting");
    expect(timers.map((t) => t.ms)).toEqual([500]);
  });

  test("after a reconnect the hub's full state replaces the old, and fresh unacked events repeat", () => {
    const { client, sockets, fire, at } = setup();
    client.start();
    sockets[0]!.open();
    sockets[0]!.hub(welcome());
    sockets[0]!.hub(agentDefine("a"));
    at(1_000_000);
    client.press("bottom", "long");
    const first = sockets[0]!.messages.at(-1)!;
    sockets[0]!.drop();
    expect(Object.keys(client.getState().widgets)).toEqual(["a"]); // still drawn while away
    at(1_002_000);
    fire();
    sockets[1]!.open();
    sockets[1]!.hub(welcome());
    expect(Object.keys(client.getState().widgets)).toEqual([]);
    expect(sockets[1]!.messages.map((m) => m.t)).toEqual(["hello", "event"]);
    expect(sockets[1]!.messages[1]).toEqual(first);
  });

  test("a fatal error is final: no retries", () => {
    const { client, sockets, timers } = setup();
    client.start();
    sockets[0]!.open();
    sockets[0]!.hub({ t: "error", code: "version", message: "no", fatal: true });
    sockets[0]!.drop();
    expect(client.getState().link).toBe("refused");
    expect(timers).toEqual([]);
  });

  test("stop closes the socket, cancels the retry and can start again", () => {
    const { client, sockets, timers } = setup();
    client.start();
    sockets[0]!.drop();
    expect(timers).toHaveLength(1);
    client.stop();
    expect(timers).toEqual([]);
    client.start();
    expect(sockets).toHaveLength(2);
    client.stop();
    expect(sockets[1]!.closedByClient).toBe(true);
    sockets[1]!.drop(); // late close after stop: nothing happens
    expect(timers).toEqual([]);
  });
});
