import {
  encode,
  parseHubMessage,
  PROTOCOL_VERSION,
  type DeviceMessage,
  type HubMessage,
} from "@openshrimp/protocol";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import type { Clock, DeviceHandle, Hub } from "./hub.ts";

/** Helpers shared by the hub's tests. */

/** A clock the test moves by hand; timers fire in order as it advances. */
export class ManualClock implements Clock {
  private timers: { at: number; seq: number; fn: () => void }[] = [];
  private seq = 0;
  constructor(public t = Date.UTC(2026, 11, 4, 9, 0)) {}
  now = () => this.t;
  later = (ms: number, fn: () => void) => {
    const timer = { at: this.t + ms, seq: this.seq++, fn };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((x) => x !== timer);
    };
  };
  /** When the next timer fires, if any. */
  nextTimer(): number | undefined {
    return this.timers.length ? Math.min(...this.timers.map((x) => x.at)) : undefined;
  }
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const next = this.timers
        .filter((x) => x.at <= end)
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!next) break;
      this.timers = this.timers.filter((x) => x !== next);
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
}

export const hello = (extra: Partial<DeviceMessage & { t: "hello" }> = {}): DeviceMessage => ({
  t: "hello",
  v: PROTOCOL_VERSION,
  device: "test-device",
  profile: "square-240",
  catalog: SCHEMA_VERSION,
  touch: true,
  audio: false,
  buttons: 3,
  firmware: "test",
  ...extra,
});

/** A device on an in-memory link: every message the hub sends is parsed and kept. */
export class FakeDevice {
  received: HubMessage[] = [];
  closed: { code: number; reason: string } | null = null;
  handle: DeviceHandle;
  constructor(hub: Hub) {
    this.handle = hub.connect({
      send: (text) => {
        const r = parseHubMessage(text);
        if (!r.ok) throw new Error(`hub sent an invalid message: ${r.error}\n${text}`);
        this.received.push(r.message);
      },
      close: (code, reason) => {
        this.closed = { code, reason };
      },
      remote: "test",
    });
  }
  send(m: DeviceMessage) {
    this.handle.receive(encode(m));
  }
  /** Messages since the last call. */
  take(): HubMessage[] {
    return this.received.splice(0);
  }
  of<T extends HubMessage["t"]>(t: T): Extract<HubMessage, { t: T }>[] {
    return this.received.filter((m) => m.t === t) as Extract<HubMessage, { t: T }>[];
  }
}

/** The widget of the README / R3Ladder agent column. */
export const agentSpec = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: SCHEMA_VERSION,
  root: "widget",
  elements: {
    widget: {
      type: "Widget",
      props: { status: "working" },
      children: ["state", "name", "shrimp", "detail"],
    },
    state: { type: "Value", props: { text: "Working" } },
    name: { type: "Label", props: { text: "fix-auth" } },
    shrimp: { type: "Shrimp", props: { state: "working" } },
    detail: {
      type: "Detail",
      props: { text: ["npm test", { $elapsed: "2026-12-04T09:00:00Z" }] },
    },
  },
  ...extra,
});

/** A widget with a `$state`-bound value. */
export const cpuSpec = (cpu = 10) => ({
  schemaVersion: SCHEMA_VERSION,
  root: "widget",
  elements: {
    widget: { type: "Widget", props: { status: "calm" }, children: ["value", "label"] },
    value: { type: "Value", props: { text: { $state: "/cpu" } } },
    label: { type: "Label", props: { text: "CPU" } },
  },
  state: { cpu },
});
