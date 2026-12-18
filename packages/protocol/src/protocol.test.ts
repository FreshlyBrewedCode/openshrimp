import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { generatedFiles } from "./json-schema.ts";
import {
  encode,
  parseDeviceMessage,
  parseHubIntro,
  parseHubMessage,
  PROTOCOL_VERSION,
  type DeviceMessage,
  type HubMessage,
} from "./messages.ts";
import {
  formatFingerprint,
  fromBase64url,
  PAIRING_CONTEXT,
  SIGN_IN_PAYLOAD_BYTES,
  signInPayload,
  toBase64url,
} from "./sign-in.ts";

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
  { ...hello, rowEdits: true },
  { t: "event", kind: "set-row", n: 0, offer: "a".repeat(32), row: 7, done: false },
  { ...hello, elements: ["Label", "Value", "Bar"] } as DeviceMessage,
  {
    ...hello,
    key: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
    sig: "CGvpo81dsS4kCY2e42BeuW7FF1PXkeZ0cse7CCNvXn6PKHgPvZ4HPVg6kBW5IdivVCJgGyiGOk4puDpezW1KDQ",
  } as DeviceMessage,
  { t: "event", kind: "button", button: "middle", press: "long" },
  { t: "event", n: 7, kind: "choose", widget: "w-1", element: "choice", value: "yes" },
  { t: "event", kind: "toggle", widget: "w-1", element: "lamp", value: true },
  { t: "event", kind: "dismiss", widget: "w-1" },
  { t: "event", kind: "tap", widget: "w-1" },
  { t: "event", n: 11, kind: "clear" },
  { t: "event", n: 8, kind: "say", text: "Remind me to call the dentist at five" },
  { t: "event", kind: "talk", answer: "yes", approval: "ap-1" },
  { t: "event", kind: "talk", answer: "dismiss" },
  { t: "event", n: 9, kind: "listen-start" },
  { t: "event", kind: "listen-start", format: "ima-adpcm", rate: 16000 },
  { t: "event", kind: "listen-start", format: "pcm16" },
  { t: "event", n: 10, kind: "listen-end" },
  { t: "event", kind: "listen-end", text: "Set a pasta timer for twelve minutes" },
];

const hubMessages: HubMessage[] = [
  {
    t: "challenge",
    v: PROTOCOL_VERSION,
    hubId: "oKGio6SlpqeoqaqrrK2urw",
    nonce: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
  },
  { t: "welcome", v: PROTOCOL_VERSION, hub: "0.0.0", now: 1_780_000_000_000 },
  {
    t: "define",
    id: "agent-1",
    rev: 0,
    status: "working",
    kind: "agent",
    since: { $elapsed: "2026-12-04T09:12:30Z" },
    elements: [
      { key: "state", type: "Headline", props: { text: "Fixing the login redirect" } },
      { key: "name", type: "Label", props: { text: "fix-auth" } },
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
  {
    t: "scene",
    scene: {
      profile: "square-240",
      layout: "focus",
      panes: [{ widget: "agent-1", size: "full", length: 240, surface: "grey" }],
      clearable: 1,
    },
  },
  { t: "forget", id: "agent-1" },
  { t: "ack", n: 7 },
  { t: "ack", n: 0, rowResult: "unavailable" },
  { t: "talk", state: "idle" },
  { t: "talk", state: "thinking" },
  { t: "talk", state: "reply", text: "For how long?", awaits: true },
  {
    t: "talk",
    state: "approval",
    text: "Create a new app?",
    approval: "ap-1",
    no: "No",
    yes: "Yes",
  },
  { t: "stop", reason: "cap" },
  { t: "stop", reason: "refused" },
  { t: "error", code: "version", message: "speak version 1", fatal: true },
  { t: "error", code: "not-paired", message: "not paired: key 21fe-31df-a154", fatal: true },
];

test("the ShrimpOS checklist fixture follows the device protocol", () => {
  const { intro, press, ...messages } = JSON.parse(
    readFileSync(new URL("../checklist.json", import.meta.url), "utf8"),
  );
  expect(parseHubIntro(JSON.stringify(intro)).ok).toBe(true);
  expect(parseDeviceMessage(JSON.stringify(press)).ok).toBe(true);
  for (const message of Object.values(messages))
    expect(parseHubMessage(JSON.stringify(message)).ok).toBe(true);
});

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
  test("a listen-start with an unknown format or rate", () => {
    bad(`{"t":"event","kind":"listen-start","format":"opus"}`);
    bad(`{"t":"event","kind":"listen-start","format":"pcm16","rate":8000}`);
  });
  test("a device id with spaces", () => {
    bad(encode({ ...hello, device: "my desk" }));
  });
  test("a key that is not 32 bytes of base64url", () => {
    bad(encode({ ...hello, key: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHUR" } as never));
    bad(encode({ ...hello, key: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo=" } as never));
    bad(encode({ ...hello, key: "11qYAYKxCrfVS+7TyWQHOg7hcvPapiMlrwIaaPcHURo" } as never));
    // The last character carries stray bits: not canonical, refused.
    bad(encode({ ...hello, key: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURp" } as never));
  });
  test("a sentence that is empty or too long, a talk answer that is not one", () => {
    bad(`{"t":"event","kind":"say","text":""}`);
    bad(`{"t":"event","kind":"listen-end","text":""}`);
    bad(encode({ t: "event", kind: "listen-end", text: "x".repeat(501) } as never));
    bad(encode({ t: "event", kind: "say", text: "x".repeat(501) } as never));
    bad(`{"t":"event","kind":"talk","answer":"maybe"}`);
  });
  test("a talk text over the limit, a talk state that is not one", () => {
    expect(
      parseHubMessage(encode({ t: "talk", state: "reply", text: "x".repeat(141) } as never)).ok,
    ).toBe(false);
    expect(parseHubMessage(`{"t":"talk","state":"singing"}`).ok).toBe(false);
  });
  test("an event with the wrong value type", () => {
    bad(`{"t":"event","kind":"toggle","widget":"w","element":"t","value":"on"}`);
  });
  test("a row press names just an offer, index and explicit value, with no private diagnostics", () => {
    const press = { t: "event", kind: "set-row", n: 4, offer: "e".repeat(32), row: 0, done: true };
    for (const change of [
      { offer: undefined },
      { offer: "x".repeat(32) },
      { n: undefined },
      { row: -1 },
      { row: 8 },
      { row: 1.5 },
      { done: undefined },
      { done: 1 },
      { widget: "private" },
      { rowId: "private" },
      { "private label": true },
    ])
      expect(bad(JSON.stringify({ ...press, ...change }))).toBe("invalid checklist edit");
    bad(JSON.stringify({ ...hello, rowEdits: false }));
    expect(parseHubMessage('{"t":"ack","n":1,"rowResult":"ok"}').ok).toBe(false);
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

// The test vector in the README ("Sign-in"). The seed is RFC 8032's test 1 key, so its public
// key can be checked against the RFC; hub id and nonce are counting bytes. Nothing real.
const VECTOR = {
  seed: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
  publicKeyHex: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
  key: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
  v: 2,
  hubId: "oKGio6SlpqeoqaqrrK2urw",
  nonce: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
  payload:
    "6f70656e736872696d702f6465766963652d7369676e2d696e00" +
    "00000002" +
    "a0a1a2a3a4a5a6a7a8a9aaabacadaeaf" +
    "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f" +
    "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
  sig: "CGvpo81dsS4kCY2e42BeuW7FF1PXkeZ0cse7CCNvXn6PKHgPvZ4HPVg6kBW5IdivVCJgGyiGOk4puDpezW1KDQ",
  sigHex:
    "086be9a3cd5db12e24098d9ee3605eb96ec51753d791e67472c7bb08236f5e7e" +
    "8f28780fbd9e073d583a9015b921d8af5422601b28863a4e29b83a5ecd6d4a0d",
  fingerprint: "21fe-31df-a154",
};

describe("sign-in (the README's test vector)", () => {
  const priv = createPrivateKey({
    key: Buffer.from(`302e020100300506032b657004220420${VECTOR.seed}`, "hex"),
    format: "der",
    type: "pkcs8",
  });
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12);
  const payload = () =>
    signInPayload({
      v: VECTOR.v,
      hubId: fromBase64url(VECTOR.hubId, 16)!,
      nonce: fromBase64url(VECTOR.nonce, 32)!,
      key: fromBase64url(VECTOR.key, 32)!,
    });

  test("the seed gives RFC 8032's public key, and `key` is it in base64url", () => {
    expect(Buffer.from(pub).toString("hex")).toBe(VECTOR.publicKeyHex);
    expect(toBase64url(pub)).toBe(VECTOR.key);
  });
  test("the payload, byte for byte", () => {
    expect(SIGN_IN_PAYLOAD_BYTES).toBe(110);
    expect(Buffer.from(payload()).toString("hex")).toBe(VECTOR.payload);
  });
  test("the signature (Ed25519 is deterministic) and it verifies", () => {
    const sig = sign(null, payload(), priv);
    expect(sig.toString("hex")).toBe(VECTOR.sigHex);
    expect(toBase64url(sig)).toBe(VECTOR.sig);
    expect(verify(null, payload(), createPublicKey(priv), sig)).toBe(true);
  });
  test("the fingerprint", () => {
    expect(formatFingerprint(createHash("sha256").update(pub).digest())).toBe(VECTOR.fingerprint);
  });
  test("every field changes the payload", () => {
    const base = Buffer.from(payload()).toString("hex");
    const other = (change: Partial<Parameters<typeof signInPayload>[0]>) =>
      Buffer.from(
        signInPayload({
          v: VECTOR.v,
          hubId: fromBase64url(VECTOR.hubId)!,
          nonce: fromBase64url(VECTOR.nonce)!,
          key: fromBase64url(VECTOR.key)!,
          ...change,
        }),
      ).toString("hex");
    expect(other({ v: 1 })).not.toBe(base);
    expect(other({ hubId: new Uint8Array(16) })).not.toBe(base);
    expect(other({ nonce: new Uint8Array(32) })).not.toBe(base);
    expect(other({ key: new Uint8Array(32) })).not.toBe(base);
    expect(() => other({ nonce: new Uint8Array(31) })).toThrow();
  });
  test("base64url round trips and refuses padding and the standard alphabet", () => {
    for (const n of [0, 1, 2, 3, 16, 32, 64]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 250) & 0xff);
      expect(fromBase64url(toBase64url(bytes))).toEqual(bytes);
    }
    expect(fromBase64url("AA==")).toBeNull();
    expect(fromBase64url("+/8")).toBeNull();
    expect(fromBase64url("AAECAw", 3)).toBeNull();
  });
});

// Version 3 (README, "The signed payload, version 3"): the same layout with `h` in the nonce's
// place, checked against the link crate's vectors (crates/shrimp-link/tests/vectors.json).
describe("sign-in, version 3 (the link crate's vectors)", () => {
  const v = JSON.parse(
    readFileSync(
      new URL("../../../crates/shrimp-link/tests/vectors.json", import.meta.url),
      "utf8",
    ),
  ) as Record<string, string>;
  const bytes = (k: string) => Uint8Array.from(Buffer.from(v[k]!, "hex"));
  const priv = createPrivateKey({
    key: Buffer.from(`302e020100300506032b657004220420${v["device seed"]}`, "hex"),
    format: "der",
    type: "pkcs8",
  });

  for (const [mode, context] of [
    ["nk", undefined],
    ["pair", PAIRING_CONTEXT],
  ] as const) {
    test(`${mode}: the payload over h, and its signature`, () => {
      const payload = signInPayload({
        v: PROTOCOL_VERSION,
        hubId: bytes("hub id"),
        nonce: bytes(mode === "nk" ? "nk h" : "nx h"),
        key: bytes("device public key"),
        ...(context ? { context } : {}),
      });
      expect(Buffer.from(payload).toString("hex")).toBe(v[`${mode} signed payload`]!);
      expect(sign(null, payload, priv).toString("hex")).toBe(v[`${mode} signature`]!);
    });
  }

  test("the hub message of frame 2 and the hello of frame 3 parse", () => {
    const intro = parseHubIntro(v["hub payload"]!);
    expect(intro.ok && intro.message.hubId).toBe("oKGio6SlpqeoqaqrrK2urw");
    const hello = parseDeviceMessage(v["nk hello"]!);
    expect(hello.ok && hello.message.t === "hello" && hello.message.v).toBe(3);
    expect(parseHubIntro('{"t":"hub","v":3,"hubId":"short","name":"x"}').ok).toBe(false);
  });
});
