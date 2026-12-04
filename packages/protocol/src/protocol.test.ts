import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import { generatedFiles } from "./json-schema.ts";
import {
  encode,
  parseDeviceMessage,
  parseHubMessage,
  PROTOCOL_VERSION,
  type DeviceMessage,
  type HubMessage,
} from "./messages.ts";

const hello: DeviceMessage = {
  t: "hello",
  v: PROTOCOL_VERSION,
  device: "sim-1",
  profile: "square-240",
  catalog: SCHEMA_VERSION,
  touch: true,
  audio: false,
  buttons: 3,
  firmware: "lab-0.0.0",
};

const deviceMessages: DeviceMessage[] = [
  hello,
  { ...hello, elements: ["Label", "Value", "Bar"] } as DeviceMessage,
  { t: "event", kind: "button", button: "middle", press: "long" },
  { t: "event", n: 7, kind: "choose", widget: "w-1", element: "choice", value: "yes" },
  { t: "event", kind: "toggle", widget: "w-1", element: "lamp", value: true },
  { t: "event", kind: "dismiss", widget: "w-1" },
];

const hubMessages: HubMessage[] = [
  { t: "welcome", v: PROTOCOL_VERSION, hub: "0.0.0", now: 1_780_000_000_000 },
  {
    t: "define",
    id: "agent-1",
    rev: 0,
    status: "working",
    elements: [
      { key: "state", type: "Value", props: { text: "Working" } },
      { key: "name", type: "Label", props: { text: "fix-auth" } },
      { key: "shrimp", type: "Shrimp", props: { state: "working" } },
      {
        key: "detail",
        type: "Detail",
        props: { text: ["npm test", { $elapsed: "2026-12-04T09:12:30Z" }] },
      },
      {
        key: "bar",
        type: "Bar",
        props: { value: { $progress: "2026-12-04T09:00:00Z", to: "2026-12-04T09:20:00Z" } },
      },
    ],
  },
  { t: "patch", id: "agent-1", rev: 0, set: { detail: { text: ["Edit", "3m"] } } },
  {
    t: "scene",
    scene: {
      profile: "square-240",
      layout: "focus",
      panes: [{ widget: "agent-1", size: "full", length: 240, surface: "grey" }],
    },
  },
  { t: "forget", id: "agent-1" },
  { t: "ack", n: 7 },
  { t: "error", code: "version", message: "speak version 1", fatal: true },
];

describe("round trips", () => {
  for (const m of deviceMessages)
    test(`device ${m.t}${m.t === "event" ? ` ${m.kind}` : ""}`, () => {
      const r = parseDeviceMessage(encode(m));
      expect(r).toEqual({ ok: true, message: m });
    });
  for (const m of hubMessages)
    test(`hub ${m.t}`, () => {
      const r = parseHubMessage(encode(m));
      expect(r).toEqual({ ok: true, message: m });
    });
});

describe("rejects", () => {
  const bad = (text: string) => {
    const r = parseDeviceMessage(text);
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.error;
  };
  test("not JSON", () => expect(bad("{")).toBe("not JSON"));
  test("unknown tag", () => {
    bad(`{"t":"hi"}`);
  });
  test("extra fields (strict, so typos show)", () => {
    bad(encode({ ...hello, colour: 1 } as never));
  });
  test("a device id with spaces", () => {
    bad(encode({ ...hello, device: "my desk" }));
  });
  test("an event with the wrong value type", () => {
    bad(`{"t":"event","kind":"toggle","widget":"w","element":"t","value":"on"}`);
  });
  test("a define with a $state binding left in it", () => {
    const r = parseHubMessage(
      encode({
        t: "define",
        id: "w",
        rev: 1,
        status: "calm",
        elements: [{ key: "v", type: "Value", props: { text: { $state: "/x" } } }],
      } as never),
    );
    expect(r.ok).toBe(false);
  });
  test("a scene that breaks the scene rules", () => {
    const r = parseHubMessage(
      encode({ t: "scene", scene: { profile: "square-240", layout: "focus", panes: [] } }),
    );
    expect(r.ok).toBe(true);
    const two = parseHubMessage(
      encode({
        t: "scene",
        scene: {
          profile: "square-240",
          layout: "focus",
          panes: [
            { widget: "a", size: "full", length: 240, surface: "black" },
            { widget: "b", size: "full", length: 240, surface: "black" },
          ],
        },
      }),
    );
    expect(two.ok).toBe(false);
  });
});

describe("generated JSON Schemas", () => {
  test("are current (run `bun run generate` in packages/protocol)", () => {
    for (const [name, content] of Object.entries(generatedFiles()))
      expect(readFileSync(new URL(`../generated/${name}`, import.meta.url), "utf8")).toBe(content);
  });
  test("tag every message, so a firmware can switch on `t` (and an event on `kind`)", () => {
    type Node = {
      oneOf?: Node[];
      anyOf?: Node[];
      properties?: Record<string, { const?: unknown }>;
    };
    const leaves = (n: Node): Node[] =>
      (n.oneOf ?? n.anyOf) ? (n.oneOf ?? n.anyOf)!.flatMap(leaves) : [n];
    for (const name of ["device-message.schema.json", "hub-message.schema.json"]) {
      const all = leaves(JSON.parse(generatedFiles()[name]!) as Node);
      expect(all.length).toBeGreaterThan(1);
      for (const leaf of all) expect(typeof leaf.properties?.t?.const).toBe("string");
    }
  });
});
