import { describe, expect, test } from "bun:test";
import { describeLink, hubUrl, isHubHealth, type Where } from "./hub-url.ts";
import { initial, receive, closed, attempting } from "./state.ts";

const where = (over: Partial<Where> = {}): Where => ({
  search: "",
  protocol: "http:",
  host: "127.0.0.1:7971",
  servedByHub: false,
  ...over,
});

describe("hubUrl", () => {
  test("a hub-served page talks to its own origin", () => {
    expect(hubUrl(where({ servedByHub: true, host: "127.0.0.1:7975" }))).toBe(
      "ws://127.0.0.1:7975/device",
    );
    expect(
      hubUrl(where({ servedByHub: true, protocol: "https:", host: "device.example.ts.net" })),
    ).toBe("wss://device.example.ts.net/device");
  });
  test("otherwise (the dev server) the default local hub", () => {
    expect(hubUrl(where())).toBe("ws://127.0.0.1:7970/device");
  });
  test("?hub= wins, in several spellings", () => {
    const q = (hub: string) =>
      hubUrl(where({ servedByHub: true, search: `?hub=${encodeURIComponent(hub)}` }));
    expect(q("ws://127.0.0.1:7975/device")).toBe("ws://127.0.0.1:7975/device");
    expect(q("127.0.0.1:7975")).toBe("ws://127.0.0.1:7975/device");
    expect(q("http://127.0.0.1:7975")).toBe("ws://127.0.0.1:7975/device");
    expect(q("https://device.example.ts.net/")).toBe("wss://device.example.ts.net/device");
  });
});

test("isHubHealth only trusts the hub's own answer", () => {
  expect(isHubHealth({ ok: true, service: "openshrimp-hub", version: "0" })).toBe(true);
  expect(isHubHealth({ ok: true })).toBe(false);
  expect(isHubHealth("<html>")).toBe(false);
  expect(isHubHealth(null)).toBe(false);
});

describe("describeLink", () => {
  const url = "ws://127.0.0.1:7970/device";
  test("says what the person needs for each state", () => {
    const s0 = initial(0);
    expect(describeLink(s0, url).text).toContain("Connecting");
    const down = closed(attempting(s0));
    const d = describeLink(down, url);
    expect(d.ok).toBe(false);
    expect(d.text).toContain("Hub not running");
    expect(d.text).toContain("openshrimp serve");
    const up = receive(s0, { t: "welcome", v: 1, hub: "0.1.0", now: 1 }, 1);
    expect(describeLink(up, url)).toEqual({
      ok: true,
      text: "Connected to the hub 0.1.0 · not encrypted · 0 widgets",
    });
    expect(describeLink({ ...up, encrypted: true }, url).text).toBe(
      "Connected to the hub 0.1.0 · encrypted · 0 widgets",
    );
    expect(describeLink(closed(up), url).text).toContain("reconnecting");
    const refused = receive(
      up,
      { t: "error", code: "version", message: "wrong version", fatal: true },
      1,
    );
    expect(describeLink(refused, url).text).toContain("wrong version");
  });
});
