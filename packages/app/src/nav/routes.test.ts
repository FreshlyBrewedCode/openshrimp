import { describe, expect, test } from "bun:test";
import { format, parentOf, parse, under, type Route } from "./routes.ts";

const ALL: Route[] = [
  { name: "home" },
  { name: "shrimps" },
  { name: "shrimp", id: "desk" },
  { name: "forget", id: "desk" },
  { name: "networks", id: "desk" },
  { name: "network-add", id: "desk" },
  { name: "network", id: "desk", pick: "0a1b" },
  { name: "network-forget", id: "desk", pick: "0a1b" },
  { name: "remote", id: "desk", step: "on" },
  { name: "remote", id: "desk", step: "remove" },
  { name: "pair", first: false },
  { name: "pair", first: true },
  { name: "pair-code", first: true },
  { name: "paired", id: "new-1", first: false },
  { name: "sent" },
  { name: "page", id: "delivery" },
  { name: "apps" },
  { name: "connections" },
  { name: "connection", id: "mail" },
  { name: "sign-in", id: "mail" },
  { name: "other" },
  { name: "ask", id: "ask-send" },
  { name: "settings" },
  { name: "role", id: "cheap" },
  { name: "headlines" },
  { name: "playback" },
  { name: "secrets" },
  { name: "notifications" },
  { name: "this-phone" },
  { name: "welcome", step: 2 },
];

describe("routes", () => {
  test("every place round-trips through its hash", () => {
    for (const r of ALL) expect(parse(`#${format(r)}`)).toEqual(r);
  });

  test("an unknown path is a place of its own, not the home stack", () => {
    expect(parse("#/nope/1")).toEqual({ name: "missing", path: "/nope/1" });
    expect(parse("#/shrimps/desk/networks/remote/nope").name).toBe("missing");
    expect(parse("")).toEqual({ name: "home" });
    expect(parse("#/")).toEqual({ name: "home" });
  });

  test("back without history goes one place up, ending on the home stack", () => {
    for (const r of ALL) {
      let at = r;
      for (let i = 0; i < 6 && at.name !== "home"; i++) at = parentOf(at);
      expect(at).toEqual({ name: "home" });
    }
    expect(parentOf({ name: "pair", first: true })).toEqual({ name: "welcome", step: 3 });
    expect(parentOf({ name: "sign-in", id: "mail" })).toEqual({ name: "connections" });
  });

  test("sheets sit on the place they came from", () => {
    expect(under({ name: "sign-in", id: "mail" })).toEqual({ name: "connections" });
    expect(under({ name: "forget", id: "desk" })).toEqual({ name: "shrimp", id: "desk" });
    expect(under({ name: "connection", id: "mail" })).toBeNull();
  });
});
