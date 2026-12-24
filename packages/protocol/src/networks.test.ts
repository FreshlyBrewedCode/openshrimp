import { describe, expect, test } from "bun:test";
import { encode, MAX_DEVICE_MESSAGE, parseDeviceMessage, parseHubMessage } from "./messages.ts";
import {
  isTailnetIPv4,
  MAX_NETWORKS_RESULT,
  NetworkState,
  Ssid,
  TailnetEndpoint,
  WifiPassword,
} from "./networks.ts";
import { parseOwnerMessage } from "./owner.ts";

const ID = "0123456789abcdef";
const SECRET = "correct horse battery";
const tailnet = { supported: true, enabled: false, state: "off", route: "lan" } as const;

describe("a shrimp's networks", () => {
  test("names are measured in bytes, passphrases are printable ASCII, both as typed", () => {
    const ok = (s: { safeParse(v: unknown): { success: boolean } }, v: string) =>
      s.safeParse(v).success;
    for (const v of ["a", " spaced ", "x".repeat(32), "ü".repeat(16), "🦐".repeat(8)])
      expect([v, ok(Ssid, v)]).toEqual([v, true]);
    for (const v of ["", "x".repeat(33), "ü".repeat(17), "a\0b", "\ud800"])
      expect([v, ok(Ssid, v)]).toEqual([v, false]);
    for (const v of ["", "x".repeat(8), "x".repeat(63), " ~ spaces ~ "])
      expect([v, ok(WifiPassword, v)]).toEqual([v, true]);
    for (const v of [
      "x".repeat(7),
      "x".repeat(64),
      "pässword1",
      "1234567\0",
      "12345678\n",
      "1234567\x7f",
    ])
      expect([v, ok(WifiPassword, v)]).toEqual([v, false]);
  });

  test("an endpoint is a tailnet IPv4 address with a port", () => {
    for (const v of ["100.64.0.1", "100.99.1.2", "100.127.255.254"])
      expect([v, isTailnetIPv4(v)]).toEqual([v, true]);
    for (const v of [
      "100.63.0.1",
      "100.128.0.1",
      "100.100.100.100",
      "100.115.92.9",
      "192.0.2.1",
      "127.0.0.1",
      "0.0.0.0",
      "100.064.0.1",
      "100.64.0.256",
      "100.64.1",
      "::ffff:100.64.0.1",
    ])
      expect([v, isTailnetIPv4(v)]).toEqual([v, false]);
    expect(TailnetEndpoint.safeParse("100.64.0.1:7970").success).toBe(true);
    for (const v of ["100.64.0.1", "100.64.0.1:0", "100.64.0.1:65536", "192.0.2.1:7970", "x:1"])
      expect([v, TailnetEndpoint.safeParse(v).success]).toEqual([v, false]);
  });

  test("both directions round trip; a result is a state or an error", () => {
    for (const action of [
      { kind: "list" },
      { kind: "save", ssid: "Cafe", password: "" },
      { kind: "save", ssid: "Cafe", password: SECRET },
      { kind: "forget", ssid: "Cafe" },
      { kind: "enable", endpoint: "100.64.0.1:7970" },
      { kind: "disable" },
      { kind: "logout" },
    ] as const) {
      const m = { t: "networks", id: ID, action } as const;
      expect(parseHubMessage(encode(m))).toEqual({ ok: true, message: m });
    }
    const state = { wifi: [{ ssid: "Cafe", current: true, secured: true }], tailnet };
    const result = (extra: object) =>
      parseDeviceMessage(JSON.stringify({ t: "networks-result", id: ID, ...extra })).ok;
    expect(result({ state })).toBe(true);
    expect(result({ error: "full" })).toBe(true);
    expect(result({ error: "something-new" })).toBe(true);
    expect(result({})).toBe(false);
    expect(result({ state, error: "full" })).toBe(false);
    expect(result({ error: "A sentence" })).toBe(false);
    expect(result({ state, id: "ABC" })).toBe(false);
  });

  test("a state never carries a password, a name twice or two current networks", () => {
    const wifi = (...w: object[]) => NetworkState.safeParse({ wifi: w, tailnet }).success;
    const a = { ssid: "a", current: false, secured: true };
    expect(wifi(a, { ...a, ssid: "b", current: true })).toBe(true);
    expect(wifi({ ...a, password: SECRET })).toBe(false);
    expect(wifi(a, a)).toBe(false);
    expect(wifi({ ...a, current: true }, { ...a, ssid: "b", current: true })).toBe(false);
    expect(wifi(...Array.from({ length: 9 }, (_, i) => ({ ...a, ssid: `n${i}` })))).toBe(false);
  });

  test("the largest state fits its own limit, not the ordinary one", () => {
    const wifi = Array.from({ length: 8 }, (_, i) => ({
      ssid: `${"\x01".repeat(31)}${i}`,
      current: false,
      secured: false,
    }));
    const text = encode({
      t: "networks-result",
      id: ID,
      state: { wifi, tailnet: { ...tailnet, state: "connecting", route: "tailnet" } },
    });
    expect(parseDeviceMessage(text).ok).toBe(true);
    expect(text.length).toBeGreaterThan(MAX_DEVICE_MESSAGE);
    expect(text.length).toBeLessThan(MAX_NETWORKS_RESULT);
  });

  test("an unreadable message is refused without quoting it", () => {
    const save = { kind: "save", ssid: "Cafe", password: "short", [SECRET]: 1 };
    const owner = parseOwnerMessage(
      JSON.stringify({
        t: "req",
        id: 1,
        op: "networks",
        shrimp: "desk",
        action: save,
        [SECRET]: 1,
      }),
    );
    expect(owner).toEqual({ ok: false, error: "invalid networks request" });
    const generic = { ok: false, error: "invalid networks message" } as const;
    const hub = { t: "networks", id: ID, action: save, [SECRET]: 1 };
    expect(parseHubMessage(JSON.stringify(hub))).toEqual(generic);
    const device = { t: "networks-result", id: ID, error: "full", [SECRET]: 1 };
    expect(parseDeviceMessage(JSON.stringify(device))).toEqual(generic);
    // The phone never names an address: the hub adds its own.
    const enable = { kind: "enable", endpoint: "100.64.0.1:7970" };
    expect(
      parseOwnerMessage(
        JSON.stringify({ t: "req", id: 1, op: "networks", shrimp: "desk", action: enable }),
      ).ok,
    ).toBe(false);
  });
});
